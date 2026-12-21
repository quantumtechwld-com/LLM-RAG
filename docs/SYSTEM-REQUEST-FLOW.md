# Fluxo do sistema — pedido, execução e retorno

Este documento permite acompanhar um pedido desde a entrada até à resposta final. Use-o como guia operacional e de diagnóstico. Cada etapa indica entrada, processamento, saída, retorno e falhas possíveis.

## 1. Visão geral

```mermaid
flowchart LR
    U[Utilizador / Widget / Admin] --> N[Nginx]
    N --> R[Express: rota e middleware]
    R --> T[Resolver tenant e configuração]
    T --> S{Tipo de pedido}
    S -->|Chat| C[Chat SSE]
    S -->|Confirmação| P[Booking proposal]
    S -->|Admin| A[Admin/RBAC]
    S -->|Webhook| W[Webhook]
    C --> G[RAG + LLM]
    G --> F{Tool necessária?}
    F -->|Não| E[Resposta SSE]
    F -->|Sim| X[Tool: Mongo / Stripe / Calendar / Twilio]
    X --> G
    P --> Q[Pagamento e/ou Calendar]
    Q --> D[Persistência MongoDB]
    A --> D
    W --> D
    E --> U
    D --> U
    N -->|erro de limite/proxy| ER[Resposta HTTP de erro]
    R -->|erro de validação/auth| ER
    G -->|erro/timeout| ER
```

## 2. Como seguir um pedido

| Passo | Pergunta de acompanhamento | Evidência principal |
|---|---|---|
| 1. Entrada | Qual URL, método, tenant e sessão? | URL, método, `sessionId`, `tenantSlug` |
| 2. Nginx | O pedido chegou ao Node ou foi bloqueado? | `access.log`, `error.log`, status 4xx/5xx |
| 3. Middleware | Auth, origem, rate limit e validação passaram? | logs Express e status 401/403/429 |
| 4. Tenant | A configuração foi carregada corretamente? | `TENANT_CONFIG_INVALID` ou configuração válida |
| 5. Serviço | Qual serviço executou o trabalho? | logs do serviço e correlação |
| 6. Dados | O MongoDB leu/escreveu o esperado? | documento, estado e timestamps |
| 7. Integração | Stripe, Calendar, Twilio ou OpenAI responderam? | ID externo, status e erro sanitizado |
| 8. Retorno | Qual resposta voltou ao cliente? | HTTP, SSE, headers e corpo |
| 9. Pós-processamento | O estado final é consistente? | MongoDB, logs e UI |

Sempre acompanhe o caminho de ida e o caminho de volta: `cliente → Nginx → Express → serviços → integrações/banco → Express → Nginx → cliente`.

## 3. Chat com resposta SSE

```mermaid
sequenceDiagram
    participant U as Widget
    participant N as Nginx
    participant E as Express
    participant C as Chat service
    participant R as RAG/Mongo
    participant L as OpenAI
    participant X as Tool

    U->>N: POST /api/chat/{tenant}
    N->>E: proxy para /chat/{tenant}
    E->>E: auth, origem, rate limit e body
    E->>C: cria sessão de execução
    C->>R: procura chunks do tenant
    R-->>C: contexto e fontes
    C->>L: pergunta + contexto
    L-->>C: chunks de stream
    C-->>E: eventos SSE
    E-->>N: Content-Type text/event-stream
    N-->>U: token/evento parcial
    L-->>C: tool call, se necessário
    C->>X: executa ferramenta
    X-->>C: resultado
    C->>L: continua a execução
    L-->>C: resposta final
    C->>R: persiste apenas estado válido
    C-->>U: done + fontes + resposta
```

### Retornos esperados

- `200` e stream SSE: execução iniciada corretamente.
- `401/403`: falha de autenticação, origem ou permissão.
- `429`: rate limit atingido.
- `502/503`: dependência indisponível ou falha de integração.
- Desconexão do cliente: abortar a execução e não persistir resposta parcial.

## 4. Confirmação de uma proposta de marcação

```mermaid
flowchart TD
    A[POST booking-proposals/:id/confirm] --> B{Auth e tenant válidos?}
    B -- Não --> E1[401/403]
    B -- Sim --> C[Carregar proposta]
    C --> D{Proposta existe e está confirmável?}
    D -- Não --> E2[404/409]
    D -- Sim --> F{Pagamento exigido?}
    F -- Sim --> G[Criar/confirmar Stripe]
    G --> H{Pagamento aprovado?}
    H -- Não --> E3[Erro de pagamento]
    H -- Sim --> I[Persistir estado pago]
    F -- Não --> I
    I --> J[Criar/atualizar Calendar, se aplicável]
    J --> K{Calendar disponível?}
    K -- Não --> E4[Erro de integração / rollback definido]
    K -- Sim --> L[Persistir consulta confirmada]
    L --> M[HTTP 200 + confirmação]
```

O retorno deve ser conferido em três pontos: estado da proposta, estado do pagamento e estado do evento Calendar. Não considerar uma confirmação concluída apenas porque a UI recebeu `200`.

## 5. Webhooks e retorno assíncrono

```mermaid
sequenceDiagram
    participant P as Stripe/Twilio
    participant N as Nginx
    participant E as Express
    participant V as Validação de assinatura
    participant DB as MongoDB

    P->>N: POST /webhook/{provider}
    N->>E: encaminha sem perder body necessário
    E->>V: valida assinatura e payload
    V-->>E: válido ou inválido
    alt inválido
        E-->>P: 400/401
    else válido
        E->>DB: localizar tenant e atualizar estado
        DB-->>E: resultado
        E-->>P: 200
    end
```

Se o webhook receber `200`, mas o estado não mudar, verificar a assinatura, o tenant resolvido, o evento duplicado e a escrita no MongoDB. Webhooks devem ser idempotentes.

## 6. Admin e catálogo

```mermaid
sequenceDiagram
    participant A as Admin
    participant E as Express
    participant DB as MongoDB

    A->>E: GET /api/admin/{tenant}/calendar/professionals
    E->>E: JWT/RBAC + tenant
    E->>DB: uma consulta por conexões do tenant
    DB-->>E: status público por professionalId
    E-->>A: 200 JSON, sem tokens, no-store
```

O carregamento inicial do catálogo deve usar uma chamada em lote. Profissionais ausentes na resposta são tratados como desconectados. A rota individual fica reservada para atualização pontual após connect/disconnect.

## 7. Fluxo de ficheiros estáticos

```mermaid
flowchart LR
    B[Browser] --> N[Nginx]
    N -->|/cmp| C[client/dist]
    N -->|/widget.js| W[client/dist-widget/widget.js]
    N -->|/site/{slug}| S[sites/{slug}]
    N -->|/api/*| E[Express]
```

Erro `500` em páginas estáticas: verificar primeiro caminho configurado, existência do ficheiro e permissões de leitura para o utilizador do Nginx. O build principal e o build do widget são artefactos separados.

## 8. Matriz rápida de diagnóstico

| Sintoma | Ponto provável | Confirmar |
|---|---|---|
| `503` em cascata | Nginx `limit_req` | `error.log` e contador de chamadas |
| `500 nginx` em página estática | caminho/permissão | `error.log`, `ls -ld`, `curl -I` |
| `401/403` | auth, origem ou RBAC | middleware e token |
| `404` profissional | rota individual ou ID | endpoint em lote e resposta |
| `Unexpected end of JSON input` | parse de corpo vazio/HTML | status, `Content-Type`, `res.text()` |
| proposta sem pagamento | config/env Stripe | nomes das referências, sem imprimir valores |
| RAG vazio | corpus, índice ou fallback | `X-Rag-Sources`, logs e chunks |
| SSE interrompida | proxy, timeout ou abort | headers, logs e sinal de abort |

## 9. Roteiro de acompanhamento por ocorrência

1. Registar hora, URL, método, tenant e um identificador de correlação; nunca registar segredos.
2. Consultar o Nginx no mesmo intervalo e separar bloqueio do proxy de erro do Express.
3. Confirmar o status HTTP, `Content-Type`, headers relevantes e corpo sanitizado.
4. Seguir o tenant até à configuração e ao serviço responsável.
5. Confirmar leituras/escritas no MongoDB e os estados antes/depois.
6. Para integrações, confirmar apenas código, evento/ID externo sanitizado e resultado.
7. Reconstituir o retorno: resposta final, evento SSE, webhook ou atualização de UI.
8. Se houve falha, identificar se houve retry, rollback, duplicação ou estado parcial.

## 10. Comandos seguros de observação

```bash
# Saúde do serviço
curl -i https://demo.quantumtechwld.com/health
curl -i https://demo.quantumtechwld.com/api/health

# Logs por janela curta, sem imprimir .env
journalctl -u demo-engine.service --since "10 minutes ago" --no-pager
tail -n 100 /var/log/nginx/error.log
tail -n 100 /var/log/nginx/access.log

# Verificar estáticos e cabeçalhos
curl -I https://demo.quantumtechwld.com/cmp
curl -I https://demo.quantumtechwld.com/widget.js
curl -I https://demo.quantumtechwld.com/site/grupo-saude-plus/
```

Ao partilhar evidências, ocultar tokens, cookies, URLs assinadas, chaves, números de telefone e conteúdo sensível de pacientes.

