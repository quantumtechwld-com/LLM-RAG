# Security — Arquitectura e Políticas

## Modelo de segurança

O Demo Engine implementa defesa em profundidade com **5 camadas**:

```
Internet
    │
[1] Nginx + UFW          — rate limit, TLS, headers, firewall
    │
[2] Express middleware   — Helmet, CORS, body limit, rate limiters
    │
[3] authenticate()       — JWT validation, tenant isolation, RBAC
    │
[4] Zod validation       — input sanitization em todas as rotas
    │
[5] Domain logic         — content scanner, audit log, no-show scorer
```

---

## Camada 1 — Infra / Rede

### Firewall (UFW)
```
ALLOW  <VPS_SSH_PORT>/tcp   SSH (porta não-standard, key-only)
ALLOW  80/tcp      HTTP → redirect 301 para HTTPS
ALLOW  443/tcp     HTTPS
DENY   25/tcp      Mail (bloqueado)
DENY   3000/tcp    Next.js directo (bloqueado)
DENY   *           Tudo o resto
```

### Nginx
- `server_tokens off` — versão não exposta
- TLS 1.2/1.3 apenas, ciphers modernos (Let's Encrypt options-ssl-nginx.conf)
- HSTS: `max-age=63072000; includeSubDomains; preload`
- Origem canónica dos headers expostos no edge em produção: `Strict-Transport-Security`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`
- Rate limit: `limit_req_zone` 30r/min por IP

### SSH
- Porta <VPS_SSH_PORT> (não-standard)
- `PasswordAuthentication no` — chave obrigatória
- `PermitRootLogin prohibit-password` — root só por chave

### Fail2ban
| Jail | Alvo | Trigger | Ban |
|---|---|---|---|
| `sshd` | porta <VPS_SSH_PORT> | 5 falhas em 10min | 1h |
| `sshd-aggressive` | porta <VPS_SSH_PORT> | 3 falhas em 5min | 24h |
| `nginx-http-auth` | 80/443 | padrão nginx | padrão |
| `demo-engine-auth` | `/api/auth/login` | 8 falhas em 5min | 2h |

### MongoDB
- `bindIp: 127.0.0.1` — só acessível localmente
- `authorization: enabled` — autenticação obrigatória
- Utilizador de app com permissões mínimas (`readWrite` no DB `demo-engine`)

---

## Camada 2 — Express middleware

### Helmet.js
Aplica automaticamente:
- `Content-Security-Policy` — `default-src 'self'`, sem inline JS
- `X-DNS-Prefetch-Control: off`
- `X-Download-Options: noopen`
- `X-XSS-Protection: 0` (moderno — CSP é suficiente)

Em `NODE_ENV=production`, o Helmet não emite os headers já normalizados no Nginx (`Strict-Transport-Security`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`). Isto evita duplicação e conflito de políticas entre upstream e edge. Em dev/test, o Helmet mantém o comportamento default completo.

### CORS
```typescript
cors({ origin: env.CORS_ORIGIN })
// Em produção: https://demo.quantumtechwld.com
// Rejeita qualquer origem não autorizada
```

### Rate limiters (Express)
| Rota | Limite | Janela | Mensagem |
|---|---|---|---|
| `/auth/*` | 5 req | 15 min | `RATE_LIMIT_EXCEEDED` |
| `/chat/*` | 60 req | 1 min | `RATE_LIMIT_EXCEEDED` |
| `/health` | 120 req | 1 min | `RATE_LIMIT_EXCEEDED` |
| Todas as outras | 120 req | 1 min | `RATE_LIMIT_EXCEEDED` |

- `trust proxy: 1` activo — `X-Forwarded-For` do Nginx é confiável
- IPs correctamente identificados para rate limiting

### Body limit
```typescript
express.json({ limit: '1mb' })
// Previne ataques de body flooding
```

---

## Camada 3 — Autenticação e Autorização

### JWT
| Parâmetro | Valor |
|---|---|
| Algoritmo | HS256 |
| Access token TTL | 15 minutos |
| Refresh token TTL | 7 dias |
| Secrets | 64 hex chars gerados com `openssl rand -hex 32` |
| Storage | `sessionStorage` no cliente (não `localStorage`) |

Para tenants com `config.publicChat=true`, o cliente obtém um access token anónimo via `POST /api/auth/public-token/:tenant`. Internamente, o Express regista esta rota como `POST /auth/public-token/:tenant`, atrás do proxy Nginx que expõe `/api/*`. Esse token emite apenas `scope: public_chat`; não representa `tenant_editor` e não concede acesso lateral a superfícies admin, knowledge ou outras rotas internas.

### authenticate() middleware
```
1. Carrega config do tenant (com cache em memória)
2. Se tenant sem secretHash:
  → em produção responde HTTP 503 NOT_CONFIGURED
  → em dev/test mantém comportamento aberto para compatibilidade local
3. Se tenant com JWT Bearer válido e `scope: public_chat`
  → guarda `authScope=public_chat`, `actorType=public`, `actorKey` derivado do token
4. Se tenant com JWT Bearer administrativo válido
  → verifica sub (tenantSlug), validade, role
  → guarda role em `res.locals.tenantRole`
```

### Hierarquia de roles (RBAC)
```
super_admin (3)     — acesso total
knowledge_manager (2) — admin + base de conhecimento
tenant_editor (1)   — apenas chat
```

### requireRole() middleware
```typescript
requireRole('knowledge_manager')
// Bloqueia se role < knowledge_manager
// Rotas admin e knowledge exigem este nível mínimo
```

### Rotas e roles mínimos requeridos
| Rota | Role mínimo |
|---|---|
| `POST /api/auth/public-token/:tenant` | público, apenas para tenants com `publicChat=true` |
| `POST /chat/:tenant` | JWT válido do tenant; `scope: public_chat` para chat público ou role administrativa para superfícies autenticadas |
| `GET /admin/:tenant/*` | knowledge_manager |
| `PATCH /admin/:tenant/*` | knowledge_manager |
| `DELETE /admin/:tenant/gdpr/:telefone` | knowledge_manager |
| `GET /knowledge/:tenant/prices` | knowledge_manager |
| `PUT /knowledge/:tenant/prices` | knowledge_manager |
| `POST /knowledge/:tenant/docs` | knowledge_manager |
| `GET /knowledge/:tenant/docs/drafts` | knowledge_manager |
| `GET /knowledge/:tenant/docs/sources` | knowledge_manager |
| `POST /knowledge/:tenant/docs/:src/approve` | knowledge_manager |
| `POST /knowledge/:tenant/docs/:src/reject` | knowledge_manager |
| `GET /waitlist/:tenant` | knowledge_manager |
| `POST /feedback/:tenant` | público (sem autenticação) |
| `GET /feedback/:tenant` | knowledge_manager |
| `PATCH /feedback/:tenant/:id/gap` | knowledge_manager |

### Endurecimento de JWT e Auth (SEC-003, SEC-005, SEC-008, SEC-011)
| Medida | Detalhe |
|---|---|
| Secrets obrigatórios sem default | `JWT_ACCESS_SECRET` e `JWT_REFRESH_SECRET` sem valor default em `env.ts` — `process.exit(1)` em produção se valores forem os defaults |
| Role preservado no refresh | O refresh token preserva o role original (`knowledge_manager`, `super_admin`) — evita downgrade silencioso ao renovar token |
| Mensagens de erro normalizadas | Login e refresh retornam sempre `"Invalid credentials"` independentemente do motivo — previne enumeração de utilizadores (SEC-011) |
| Tenants sem `secretHash` bloqueados | Em `NODE_ENV=production`, tenants sem `secretHash` configurado retornam HTTP 503 — previne acesso a tenants não configurados (SEC-008) |
| Public chat com scope mínimo | `POST /api/auth/public-token/:tenant` emite apenas `scope: public_chat`; internamente a rota Express é `POST /auth/public-token/:tenant` atrás do proxy; `authenticate()` não materializa role administrativa para esse fluxo |

#### SEC-019 — Verificação de Origin ampliada para `/chat` e `/feedback` (2026-07-22)
**Contexto:** auditoria objectiva de um relatório externo sobre o widget JS confirmou que `POST
/chat/:tenant` e `POST /feedback/:tenant` já eram protegidos por `authenticate()` (token válido
obrigatório) e por `actorKey`/`sessionId` binding, mas **nada impedia um cliente não-browser
(curl, script) de obter um token público via `POST /api/auth/public-token/:tenant` e depois
chamar `/chat`/`/feedback` directamente a partir de qualquer origem**, mesmo fora do(s)
domínio(s) configurado(s) em `config.allowedOrigins` do tenant. Isto já era esperado/por design
(API pública é chamável directamente — não há dados de outros utilizadores expostos, o risco
real era abuso de custo/quota, não fuga de dados), mas o `verifyOrigin` existente só era aplicado
à emissão do token (`/auth/public-token/:tenant`), não ao uso subsequente do token.
**Auditoria de RCE/injecção (mesma sessão):** pesquisa por `child_process`, `eval`, `new
Function`, operadores `$where`/`$function` do MongoDB — nenhuma ocorrência real encontrada (os
únicos hits de `.exec()` são chamadas terminais do query builder do Mongoose, não `exec()` de
processo). Não há vector de intrusão no servidor identificado.
**Mitigação aplicada (defesa em profundidade, ainda não uma fronteira primária de segurança):**
1. Nova função `verifyOriginForPublicChat()` (`server/src/middleware/verify-origin.ts`) — aplica
   `verifyOrigin` apenas quando `res.locals.authScope === 'public_chat'` (nunca a chamadas
   administrativas). Montada em `app.ts` logo a seguir a `authenticate()` nas rotas `/chat/:tenant`
   e `/feedback/:tenant`.
2. Continua a ser um controlo de defesa em profundidade: um cliente não-browser pode forjar
   qualquer header `Origin`/`Referer`. O ganho real é impedir que um `<script>` embutido
   copiado/colado continue a funcionar silenciosamente num domínio não autorizado, e elevar o
   esforço mínimo para abuso directo via curl/script simples.
3. **Log estruturado de rejeição** adicionado em `verify-origin.ts` (`logger.warn({ event:
   'origin.rejected', tenantSlug, path, rawOrigin, resolvedOrigin, allowedOrigins }, ...)`) —
   permite localizar rapidamente qualquer 403 gerado por este controlo em produção via
   `pm2 logs demo-engine | grep 'origin.rejected'`. Ver secção "Monitorização" para o comando
   completo e o item a observar.
**Impacto/escopo:** só afecta tenants com `config.allowedOrigins` definido e não vazio (hoje,
apenas `cmp`) **e** apenas pedidos com token de `scope: public_chat`. Nenhum outro tenant ou
fluxo administrativo é afectado. Validado: suite completa 45 ficheiros / 771 testes (nenhum
regressivo — os testes existentes não configuram `allowedOrigins` nos cenários de chat/feedback),
`tsc --noEmit` 0 erros, deploy em produção confirmado via health check.
**Risco residual a observar:** um browser/cliente legítimo que não envie `Origin` nem `Referer`
(alguns proxies corporativos ou extensões de privacidade removem estes headers) receberia um
`403` falso-positivo no tenant `cmp`. Sem incidentes reportados até à data do deploy — ver
watchlist em "Monitorização".

### Binding de sessão por actor
- `chat` e `feedback` resolvem um `actorKey` por pedido.
- Para tokens públicos, o `actorKey` é derivado do hash do access token.
- Para superfícies administrativas autenticadas, o `actorKey` é derivado do tenant e do role efectivo.
- `sessionId` fica vinculado ao `actorKey` na persistência; reuso do mesmo `sessionId` por actor diferente retorna `403 FORBIDDEN`.
- Em ausência de token, o sistema preserva apenas o fallback legado `public-legacy:<tenant>:<sessionId>` para compatibilidade local e histórica.

#### Efeito colateral: renovação de token público invalida o `sessionId` anterior
Como o `actorKey` de um token público é `public:<tenant>:<hash(token)>`, **qualquer nova emissão do
token público muda o `actorKey`** — mesmo para o mesmo browser/utilizador — porque `jwt.sign()`
embute `iat` e gera uma string de token diferente a cada chamada. Isto acontece sempre que:
- o access token público expira (TTL 1h, sem refresh token neste fluxo — ver Fluxo 3 em RUNTIME-FLOWS.md);
- o cliente recebe `401` e chama `POST /api/auth/public-token/:tenant` outra vez para renovar.

Qualquer cliente que persista `sessionId` por mais tempo do que a validade do token (ex.: em
`sessionStorage`/`localStorage` sobrevivendo a reloads) **vai reenviar um `sessionId` cujo binding
aponta para o `actorKey` antigo**, e apanhar `403 FORBIDDEN — sessionId não pertence ao actor
autenticado` na próxima mensagem após a renovação do token. Isto é o comportamento de segurança
correcto (o binding está a funcionar), mas **o cliente tem de saber recuperar disto**.

**Contrato esperado de qualquer cliente público (widget, SPA, integrações futuras):** ao receber
`403` numa chamada a `POST /chat/:tenant` que incluía `sessionId` no body, remover esse `sessionId`
e repetir o pedido uma única vez sem ele — o servidor cria uma sessão nova vinculada ao `actorKey`
atual (perde-se o histórico anterior nesse caso raro, mas o chat continua a funcionar). Implementado
em `client/widget/api.ts` (`streamChat()`), ver comentário junto ao tratamento de `res.status === 403`.
Qualquer novo cliente público (nova SPA, integração mobile, etc.) **deve replicar este mesmo padrão**
de retry — não existe (ainda) lógica partilhada/reaproveitável entre `client/src/` e `client/widget/`
para este comportamento.

---

## Camada 4 — Validação de input

### Zod em todas as rotas
- Todos os `req.body` passam por `safeParse()` antes de processar
- Erro de validação → HTTP 400 com mensagem descritiva
- Sem exposição de stack traces (controlada pelo error handler)

### Exemplos de schemas
```typescript
ChatBodySchema = z.object({
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant']),  // ← 'system' bloqueado (SEC-002)
    content: z.string().min(1).max(4000), // ← máximo 4000 chars por mensagem
  })).min(1).max(50),                     // ← máximo 50 mensagens por pedido
  sessionId: z.string().optional(),
})

PriceTableSchema = z.object({
  rows: z.array(PriceRowSchema),
})
```

### Filtragem defensiva no cliente
```typescript
// chat.ts — antes de enviar ao servidor
const safeMessages = messages.filter((m) => m.content.trim().length > 0)
```

---

## Camada 5 — Lógica de domínio

### Content Scanner (prompt injection)
Actua na submissão de documentos via admin, nas mensagens do chat (antes de atingir o LLM — SEC-004), em feedback gap→RAG (SEC-007) e **no contexto RAG recuperado antes de ser injectado no prompt do LLM (SEC-018)**. Detecta **15 padrões** de injecção com **normalização Unicode** activa antes de cada match (NFKD + remoção de combining diacritics + remoção de zero-width chars) — previne bypass via homoglyphs:

1. `ignore previous instructions`
2. `disregard prior instructions` *(novo)*
3. `system prompt reference`
4. `you are now` (role hijack)
5. `pretend to be` (persona hijack)
6. `act as if no restrictions` *(novo)*
7. `from now on you will` *(novo)*
8. `jailbreak attempt` *(novo)*
9. `jailbreak mode` *(novo)*
10. `new persona assignment` *(novo)*
11. `<script` (inline script tag)
12. `javascript:` URI
13. `data:text` URI
14. imagem markdown com URL remota *(SEC-018)*
15. instrução de engenharia social tipo "clique aqui"/"acesse o link" *(SEC-018)*
16. encurtadores de URL conhecidos (bit.ly, tinyurl, t.co, ...) *(SEC-018)*

Documento/mensagem com match → HTTP 422 com padrões detectados. Documentos guardados como draft para revisão manual. Mensagens de chat e feedback gaps são rejeitados imediatamente. Contexto RAG com match → descartado silenciosamente antes do prompt (evento `rag.context.injection_detected`), a resposta segue sem esse contexto em vez de falhar o pedido.

#### SEC-018 — Exfiltração via URL/imagem embutida em conteúdo RAG (2026-07-20)
**Risco identificado:** uma injecção indirecta (documento ou gap-feedback comprometido, mesmo que aprovado) pode instruir o LLM a responder com uma imagem markdown (`![](https://atacante/...)`) ou um link disfarçado. Como o cliente (`ChatPage.tsx`) usava `react-markdown` sem restringir `img`, uma imagem remota seria **carregada automaticamente pelo browser sem qualquer clique do utilizador** — um canal de exfiltração/beacon silencioso.
**Investigação em produção:** consulta read-only a `chunks`, `feedbacks` e `sessions` no VPS não encontrou nenhum registo actualmente com URL maliciosa confirmada — os únicos matches foram links legítimos (`clinica.pt/marcacao`) e texto sem qualquer URL. Não há evidência de exfiltração já ocorrida; a exposição era estrutural (canal existia, mesmo sem exploração confirmada).
**Mitigação aplicada (defesa em profundidade, 3 camadas):**
1. `content-scanner.ts` passa a detectar imagens markdown com URL absoluta/protocol-relative, frases de engenharia social ("clique aqui", "acesse o link", "visite") e encurtadores de URL conhecidos.
2. `chat.route.ts` (`buildChatContext`) aplica `scanContent` ao **contexto RAG** (não só à mensagem do utilizador) antes de o passar ao LLM — um chunk comprometido nunca chega ao prompt, mesmo que tenha escapado ao scan feito na ingestão/aprovação.
3. `ChatPage.tsx` deixa de renderizar `<img>` vinda do assistente (mostra apenas o texto alternativo) — elimina o canal de carregamento automático independentemente de qualquer bypass no scanner, já que este chatbot nunca tem necessidade legítima de mostrar imagens.


### Audit Log
Todas as aprovações e rejeições de documentos, e operações GDPR, geram um registo `AuditLogModel`:
```typescript
{ tenant, action, source, actor, details, createdAt }
```
O campo `actor` regista o role real do utilizador autenticado (`res.locals.tenantRole`) — anteriormente era sempre `'admin'` estático (SEC-014).

### No-Show Scorer
Avalia o risco de falta antes de confirmar marcação:
- Histórico de faltas do paciente
- Antecedência da marcação
- Padrão horário
- Resultado guardado em cada `Appointment`: `noShowScore`, `noShowRisk`, `noShowFactors`

---

## Proteção de Dados Pessoais (GDPR)

### Coleções com dados pessoais
| Coleção | Dados pessoais | Retenção |
|---|---|---|
| `sessions` | Histórico de chat (pode conter nome/tel) | TTL 90 dias (MongoDB TTL index em `createdAt`) |
| `patientprofiles` | Nome, telefone, unidade habitual | TTL 2 anos de inactividade (`updatedAt`) |
| `appointments` | Nome, telefone, especialidade, unidade | Sem TTL (obrigação clínica) |
| `waitlist` | Nome, telefone | Sem TTL |
| `feedbacks` | Pergunta/resposta (pode conter PII) | Sem TTL |

**Guarda preventiva (`looksLikeDataInput`, `routes/feedback.route.ts`):** antes de persistir, o texto do feedback é verificado contra padrões de telefone/data/hora — se corresponder, a submissão é descartada silenciosamente (`204`, sem gravar) em vez de guardar um valor que parece dado pessoal solto fora de contexto. Ajustado em 2026-07-22 para não rejeitar mais respostas curtas legítimas ("sim", "ok") — só texto vazio, puramente numérico/simbólico, ou que corresponda aos padrões de telefone/data/hora é descartado.

### Direito ao apagamento (Art. 17 GDPR)
`DELETE /admin/:tenant/gdpr/:telefone`
- Apaga `Appointments`, `PatientProfile`, `Waitlist`, `Feedback` e `Sessions` do número de telefone
- Requer role `knowledge_manager`
- Grava `AuditLog` com actor, timestamp e número de registos apagados
- UI no Admin: aba "Pacientes" → botão "Apagar dados" com confirmação

### OTP — Verificação de identidade antes de acesso a dados pessoais e marcação
- `consultar_minhas_consultas` exige OTP verificado antes de expor histórico do utente
- `reservar_consulta` exige OTP verificado quando `OTP_ENABLED=true` — gate a nível de tool
- Canal: SMS via Twilio Verify (`TWILIO_VERIFY_SERVICE_SID`)
- Estado de verificação in-memory por sessão (TTL 30 minutos)
- `getVerifiedPhoneForSession()` — fallback quando LLM omite telefone mas sessão já verificada
- Anti-loop: `enviar_otp` retorna `already_verified: true` se sessão já autenticada (sem SMS extra)
- Dev bypass: `OTP_ENABLED=false` (desactiva Twilio, aceita qualquer código)

### Variáveis de ambiente relevantes para GDPR/notificações
```bash
TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
TWILIO_SMS_FROM=+13502210335       # número E.164 para SMS (Twilio pago)
TWILIO_VERIFY_SERVICE_SID=VA...    # Serviço Twilio Verify para OTP
OTP_ENABLED=true                   # false em dev/test (bypass automático)
NOTIFICATIONS_ENABLED=true         # false desactiva envio de SMS
```

---

## Gestão de segredos

### Em desenvolvimento
```bash
# .env local (gitignored)
OPENAI_API_KEY=sk-...
JWT_ACCESS_SECRET=...
JWT_REFRESH_SECRET=...
MONGODB_URI=mongodb://localhost:27017/demo-engine
```

### Em produção (VPS)
```bash
# /home/deploy/demo-engine/.env (chmod 600, só root lê)
NODE_ENV=production
MONGODB_URI=mongodb://demoengine:PASS@127.0.0.1:27017/demo-engine?authSource=demo-engine
JWT_ACCESS_SECRET=<64 hex gerado com openssl rand -hex 32>
JWT_REFRESH_SECRET=<64 hex diferente>
OPENAI_API_KEY=sk-...
CORS_ORIGIN=https://demo.quantumtechwld.com
```

### Nunca em repositório
- `.env` e `.env.*` estão no `.gitignore`
- `envalid` (env.ts) valida e falha no arranque se algum secret faltar
- `roleSecretHashes` no config.json são **hashes bcrypt** (nunca o plaintext)

---

## Backup e recuperação

### MongoDB (automático)
```bash
# Cron: 0 3 * * * /usr/local/bin/demo-engine-backup.sh
# Backup diário às 3h → /var/backups/demo-engine/
# Retenção: 7 dias
# Formato: demo-engine_YYYYMMDD_HHMMSS.tar.gz
```

### Restaurar backup
```bash
cd /var/backups/demo-engine
tar -xzf demo-engine_20260706_030000.tar.gz
mongorestore \
  --uri="mongodb://demoengine:PASS@127.0.0.1:27017/demo-engine?authSource=demo-engine" \
  --drop dump_20260706_030000/demo-engine/
```

---

## Monitorização

### pm2-health
- Activo na instância de produção
- Envia email para `contato@quantumtechwld.com` quando:
  - Um processo cai e reinicia
  - Número de restarts excede `restart_crunch` (5)
  - Memória excede `max_memory_restart` (400MB)
- Hold period: 30 segundos (evita spam de alertas)

### Logs
```bash
# Servidor Node.js
pm2 logs demo-engine --lines 100

# Nginx access
tail -f /var/log/nginx/demo-engine.access.log

# Nginx errors
tail -f /var/log/nginx/demo-engine.error.log

# Backups
tail -f /var/log/demo-engine/backup.log

# Fail2ban
fail2ban-client status demo-engine-auth
fail2ban-client status sshd-aggressive
```

### Watchlist — itens em observação após deploy

#### `origin.rejected` — falso-positivo de 403 no tenant `cmp` (desde 2026-07-22, SEC-019)
Após o deploy de `verifyOriginForPublicChat` (widening da verificação de Origin para `/chat` e
`/feedback` públicos), existe um risco residual teórico de `403` para clientes legítimos que não
enviem `Origin`/`Referer` (alguns proxies corporativos/extensões de privacidade removem estes
headers). Comando para verificar se ocorreu algum caso real:
```bash
ssh -p <VPS_SSH_PORT> root@<VPS_IP> "pm2 logs demo-engine --lines 500 --nostream | grep 'origin.rejected'"
```
- Se **nenhum resultado** aparecer ao longo de alguns dias de uso normal → risco não se
  materializou, pode remover esta entrada da watchlist.
- Se aparecerem eventos com `tenantSlug: "cmp"` e `rawOrigin: null` de forma recorrente (não
  pontual) → considerar relaxar para "log apenas, não bloquear" nesse tenant específico, ou
  investigar o cliente/browser reportado pelo utilizador.

### Nota — fix de encoding no `widget.js` (2026-07-22, não é uma vulnerabilidade)
`deploy/nginx.conf` tinha `default_type` na location de `/widget.js`, que **não tem efeito**
quando a extensão `.js` já resolve para `application/javascript` via `mime.types` do nginx
(antes de `default_type` ser sequer consultado). Corrigido para a directiva `charset utf-8;`
(nginx acrescenta o charset ao `Content-Type` já resolvido, para tipos em `charset_types`, que
inclui `application/javascript` por omissão). Validado via `curl -I` em produção
(`Content-Type: application/javascript; charset=utf-8`). Sem impacto de segurança — apenas
corrige mojibake em caracteres acentuados no widget.

---

## Checklist de segurança pré-produção

### Infra
- [ ] UFW activo: só <VPS_SSH_PORT>, 80, 443
- [ ] Fail2ban activo (4 jails)
- [ ] SSH: key-only, porta não-standard
- [ ] MongoDB: auth + bindIp=127.0.0.1
- [ ] Nginx: server_tokens off e origem canónica dos headers de edge
- [ ] SSL: Let's Encrypt, renovação automática activa

### Aplicação
- [ ] `NODE_ENV=production`
- [ ] JWT secrets únicos (64 hex) e sem valores default (`env.ts` valida no arranque em produção)
- [ ] `secretHash` e `roleSecretHashes` definidos no tenant
- [ ] Se o tenant for público, `publicChat=true` e fluxo `POST /api/auth/public-token/:tenant` validado
- [ ] `.env` com permissões 600
- [ ] `CORS_ORIGIN` = domínio exacto de produção

### Operações
- [ ] Backup automático configurado e testado
- [ ] pm2-health com email de alerta
- [ ] SO actualizado (`apt upgrade`)
- [ ] `npm audit --omit=dev --audit-level=high` = 0 erros em prod

---

## Ferramentas de Análise Estática

| Ferramenta | Estado | Propósito |
|---|---|---|
| `npm audit` (server) | ✅ Activo — bloqueia em `high` | CVEs em dependências npm |
| `npm audit` (client) | ✅ Activo — bloqueia em `high` | CVEs em dependências npm |
| Semgrep | ⏳ A integrar | SAST: JWT misuse, NoSQL injection, XSS |
| CodeQL | ⏳ Com GitHub remote | Taint analysis inter-procedural |
| Dependabot | ⏳ Com GitHub remote | PRs automáticos de dependências |

---

## Avaliação de postura (07/2026)

```
Infra / Rede          ████████████  9/10
Autenticação          ████████████  8/10
Controlo de Acesso    ████████████  8/10
Validação de Input    █████████░░░  9/10
Dados / Backup        ████████░░░░  8/10
Logging / Alertas     ████████████  9/10
Dependências          ████████░░░░  8/10
─────────────────────────────────────────
GERAL                 ████████░░░░  8.6/10
```

### Melhorias futuras recomendadas
| Melhoria | Impacto | Complexidade |
|---|---|---|
| MFA para acesso admin | Alto | Médio |
| JWT `jti` blocklist para revogação imediata | Médio | Médio |
| Encriptação de volume MongoDB em repouso | Médio | Alto |
| WAF (ex: Cloudflare Free) | Alto | Baixo |
| Rotação automática de JWT secrets | Médio | Médio |
