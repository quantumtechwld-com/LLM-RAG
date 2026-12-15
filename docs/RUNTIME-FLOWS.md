# Runtime Flows — Demo Engine

> Referência técnica do comportamento do engine em runtime. Foca em resolução de tenant, autenticação, streaming, router de agentes, tools e feedback loops, sem repetir o inventário estrutural já coberto noutros documentos.  
> Última actualização: 2026-12-15

## Quando ler este documento

Leia este ficheiro quando a pergunta for "como o engine se move durante um request" e não "como o repositório está organizado".

- [ENGINE.md](ENGINE.md) explica o modelo mental do motor, os princípios multi-tenant e o ciclo de vida conceptual.
- [ARCHITECTURE.md](ARCHITECTURE.md) detalha camadas, componentes e responsabilidades técnicas.
- Este documento comprime esse contexto em fluxos de execução reais, centrados nas routes, services e superfícies admin activas.

## Fluxo 1 — Ingestão e actualização de conhecimento

O runtime de conhecimento tem duas entradas principais: tabela de preços e documentos livres. Ambas escrevem chunks no namespace do tenant, mas seguem um fluxo de revisão antes de entrarem no conjunto publicado.

```mermaid
flowchart TD
    A[knowledge_manager via client/src/api/admin.ts] --> B[PUT /knowledge/:tenant/prices<br/>ou POST /knowledge/:tenant/docs]
    B --> C[requireRole knowledge_manager]
    C --> D[Validação Zod]
    D --> E{Tipo de conteúdo}
    E -->|Preços| F[upsertPriceTable]
    F --> G[buildPriceMarkdown + splitIntoChunks]
    G --> H[createEmbedding por chunk]
    H --> I[saveManyChunks namespace tenant]
    I --> J[deleteGapsByRelatedSource tabela-precos]
    E -->|Documento| K[scanContent]
    K --> L[splitIntoChunks]
    L --> M[createEmbedding por chunk]
    M --> N[saveManyChunks com status draft]
    N --> O[AuditLog upload]
    O --> P[POST /knowledge/:tenant/docs/:source/approve]
    P --> Q[publishDraftsBySource]
    Q --> R[deleteGapsByRelatedSource source]
    R --> S[AuditLog approve]
```

Notas de runtime:

- A superfície de gestão de conhecimento exposta em [client/src/api/admin.ts](../client/src/api/admin.ts) usa sempre scope admin e fala com [server/src/routes/knowledge.route.ts](../server/src/routes/knowledge.route.ts).
- Embora os comentários históricos mencionem tenant_editor em alguns pontos, o código actual protege leitura, upload, preview, aprovação e rejeição com knowledge_manager.
- Documentos livres entram primeiro como draft. Só passam a published quando um knowledge_manager aprova o source.
- Alterações de preços não fazem invalidation global. O runtime remove apenas gaps ligados a tabela-precos.
- Aprovar um source publicado também invalida apenas gaps relacionados com esse source, preservando os restantes.

## Fluxo 2 — Resolução de tenant em runtime

O tenant é sempre resolvido pelo slug da URL. A configuração do tenant não é descoberta pelo client por heurística nem por host; o slug continua a ser o pivot de auth, RAG, sessão e superfícies admin.

```mermaid
sequenceDiagram
    participant Client
    participant Route as Route / Middleware
    participant Tenant as tenant.service
    participant Config as configs/<slug>/config.json

    Client->>Route: Request para /chat/:tenant ou /api/.../:tenant
    Route->>Route: Extrai req.params.tenant
    Route->>Tenant: getTenant(tenantSlug)
    Tenant->>Config: Ler + validar config.json
    Config-->>Tenant: TenantConfig válido
    Tenant-->>Route: config
    Route->>Route: Usa config em auth, RAG, agent router e tools
```

Notas de runtime:

- O slug conduz a namespace RAG, permissões, persona, tools e parâmetros do agente.
- Em [server/src/routes/chat.route.ts](../server/src/routes/chat.route.ts), a resolução do tenant acontece antes do branch entre routeMessage e streamChat directo.
- O runtime não assume um tenant público por omissão. O caminho público controlado depende de publicChat e de emissão explícita de token por [server/src/routes/auth.route.ts](../server/src/routes/auth.route.ts).

## Fluxo 3 — Autenticação e emissão de tokens

Há dois caminhos de emissão: login administrativo por secret e token anónimo para chat público controlado.

```mermaid
sequenceDiagram
    participant Client
    participant AuthRoute as auth.route.ts
    participant AuthService as auth.service.ts
    participant Tenant as tenant.service
    participant Refresh as refresh_tokens

    alt Login administrativo
        Client->>AuthRoute: POST /auth/login { tenantSlug, secret, role? }
        AuthRoute->>AuthService: login(...)
        AuthService->>Tenant: getTenant(tenantSlug)
        AuthService->>AuthService: bcrypt.compare com secretHash ou roleSecretHashes[role]
        AuthService->>AuthService: generateTokens(tenantSlug, role)
        AuthService->>Refresh: Guardar hash SHA-256 do refreshToken
        AuthService-->>Client: accessToken + refreshToken
    else Chat público controlado
        Client->>AuthRoute: POST /auth/public-token/:tenant
        AuthRoute->>AuthService: publicLogin(tenant)
        AuthService->>Tenant: getTenant(tenantSlug)
        AuthService->>AuthService: validar config.publicChat === true
        AuthService-->>Client: accessToken com scope public_chat e TTL 1h
    end
```

Notas de runtime:

- Login normal suporta role opcional, mas só emite tokens se existir a hash correspondente: secretHash para tenant_editor e roleSecretHashes para knowledge_manager ou super_admin.
- Refresh tokens são persistidos como hash e rodados no refresh; o accessToken é stateless.
- O fluxo público não emite refreshToken. Quando expira, o client volta a pedir POST /auth/public-token/:tenant.
- A nuance operacional importante é esta: publicChat não significa bypass geral de auth. Significa apenas que o tenant pode obter um JWT anónimo, com scope public_chat, para aceder ao chat.

## Fluxo 4 — Fluxo principal de chat SSE

O chat é um pipeline com validação, binding de actor, RAG best-effort e streaming SSE até ao append final da sessão.

```mermaid
sequenceDiagram
    participant Client
    participant Chat as chat.route.ts
    participant Session as session.repository
    participant RAG as rag.service
    participant Engine as routeMessage ou streamChat

    Client->>Chat: POST /chat/:tenant { messages, sessionId? }
    Chat->>Chat: Validar body e gerar sessionId quando ausente
    Chat->>Chat: Resolver actorKey
    Chat->>Session: getSessionActorBinding(sessionId, tenant)
    Session-->>Chat: binding actual
    Chat->>Chat: Rejeitar 403 se actorKey não coincidir
    Chat->>Chat: scanContent na última mensagem do user
    Chat->>Session: getHistory(sessionId, tenant, actorKey)
    Chat->>RAG: query(lastUserMessage, namespace, topK, minScore)
    RAG-->>Chat: context + chunks ou falha não fatal
    Chat->>Engine: routeMessage(...) ou streamChat(...)
    Engine-->>Chat: AsyncGenerator de chunks
    Chat-->>Client: SSE data: { delta | done }
    Chat->>Session: appendMessage(user...)
    Chat->>Session: appendMessage(assistant)
```

Notas de runtime:

- O actorKey é o vínculo forte entre actor autenticado e sessionId. Se existir binding anterior e outro actor tentar reutilizar o mesmo sessionId, a route devolve 403.
- Na ausência de actor autenticado, o fallback actual continua a usar a convenção public-legacy:tenant:sessionId para compatibilidade.
- O RAG é best-effort. Se a query não conseguir produzir contexto útil, o request continua com context vazio em vez de falhar o chat.
- Quando há fontes RAG recuperadas, a route expõe X-Rag-Sources na resposta SSE com sources saneadas.
- A decisão central do runtime está aqui: se config.agent?.enabled, o request entra em routeMessage; caso contrário vai directo para streamChat.
- **Armadilha para quem implementa um novo cliente público**: para tokens `scope: public_chat`, o
  `actorKey` deriva do hash do próprio JWT (ver Fluxo 3), logo muda sempre que o token é renovado —
  mesmo dentro da mesma sessão do browser. Um `sessionId` persistido pelo cliente durante mais tempo
  do que o TTL do token (1h) vai colidir com o binding antigo e receber este 403 na renovação
  seguinte. Todo cliente público deve tratar esse 403 como recuperável: remover o `sessionId` do
  body e repetir o pedido uma vez para começar uma sessão nova (ver `client/widget/api.ts` e a
  secção "Binding de sessão por actor" em SECURITY.md para o contrato completo).

## Fluxo 5 — Decisão do agent router

O agent router só entra quando o tenant tem agent.enabled. Nesse modo, o runtime já não trata o chat como uma chamada LLM genérica; passa primeiro por classificação de intenção e só depois decide o especialista.

```mermaid
flowchart TD
    A[chat.route.ts recebe allMessages + context] --> B{config.agent.enabled?}
    B -->|Não| C[streamChat directo]
    B -->|Sim| D[routeMessage]
    D --> E[compressHistory se necessário]
    E --> F[classifyIntent]
    F --> G{intent / confidence}
    G -->|toolIntent| H[handleScheduling]
    G -->|faq| I[handleFAQ]
    G -->|complaint| J[handleComplaint]
    G -->|confidence baixa ou escalationIntent| K[escalate async + specialist]
```

Notas de runtime:

- O branch routeMessage vs streamChat directo é configuracional, não heurístico em cada request.
- O router trabalha sobre allMessages, ou seja, histórico persistido da sessão mais o lote actual vindo do cliente.
- O contexto RAG é passado para o router já resolvido pela route; o router decide especialização, não faz um segundo pipeline de tenant resolution.
- A escalada humana é complementar. Mesmo quando há escalada por confiança baixa ou intent de escalation, o utilizador continua a receber resposta do fluxo especializado.

## Fluxo 6 — Scheduling com tools e OTP

O fluxo de scheduling é o ponto onde o runtime cruza LLM streaming com chamadas de tool, gating por OTP e efeitos laterais operacionais.

```mermaid
sequenceDiagram
    participant Chat as chat.route.ts
    participant Router as routeMessage
    participant Sched as scheduling flow
    participant OTP as otp.service
    participant Data as repos / tools

    Chat->>Router: routeMessage(..., sessionId)
    Router->>Sched: handleScheduling
    Sched->>Sched: streamChat com tools do tenant
    Sched->>OTP: enviar_otp(telefone)
    OTP-->>Sched: OTP enviado ou bypass dev/test
    Sched->>OTP: verificar_otp(telefone, codigo, sessionId)
    OTP-->>Sched: markOtpVerified(sessionId, telefone)
    Sched->>Data: consultar_minhas_consultas / reservar_consulta
    Data->>OTP: isOtpVerified(sessionId, telefone)
    OTP-->>Data: autorização por sessão
    Data-->>Sched: resultados + side effects
```

Notas de runtime:

- O sessionId é propagado desde [server/src/routes/chat.route.ts](../server/src/routes/chat.route.ts) para o fluxo de tools, o que permite ligar OTP verificado à sessão concreta.
- Em produção, verificar_otp marca o telefone como verificado em memória por sessão durante a TTL configurada no service. Em dev/test, o service faz bypass.
- O gating sensível não é no envio do OTP; é no uso de tools como consultar_minhas_consultas, que validam isOtpVerified(sessionId, telefone).
- O mesmo fluxo de scheduling também produz side effects operacionais, como criação de appointment, SMS de confirmação e actualização assíncrona de perfil do paciente.

## Fluxo 7 — Proposta de marcação com confirmação explícita

O fluxo de marcação separa a apresentação da opção da criação da consulta. O servidor só cria
uma proposta depois de validar a oferta, o slot e o consentimento guardado na sessão. A proposta
fica vinculada a `tenantSlug`, `sessionId`, `actorKey` e canal, e expira após 10 minutos.

```mermaid
sequenceDiagram
    participant U as Paciente
    participant UI as Chat web/widget ou WhatsApp
    participant Chat as chat.route.ts / whatsapp.service.ts
    participant Tool as agenda.tool.ts
    participant Proposal as appointment-proposal.service
    participant DB as MongoDB
    participant Agenda as appointment.repository

    U->>UI: Pede uma marcação
    UI->>Chat: Mensagem + sessão vinculada
    Chat->>Tool: reservar_consulta
    Tool->>DB: Verificar consentimento registado no servidor
    Tool->>Agenda: Validar oferta e disponibilidade do slot
    Tool->>Proposal: Criar proposta (sem criar consulta)
    Proposal->>DB: Guardar proposta com TTL de 10 min e scope tenant/sessão/actor/canal
    Proposal-->>UI: Resumo da proposta
    U->>UI: Afirmação textual inequívoca ou acção Confirmar na UI web
    UI->>Chat: Confirmação ligada à proposta exacta
    Chat->>Proposal: Claim atómico e verificação de validade
    Proposal->>Agenda: Revalidar oferta e slot; persistir consulta
    Agenda-->>Proposal: Resultado da criação
    Proposal->>DB: Finalizar proposta e guardar resultado idempotente
    Proposal-->>UI: Confirmação ou indisponibilidade/expiração
```

Notas de runtime:

- A API confirma e invalida propostas apenas após verificar o binding da sessão ao actor e o
  consentimento registado server-side. O registo é um controlo técnico; não atesta validade
  jurídica do texto de consentimento nem da base legal.
- No chat web, incluindo o widget, o cartão apresenta resumo, validade e acções Confirmar/Alterar.
  Também se aceita uma afirmação textual inequívoca; perguntas, negações, ressalvas ou alterações
  não confirmam. No WhatsApp, a confirmação suportada é textual.
- Uma nova proposta/dados de marcação invalida a proposta pendente anterior. Uma nova mensagem
  que não seja confirmação também a invalida, evitando confirmar detalhes já alterados.
- A confirmação volta a consultar a oferta actual e a disponibilidade imediatamente antes de
  persistir a consulta. Claims atómicos/CAS impedem duplicação por confirmações concorrentes e
  permitem recuperar se a consulta tiver sido gravada antes de finalizar a proposta.
- Esta funcionalidade é para marcações iniciadas por pacientes; a criação manual no Admin não
  usa este protocolo. A idempotência da confirmação não significa entrega de SMS exactly-once.

## Fluxo 8 — Feedback loop para melhoria da base de conhecimento

O feedback fecha o ciclo entre chat, observação humana e evolução do RAG. O runtime distingue submissão pública, listagem operacional e promoção manual de gaps.

```mermaid
sequenceDiagram
    participant User
    participant Feedback as feedback.route.ts
    participant Session as session.repository
    participant Embed as embedding.service
    participant Chunks as chunk.repository
    participant KM as knowledge_manager

    User->>Feedback: POST /feedback/:tenant
    Feedback->>Session: validar actorKey x sessionId
    Feedback->>Feedback: descartar inputs que parecem PII/dados operacionais
    Feedback-->>User: 201 { id }

    KM->>Feedback: GET /feedback/:tenant
    Feedback-->>KM: lista para tenant_editor ou superior

    KM->>Feedback: PATCH /feedback/:tenant/:id/gap
    Feedback->>Embed: createEmbedding(question)
    Feedback->>Chunks: findSimilarChunks(..., 1)
    Feedback->>Chunks: saveManyChunks status=draft, source=gap-feedback
    Feedback-->>KM: markedAsGap
```

Notas de runtime:

- O POST de feedback é público e reaplica a mesma verificação de actorKey/sessionId para impedir reutilização cruzada de sessão.
- GET /feedback/:tenant aceita tenant_editor, não apenas knowledge_manager. Isso alarga a observabilidade operacional do feedback sem permitir gestão completa de conhecimento.
- Marcar um feedback como gap exige knowledge_manager.
- O draft criado a partir de gap usa apenas a pergunta do utilizador como texto do chunk. A resposta do LLM não é armazenada como conhecimento para evitar cristalizar contexto potencialmente desactualizado.
- O runtime tenta ligar o gap ao source publicado mais semelhante através de relatedSource. Essa ligação suporta invalidation selectiva quando um documento ou tabela é actualizado.

## Observabilidade e decisões runtime críticas

- O binding actorKey/sessionId é uma decisão estrutural de segurança do runtime, tanto no chat como no feedback.
- O chat usa SSE como contrato de execução principal; o append da sessão acontece no finally para preservar histórico mesmo quando o stream termina cedo.
- O RAG é deliberadamente tolerante a falhas. O engine prefere responder sem contexto a falhar o request inteiro.
- As superfícies admin e knowledge observadas em [client/src/api/admin.ts](../client/src/api/admin.ts) estão alinhadas com o backend actual: gestão de consultas, analytics, pacientes, preços, drafts e aprovação operam com credenciais administrativas, predominantemente knowledge_manager.
- Os eventos de conhecimento e gap já deixam pontos de observabilidade úteis via audit log e logger: upload, approve, reject, draft criado, invalidação de gaps e rejeição por content-scanner.
- Para detalhes estruturais de camadas, modelos e componentes, continue em [ARCHITECTURE.md](ARCHITECTURE.md). Para a visão conceptual do motor, volte a [ENGINE.md](ENGINE.md).