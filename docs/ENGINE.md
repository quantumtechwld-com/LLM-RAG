# Demo Engine — O Motor

> **Última atualização:** 2026-07-16

## Contrato do Engine

Demo Engine é uma plataforma de assistentes de IA multi-tenant. Uma única instância atende múltiplos tenants, mas o código compartilhado deve permanecer **engine-level / tenant-agnostic**.

Este é um princípio não negociável: nenhuma regra de negócio, rota, serviço, repositório, ferramenta, prompt ou interface pode depender de um slug específico. É proibido hardcode de `tenantSlug` (por exemplo, `cmp` ou `clinica-demo`) fora de fixtures, dados de demonstração, documentação e testes explicitamente identificados. Todo comportamento por tenant deve receber o slug do contexto da requisição ou da operação e consultar suas fontes de verdade.

O caminho de identidade esperado é:

```text
tenantSlug da rota/operação -> configs/<tenantSlug>/config.json -> config.slug e config.rag.namespace
```

O carregador atual lê `configs/<slug>/config.json` do filesystem e valida a estrutura com Zod; configuração de tenant não é espelhada nem carregada do MongoDB. O RAG usa o namespace declarado em `config.rag.namespace`. O `config.slug` é validado contra o slug solicitado, mas a igualdade `tenantSlug == config.slug == rag.namespace` ainda **não é validada completamente**; a coerência do namespace continua sendo um invariante operacional obrigatório.

---

## Arquitectura conceptual

```
                    ┌─────────────────────────────────────────┐
                    │         DEMO ENGINE (shared)            │
                    │                                         │
                    │  ┌──────────────────────────────────┐  │
                    │  │         AGENT ROUTER             │  │
                    │  │   triage → scheduling / faq /    │  │
                    │  │   complaint / escalation         │  │
                    │  └──────────────────────────────────┘  │
                    │                                         │
                    │  ┌──────────┐  ┌───────────────────┐  │
                    │  │   RAG    │  │   Tool Registry   │  │
                    │  │ MongoDB  │  │  agenda / market  │  │
                    │  └──────────┘  └───────────────────┘  │
                    │                                         │
                    │  ┌──────────┐  ┌───────────────────┐  │
                    │  │  Auth    │  │   Admin API       │  │
                    │  │  RBAC    │  │  knowledge/audit  │  │
                    │  └──────────┘  └───────────────────┘  │
                    └──────────────┬──────────────────────────┘
                                   │ config + namespace
                    ┌──────────────┼───────────────────────┐
                    │              │                       │
               ┌────▼─────┐  ┌────▼──────┐  ┌────────────▼──┐
               │ Tenant A │  │ Tenant B  │  │   Tenant N    │
               │  /cmp    │  │  /demo    │  │   /win-trader │
               └──────────┘  └───────────┘  └───────────────┘
```

---

## Princípios do Engine

### 1. Engine-level e tenant-agnostic
Cada feature deve funcionar para qualquer tenant a partir do `tenantSlug` recebido. Um novo requisito de domínio deve ser expresso por configuração, capacidade declarativa, catálogo ou conhecimento do tenant; não por condicionais específicas de slug no engine.

### 2. Tenant isolation
- RAG: a busca e a ingestão usam o `rag.namespace` do tenant.
- Persistência: documentos e operações de domínio devem carregar e filtrar por `tenantSlug`; IDs globais não autorizam acesso a dados de outro tenant.
- Auth: tokens JWT são emitidos por tenant e não podem ser reutilizados em outro.
- Configuração: cada tenant tem seu diretório e configuração, carregados pelo slug solicitado.

### 3. Config-driven com limites explícitos
Persona, parâmetros LLM, namespace RAG, UI, ferramentas e agente são declarados no arquivo do tenant. O catálogo operacional, em contraste, é persistido no MongoDB e isolado por `tenantSlug`. Há gestão Admin de ofertas para entidades já existentes e um provisionador básico local que cria uma configuração e um catálogo vazio; não cria as entidades do catálogo, conteúdo RAG ou credenciais. Consulte [TENANTS.md](TENANTS.md#provisionamento-básico-local) e [STABILIZATION-GAPS.md](STABILIZATION-GAPS.md).

### 4. Streaming-first
O chat usa Server-Sent Events (SSE) para streaming de tokens em tempo real. Todos os agentes geram resposta via `streamChat()`.

### 5. Fail-safe RAG
Se não há chunks relevantes (score < minScore), o agente responde sem contexto RAG em vez de retornar erro. Degradação graciosa.

---

## Separação de responsabilidades e fontes de verdade

| Área | Fonte de verdade | O que pertence a ela | Regra de uso |
|---|---|---|---|
| Configuração do tenant | `configs/<slug>/config.json`, validado no carregamento | Identidade declarada, persona, UI, parâmetros LLM, `rag.namespace`, capacidades (`tools`) e configuração do agente | O engine recebe o tenant pelo slug e lê a configuração; não duplica esses valores em código. |
| Catálogo operacional | Catálogo persistido e isolado por `tenantSlug` | Unidades, especialidades, profissionais, serviços, ofertas, preços e coberturas | Fatos operacionais confirmáveis são resolvidos no catálogo, nunca inferidos de RAG. |
| Conhecimento RAG | Documentos em `configs/<slug>/docs/` ingeridos em chunks no namespace configurado | Conteúdo informativo e contextual para recuperação semântica | A ingestão recebe o slug, resolve `config.rag.namespace` e grava nesse namespace. RAG não é fonte de disponibilidade, oferta, preço ou cobertura. |
| LLM | Configuração LLM do tenant e contexto montado no request | Geração, streaming, roteamento e uso das ferramentas disponíveis | O LLM não é fonte de verdade para fatos operacionais; deve receber somente capacidades e contexto autorizados para o tenant. |

## Invariantes obrigatórias

1. **Identidade coerente:** o slug solicitado e `config.slug` devem coincidir; o `rag.namespace` também deve representar o tenant, mas essa igualdade ainda exige validação operacional.
2. **Persistência isolada:** toda leitura, atualização, exclusão e índice de unicidade de dados tenant-scoped deve considerar `tenantSlug`. Nunca buscar por ID e então assumir que pertence ao tenant da rota.
3. **Capacidades declarativas:** ferramentas e fluxos opcionais são ativados por configuração/capacidade do tenant. Não introduzir listas de slugs para liberar comportamento.
4. **Catálogo por tenant:** seleções, elegibilidade, preço, cobertura e disponibilidade operacional usam o catálogo do tenant. O catálogo atual é isolado por `tenantSlug` e os testes cobrem essa separação.
5. **Seeds de exemplo contidos:** dados fictícios permanecem explícitos e limitados a `clinica-demo`. O provisionador básico não copia o seed e cria catálogo vazio; não representa provisionamento comercial completo.
6. **Fallback seguro:** ausência de uma capacidade declarada, de uma oferta válida ou de um catálogo configurado não autoriza o engine a inferir dados, trocar de tenant ou executar ferramenta. O fluxo deve responder sem confirmar o fato e encaminhar para canal/ação humana ou consulta operacional apropriada. Para RAG sem chunks relevantes, a resposta segue sem contexto RAG.

## Estado dos controles

### Implementado

- `config.json` é validado estruturalmente no carregamento.
- Ingestão RAG resolve o namespace a partir da configuração carregada.
- Sessões, catálogo e fluxos operacionais possuem testes de isolamento por `tenantSlug`.
- O catálogo separa fatos operacionais do conteúdo RAG e os fluxos estabilizados usam fallback para fatos não confirmados ou combinações inválidas.
- Ferramentas e agente podem ser declarados na configuração do tenant.

### Pendências conhecidas

- Validar no carregamento/provisionamento que o slug solicitado, `config.slug` e `config.rag.namespace` são coerentes.
- A criação/edição/activação de ofertas existentes no catálogo já pode ser feita no Admin, com validação tenant-scoped e RBAC. Não há interface para criar unidades, especialidades, profissionais ou serviços; esses dados devem ser provisionados por processo separado.
- O provisionador `npm run tenant:provision` cria localmente a config em filesystem, pasta `docs/` e catálogo MongoDB vazio, com pagamentos desativados e sem credenciais. **Está nesta branch e não foi implantado.**
- Continua pendente o onboarding completo e validado de tenant: entidades do catálogo, documentos e ingestão RAG, credenciais e validação automática da identidade entre slug e namespace.

---

## Componentes do Engine

| Componente | Localização | Responsabilidade |
|---|---|---|
| Agent Router | `server/src/core/agent-router.ts` | Classifica intent e delega ao agente correcto |
| Triage Agent | `server/src/agents/triage.agent.ts` | LLM call para classificação de intent |
| FAQ Agent | `server/src/agents/faq.agent.ts` | Respostas informativas via RAG |
| Scheduling Agent | `server/src/agents/scheduling.agent.ts` | Marcações com function calling |
| Complaint Agent | `server/src/agents/complaint.agent.ts` | Gestão de reclamações |
| Memory Service | `server/src/services/memory.service.ts` | Compressão de histórico de conversa |
| RAG Service | `server/src/services/rag.service.ts` | Embedding + busca por similaridade |
| LLM Service | `server/src/services/llm.service.ts` | Wrapper OpenAI com streaming |
| Embedding Service | `server/src/services/embedding.service.ts` | Geração de embeddings |
| Escalation Service | `server/src/services/escalation.service.ts` | Notificação ao staff via SMS (Twilio) |
| Tool Registry | `server/src/tools/registry.ts` | Registo de ferramentas disponíveis por tenant |
| Agenda Tool | `server/src/tools/agenda.tool.ts` | Disponibilidade, reserva, cancelamento |
| Content Scanner | `server/src/core/content-scanner.ts` | Detecção de prompt injection em documentos |
| No-Show Scorer | `server/src/services/noshow.service.ts` | Score de risco de falta em marcações |

---

## Ciclo de vida de um request de chat

```
1. POST /chat/:tenant
   │
2. authenticate middleware
   │  → verifica secretHash do tenant
   │  → emite papel (tenant_editor / knowledge_manager / super_admin)
   │
3. chat.route.ts
   │  → valida body via Zod (messages, sessionId?)
   │  → carrega config do tenant (com cache em memória)
   │  → executa RAG query com última mensagem do utilizador
   │  → carrega histórico de sessão do MongoDB
   │
4. agent-router (se agent.enabled)
   │  → compressHistory() se tokens > memoryMaxTokens
   │  → classifyIntent() via triage.agent
   │  → routeMessage() → scheduling | faq | complaint | escalation
   │
5. streamChat() — LLM Service
   │  → constrói mensagens: [system + overlay] + history + context + messages
   │  → stream de tokens via OpenAI
   │
6. SSE response
   │  → chunks emitidos em tempo real ao cliente
   │  → ao fechar: appended ao histórico MongoDB
   │  → feedback disponível via POST /feedback/:tenant
```

---

## Provisionamento e manutenção de tenant

Ver [TENANTS.md](TENANTS.md) para o guia complementar e o comando de provisionamento básico local. O checklist abaixo continua necessário para completar o onboarding operacional.

### Checklist de provisionamento

- [ ] Escolher um slug novo e usá-lo de forma idêntica no diretório, em `config.slug` e em `config.rag.namespace`.
- [ ] Criar `configs/<slug>/config.json` válido com persona, LLM, RAG, UI e somente as capacidades que o tenant deve expor.
- [ ] Criar `configs/<slug>/docs/` e adicionar apenas conhecimento do tenant; não misturar documentos de outros tenants.
- [ ] Completar o catálogo operacional com unidades, especialidades, profissionais, serviços e ofertas. O provisionador básico deixa o catálogo vazio; não usar o seed de `clinica-demo` como dados reais.
- [ ] Ingerir o conhecimento RAG pelo slug e confirmar no resultado o namespace esperado.
- [ ] Configurar credenciais de acesso de forma segura, quando aplicável, sem registrar hashes ou secrets na documentação ou no repositório.
- [ ] Executar os gates e os testes de isolamento antes de disponibilizar o tenant.

### Comandos de ingestão

```bash
# Executar a partir da raiz do repositório, após criar config e docs do tenant.
cd server
NODE_ENV=production npx tsx --tsconfig tsconfig.json scripts/ingest-docs.ts <slug>
```

O comando carrega a configuração pelo slug e imprime o namespace efetivamente usado. Interrompa o provisionamento se ele não for o namespace esperado.

### Checklist de manutenção

- [ ] Ao alterar config, catálogo, RAG ou LLM, confirmar que a mudança pertence ao tenant recebido, sem condicionais por slug no engine.
- [ ] Ao criar ou alterar repositórios, incluir `tenantSlug` em filtros e operações de mutação.
- [ ] Ao adicionar capacidade, declará-la em configuração e definir o fallback quando ela estiver ausente.
- [ ] Ao alterar catálogo, preservar a separação entre fatos operacionais e documentos RAG; executar a revisão/publicação apropriada ao tenant.
- [ ] Manter seeds fictícios em dados de demonstração e não os usar como atalho de provisionamento de produção.

## Gates de validação e isolamento

Antes de aprovar uma alteração que toque configuração, RAG, catálogo, ferramentas ou persistência tenant-scoped:

```bash
cd server && npx vitest run
cd server && npx tsc --noEmit
cd client && npx tsc --noEmit
npx tsc --project tsconfig.e2e.json --noEmit
```

Além dos gates gerais, a alteração deve demonstrar os testes de isolamento aplicáveis:

- Configuração do slug solicitado não pode apontar para identidade ou namespace de outro tenant; enquanto não houver validação automática, revisar esse vínculo manualmente no `config.json`.
- Sessões e demais dados persistidos devem permanecer inacessíveis por outro `tenantSlug`.
- Busca RAG deve recuperar apenas chunks do namespace configurado para o tenant.
- Catálogo de um tenant não deve resolver ofertas, preços, coberturas ou combinações pertencentes a outro.
- Quando uma capacidade, oferta ou catálogo estiver ausente, o teste deve confirmar fallback seguro, sem ferramenta implícita e sem fato operacional inventado.

## Referências

- [ARCHITECTURE.md](ARCHITECTURE.md): camadas e fluxo de request.
- [TENANTS.md](TENANTS.md): organização dos tenants e configurações.
- [STABILIZATION-GAPS.md](STABILIZATION-GAPS.md): controles estabilizados e pendências do catálogo.
- [TESTING.md](TESTING.md): comandos e cobertura de testes.
