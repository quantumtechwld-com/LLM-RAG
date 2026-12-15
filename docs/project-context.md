# demo-engine — Context Package

> **Última actualização:** 2026-12-15 | Mantido por: `@knowledge-manager`
> Este ficheiro é o **ponto de entrada de contexto** para todos os agentes e engenheiros.
> A contagem de testes abaixo é a **fonte canónica** do projecto — outros documentos (`START-HERE.md`, `FEATURES.md`, `TESTING.md`, `DEPLOYMENT.md`, `STABILIZATION-GAPS.md`) devem referenciar este ficheiro em vez de repetir o número, para evitar desactualização espalhada.

---

## O que é este projecto

Motor de chat multi-tenant com RAG (Retrieval-Augmented Generation), agendamento de consultas via LLM, verificação de identidade por OTP, lembretes SMS proactivos e painel admin. Desenhado para funcionar como plataforma de saúde digital para múltiplos tenants (clínicas, consultórios).

**Tenant actual em produção:** Grupo Saúde Plus (`cmp`) — demo.quantumtechwld.com

---

## Stack Tecnológica

| Camada | Tecnologia | Versão |
|---|---|---|
| Runtime | Node.js | 20 LTS |
| Linguagem | TypeScript | strict mode |
| Framework API | Express | 4 |
| Base de dados | MongoDB + Mongoose | local (Atlas Vector Search futuro) |
| Frontend | React | 18 |
| Build tool | Vite | 6.4.3 |
| CSS | Tailwind CSS | v4 |
| UI Components | Shadcn/UI | base-nova (canary) |
| Logs | Pino | — |
| Validação | Zod | todos os endpoints |
| Auth | JWT por tenant | roles hierárquicos |
| Testes server | Vitest + supertest + mongodb-memory-server | — |
| Testes E2E | Playwright | structural + smoke |
| Language detection | franc-min | offline, 0ms latência |
| Deploy | PM2 + Nginx | VPS HostGator |
| LLM | GPT-4o-mini (padrão) / GPT-4o (tenant `cmp`) | via OpenAI API |
| SMS/OTP | Twilio (SMS + Verify) | — |

---

## Princípio Arquitectural CRÍTICO

> **Tudo é engine-level.** Nunca hardcodar `tenantSlug` no código.

Cada feature funciona para qualquer tenant. A configuração específica de cada tenant vive em `configs/<slug>/config.json`. O código nunca deve ter `'cmp'` ou qualquer outro slug hardcoded.

---

## Arquitectura do Sistema

```
configs/<slug>/config.json
         │
         ▼
   Chat Request (SSE)
         │
         ▼
   Triage Agent ──── Intent Classification
         │
         ├── FAQ Agent ──────── RAG (chunks + embeddings)
         ├── Scheduling Agent ── MongoDB (appointments)
         └── Complaint Agent ─── escalation
         │
         ▼
   Proactive Agent (PM2 cron 18h UTC)
         │
         ▼
   Twilio SMS (lembretes 24h antes)
```

**Layers:** `Route → Service → Repository → Model`
**Regra:** Cada camada só conhece a imediatamente abaixo. Nunca Model directamente de Route.

---

## Regras Não Negociáveis

```
✗ Sem any TypeScript sem justificação explícita
✗ Sem console.log — usar pino logger
✗ Sem secrets hardcoded — sempre via env.ts + variáveis de ambiente
✗ Sem lógica de negócio em routes — usar services/repositories
✗ Sem N+1 queries — usar aggregation pipelines ou Map
✗ Sem window.confirm() — usar Shadcn AlertDialog
✗ Sem tenantSlug hardcoded — sempre como parâmetro
✓ requireRole() obrigatório em todos os endpoints protegidos
✓ Zod obrigatório em todos os endpoints com input
✓ asyncRoute wrapper em todos os handlers assíncronos
```

---

## Postura de Segurança

**Vaga de segurança e deploy concluídos em 2026-07-14.** Auditoria adicional e hardening em
**2026-07-22 (SEC-019)**: fact-check objectivo de um relatório externo sobre o widget JS não
encontrou vulnerabilidades reais além de um bug cosmético de encoding (charset em falta no
`widget.js`, corrigido no nginx); auditoria de RCE/injecção não encontrou vectores (`eval`,
`child_process`, `$where`); `verifyOriginForPublicChat` alarga a verificação de `allowedOrigins`
de `POST /chat/:tenant` e `POST /feedback/:tenant` (antes só na emissão do token público), com
log estruturado (`event: 'origin.rejected'`) para observabilidade. Detalhe completo em
`docs/SECURITY.md` (SEC-019) e `/memories/repo/demo-engine-roadmap.md`.

5 camadas de defesa em profundidade:

1. **Infra/Rede** — UFW + Nginx à frente do Node; edge com headers normalizados sem duplicação aparente; TLS 1.3, HSTS, `server_tokens off`
2. **Express** — Helmet, CORS restrito, body limit 1MB, rate limiters dedicados (auth, chat e emissão de token público)
3. **Auth** — JWT HS256 (15m access / 7d refresh para admin; 1h para token de chat público controlado), role preservado no refresh, tenants sem `secretHash` bloqueados em produção
4. **Validação** — Zod em todos os endpoints; `role:'system'` rejeitado no chat; content max 4000 chars
5. **Domínio** — Content scanner (12 padrões + normalização Unicode); scan activo em chat e feedback→RAG; audit log com actor real

**SAST:** `npm audit` bloqueia em `high` (server e client); Semgrep a integrar.

---

## Stack de Testes (deve estar verde antes de qualquer commit)

```bash
cd server && npx vitest run          # 2026-12-14: 59 ficheiros, 1109 testes, 0 falhas
cd server && npx tsc --noEmit        # 0 erros
cd client && npx tsc --noEmit        # 0 erros
npx tsc --project tsconfig.e2e.json --noEmit  # 0 erros E2E
cd client && npm run build           # 2026-12-14: EXIT 0; npm audit sem vulnerabilidades
                                      # Vite mantém aviso de chunk principal > 500 KB
```

---

## Autenticação e Autorização

- **Mecanismo**: JWT por tenant, com dois perfis de acesso distintos
- **Roles hierárquicos**: `tenant_editor` < `knowledge_manager` < `super_admin`
- **OTP**: Twilio Verify para verificação de identidade em marcações de consulta (`OTP_ENABLED=true`)
- **Chat protegido**: tenants com `secretHash` usam `POST /auth/login` ou auto-login com `?key=<secret>` para obter JWT de chat/admin conforme o caso
- **Chat público controlado**: acesso público já não significa tenant totalmente público; quando `publicChat=true`, o cliente pede um JWT anónimo em `POST /api/auth/public-token/:tenant` e passa a operar com `scope: public_chat`, sem promoção administrativa
- **Produção**: tenants sem `secretHash` não ficam expostos por omissão; o middleware bloqueia tenants não configurados para produção
- **Admin**: continua dependente de roles e hashes próprios em `roleSecretHashes`; acesso público ao chat não concede `super_admin`
- **Sessões**: histórico de chat e submissão de feedback estão ligados ao `actorKey` autenticado para impedir reutilização lateral de `sessionId`

### Fluxos de acesso suportados

1. **Tenant protegido**
      - `secretHash` presente
      - Chat/admin exigem JWT válido para o slug
2. **Tenant com chat público controlado**
      - `publicChat=true`
      - Cliente obtém token anónimo via `POST /api/auth/public-token/:tenant`
      - Token fica limitado a `scope: public_chat`, sem role administrativa
3. **Tenant sem configuração de acesso para produção**
      - Sem `secretHash`
      - Em `NODE_ENV=production`, responde `503 NOT_CONFIGURED`

---

## Estrutura de Directórios

```
server/src/
  routes/       ← Express routes + validação Zod
  services/     ← lógica de negócio
  repositories/ ← acesso a dados MongoDB
  models/       ← schemas Mongoose
  agents/       ← agentes LLM (triage, FAQ, scheduling, complaint, proactive)
  core/         ← agent-router, triage, content-scanner
  tools/        ← agenda.tool (tool calling do LLM)
  scripts/      ← scripts de manutenção e ingestão

client/src/
  pages/        ← ChatPage, AdminPage
  components/   ← UI + ui/ (Shadcn)
  api/          ← http.ts, admin.ts, chat.ts, auth.ts
  hooks/        ← useTenantTheme, etc.

configs/<slug>/
  config.json   ← configuração do tenant (NUNCA fazer upload do local para VPS)
  docs/*.md     ← documentação RAG do tenant
```

---

## Catálogo Operacional e Ferramentas de Agenda

### Catálogo do tenant `cmp` (Grupo Saúde Plus) — estado 2026-07-17

| Métrica | Valor |
|---|---|
| Profissionais | 41 (cobertura completa) |
| Ofertas activas | 171 |
| Especialidades cobertas | 41/41 |

Fonte: `server/src/catalogs/cmp.catalog.ts`. MongoDB re-seedado com estes dados.

### Agenda Tool — ferramentas disponíveis (`tools/agenda.tool.ts`)

| Ferramenta | Descrição |
|---|---|
| `buscar_disponibilidade` | Slots disponíveis para uma data (dias úteis + sábado) |
| `reservar_consulta` | Valida slot e cria uma proposta; a marcação só é persistida após confirmação explícita |
| `cancelar_consulta` | Cancela marcação; notifica o próximo na lista de espera |
| `avaliar_risco_no_show` | Score 0–100 por historial + factores temporais |
| `entrar_na_fila` | Adiciona utente na fila FIFO com preferência de data |
| `consultar_minhas_consultas` | Histórico de marcações do utente (requer OTP verificado) |
| `enviar_otp` | Envia código de verificação por SMS (Twilio Verify) |
| `verificar_otp` | Valida código e marca sessão como autenticada |
| `consultar_minha_fila` | Busca entradas activas na lista de espera pelo telefone verificado (requer OTP) |
| `cancelar_fila` | Cancela entrada na lista de espera pelo `filaId` |
| `listar_opcoes_agenda` | Lista unidades onde uma especialidade tem profissionais activos |
| `calcular_data` | Converte expressão de data em `YYYY-MM-DD` (suporta: “dia 20”, “20”, “20/07”, “20 de julho”, “próxima segunda”) |

As propostas de marcação são limitadas por tenant, sessão, actor e canal, expiram em 10 minutos
e são revalidadas antes de confirmar. O fluxo de paciente aplica-se ao chat web/widget e à
confirmação textual suportada no WhatsApp; não cobre criação manual no Admin. O consentimento
registado server-side é um controlo técnico, não uma afirmação de validade legal do texto ou da
base legal. Ver [FEATURES.md](FEATURES.md) para os limites e detalhes do fluxo.

**Estado de aprovação: EM APROVAÇÃO.** O texto aprovado do aviso e a base legal para tratar
dados de especialidade/saúde ainda não foram fornecidos. A implementação prossegue; enquanto a
aprovação estiver pendente, não afirmar conformidade ou clearance legal/security.

### Guardrail Operacional (`services/operational-catalog.service.ts`)

Antes de qualquer chamada ao LLM, o guardrail classifica a mensagem e determina a fonte de contexto:

| Situação | Comportamento |
|---|---|
| Especialidade encontrada com profissionais activos + unit/service resolvidos | `confirmed` — contexto canónico completo ao LLM |
| Especialidade encontrada com profissionais, mas sem unit/service completos | `confirmed` — contexto parcial (preço, profissionais, unidades) ao LLM |
| Especialidade encontrada, mas sem profissionais activos | `not-operational` — passa ao LLM via RAG |
| Nenhum critério resolve | `not-operational` — nunca retorna fallback genérico directo |

**`isReferencedWithAliases` activo:** normaliza sinónimos coloquiais — “cardiologista” → “Cardiologia”, “pediatra” → “Pediatria”.
**`normalizeCatalogText`:** normaliza en dash (–) e em dash (—) para espaço (fix para nomes de unidades com travessão).

---

## Decisões Arquitecturais Chave (ADRs)

| ADR | Decisão | Estado |
|---|---|---|
| [ADR-001](adr/001-mern-stack.md) | Stack MERN (MongoDB + Express + React + Node) | Accepted |
| [ADR-002](adr/002-mongodb-vector-search.md) | MongoDB Vector Search (fallback in-memory) | Accepted |
| [ADR-003](adr/003-multi-tenant-config.md) | Multi-tenant via config.json por slug | Accepted |
| [ADR-004](adr/004-multilingual-language-lock.md) | Language Lock para consistência multilíngue (franc-min + topK:5 + session voting) | Accepted |
| [ADR-005](adr/005-otp-twilio-verify.md) | OTP via Twilio Verify para marcações | Accepted |
| [ADR-006](adr/006-gdpr-ttl-data-minimization.md) | GDPR: TTL sessions 90d, perfis 2 anos, sem especialidade em PatientProfile | Accepted |
| [ADR-007](adr/007-proactive-agent-pm2-cron.md) | Proactive Agent: PM2 cron (não node-cron) para lembretes SMS | Accepted |
| [ADR-008](adr/008-operational-catalog-guardrail.md) | Catálogo operacional multi-profissional (`cmp`: 41 prof. / 171 ofertas) + guardrail contextual | Accepted |
| [ADR-009](adr/009-rag-catalog-knowledge-sources.md) | 6 fontes de conhecimento RAG/Catálogo + regra de fronteira (factos operacionais vs. conteúdo narrativo) | Accepted |
| [ADR-010](adr/010-dashboard-architecture.md) | Dashboard admin padrão engine-level: Recharts + TanStack Table + sidebar + registo de widgets config-driven | Accepted |
| [ADR-011](adr/011-google-calendar-per-professional.md) | Integração Google Calendar por profissional (OAuth2 Authorization Code + PKCE, best-effort, keyring AES-256-GCM) | Accepted — código implementado e testes focados verdes; não configurado nem validado em produção |
| [ADR-012](adr/012-payment-provider-adapter.md) | Módulo de pagamento engine-level via Payment Provider Adapter (multi-PSP, multi-país, refund-ready) | **Accepted** (Stripe implementado 2026-07-29) |

---

## GDPR e Dados Sensíveis

- **Dados de saúde (Art. 9)**: especialidade médica removida de `PatientProfile` — nunca persistida
- **Dados pessoais**: nome, telefone, histórico consultas — base legal: execução de contrato (Art. 6.1b)
- **TTL**: sessões 90 dias, perfis 2 anos de inactividade
- **Direito ao esquecimento**: `DELETE /admin/:tenant/gdpr/:telefone` → apaga tudo
- **Consentimento**: banner obrigatório no chat antes da primeira mensagem
- **Pendente**: notificar CNPD, nomear DPO

---

## Produção (VPS)

| Item | Valor |
|---|---|
| VPS | HostGator, <VPS_IP> |
| SSH | porta <VPS_SSH_PORT> (key-only) |
| App dir | `/home/deploy/demo-engine/` |
| Bind interno Node | `127.0.0.1:3001` atrás de Nginx |
| URL chat | `https://demo.quantumtechwld.com/cmp?key=<chave>` |
| URL admin | `https://demo.quantumtechwld.com/cmp/admin` |
| Health check | `https://demo.quantumtechwld.com/api/health` |

> ⚠️ **NUNCA** fazer upload de `configs/cmp/config.json` local para VPS — destrói `secretHash` e `roleSecretHashes`.

### Estado operacional confirmado em 2026-07-17

- Deploy de segurança concluído (2026-07-14) com sucesso
- Catálogo cmp expandido para 41 profissionais / 171 ofertas / cobertura completa (2026-07-17)
- Modelo LLM do tenant `cmp` actualizado para `gpt-4o`
- Novas ferramentas de fila: `consultar_minha_fila`, `cancelar_fila`
- Guardrail operacional com contexto parcial (não mais fallback genérico)
- Node em produção bound a `127.0.0.1:3001`, exposto apenas via Nginx

### Adições confirmadas entre 2026-07-17 e 2026-07-21

- **Catálogo operacional editável via Admin (T1-02/T1-04, 2026-07-20)** — sub-tab "Catálogo" no
  Admin permite activar/desactivar especialidades (`PATCH /knowledge/:tenant/catalog/specialties/:id`),
  engine-level (funciona para qualquer tenant com catálogo persistido, sem hardcode de slug).
  **Implementação local, não implantada nesta branch:** gestão Admin `GET/POST/PATCH
  /knowledge/:tenant/catalog/offers` e CLI `npm run tenant:provision`. O CLI cria a config no
  filesystem e catálogo MongoDB vazio, com pagamentos desligados e sem credenciais. A gestão de
  ofertas exige entidades já existentes; catálogo-base, conteúdo/ingestão RAG, credenciais e
  onboarding completo continuam pendentes. Ver [TENANTS.md](TENANTS.md#provisionamento-básico-local),
  [ENGINE.md](ENGINE.md#pendências-conhecidas) e [STABILIZATION-GAPS.md](STABILIZATION-GAPS.md).
- **Widget embutido para sites externos ("Opção C", 2026-07-20)** — `client/widget/widget.ts`,
  compilado por `npm run build:widget` para `client/dist-widget/widget.js`. **Artefacto
  completamente separado** do build principal (`client/dist`, via `npm run build`) — um deploy do
  widget nunca actualiza o cliente principal e vice-versa. Ver [WIDGET-INTEGRATION.html](WIDGET-INTEGRATION.html).
- **SEC-018 (2026-07-20)** — content-scanner passou a detectar exfiltração via URL/imagem
  embutida em conteúdo RAG (16 padrões totais, normalização Unicode). Ver
  [SECURITY.md](SECURITY.md).
- **Fix de sessão expirada no Admin (2026-07-21)** — evento `admin-session-expired` em
  `client/src/api/http.ts` + listener em `AdminPage.tsx` substitui o erro cru `401` a meio das
  tabelas por um aviso de sessão expirada com re-login. Ver `AGENTS.md` (Incidente 3) para a
  armadilha de deploy (`scp` aninhado) descoberta ao corrigir isto.

### Adições confirmadas em 2026-07-22

- **Latência de chat no widget diagnosticada** — lentidão relatada com um único utilizador
  root-caused a `RateLimitError` 429 da OpenAI contra `gpt-4o` (limite de 30 000 TPM do tenant
  `cmp`), não a um bug do widget. Widget e SPA principal partilham o mesmo comportamento de
  autenticação/CORS/erro — confirmado por leitura de código, não são diferenciadores.
- **`config.agent.triageModel` (novo campo engine-level)** — permite escolher um modelo OpenAI
  mais leve só para a chamada de triagem/classificação de intenção, independente de `llm.model`
  (usado na resposta do especialista). Implementado em `shared/types.ts` (schema),
  `server/src/services/tenant.service.ts` (validação Zod) e `agents/triage.agent.ts` (uso).
  Retrocompatível — sem o campo, usa-se `llm.model` como antes. Activado em produção para `cmp`
  com `"triageModel": "gpt-4o-mini"` (editado directamente no VPS, preservando `secretHash`).
  Reduz consumo de TPM sem esperar por um aumento de tier da OpenAI.
- **Prefetch de token no widget** — `client/widget/api.ts` exporta `prefetchToken()`, chamado a
  partir de `widget.ts`'s `init()` em paralelo com `fetchTenantUi` (fire-and-forget, sem
  `await`), escondendo a latência do round-trip de obtenção do JWT antes do primeiro envio de
  mensagem.
- **Fix do guard `looksLikeDataInput` em `POST /feedback/:tenant`** — investigação de produção
  (Mongo + logs) confirmou feedback do widget a devolver `204` sem gravar documento. Causa: a
  condição genérica `t.length < 10 || !/[a-zA-ZÀ-ú]{3}/.test(t)` descartava qualquer resposta
  curta, mesmo com letras reais ("sim", "ok", "obrigado"). Substituída por
  `t.length === 0 || !/[a-zA-ZÀ-ú]/.test(t)` — mantém a rejeição de telefone/data/hora e texto
  sem letras, mas deixa de descartar feedback conversacional legítimo só por ser curto. 6 novos
  testes em `server/tests/feedback.route.test.ts`.
- Suite completa validada após os 3 fixes: 45 ficheiros, 770 testes, 0 falhas; `tsc --noEmit`
  limpo em server e client. Deploy completo para produção (VPS) concluído no mesmo dia.

### Adições confirmadas em 2026-07-25

- **Persistência de sessão Admin via refresh token silencioso (F27)** — o access token de 15 min
  do Admin deixou de forçar sempre um novo login: `client/src/api/auth.ts` ganhou
  `refreshAdminSession()` (troca o refresh token guardado por um par novo via
  `POST /api/auth/refresh`, com deduplicação de chamadas concorrentes), `storeRefreshToken()` /
  `clearRefreshToken()` e `revokeAdminSession()` (`POST /api/auth/logout` no logout explícito,
  best-effort). `client/src/api/http.ts` tenta este refresh antes de emitir
  `admin-session-expired` (F26) no 401 de scope admin. **Sem alterações no servidor** — o
  mecanismo de rotação de refresh tokens (TTL 7 dias) já existia por completo em
  `services/auth.service.ts`, só faltava ligá-lo ao cliente. 20 novos testes unitários em
  `client/src/api/auth.test.ts` e `client/src/api/http.test.ts` (56/56 testes do client
  passam); `tsc --noEmit` e `npm run build` (client) validados sem regressão. Ver
  [FEATURES.md](FEATURES.md#f27--persistência-de-sessão-admin-via-refresh-token-silencioso-2026-07-25).
- **FIX-A/B — preço de Psicologia não surgia numa pergunta de seguimento (F28)** — diagnóstico
  completo de 4 causas combinadas: `topK:5` (ADR-004, mitigação de mistura de idiomas
  reaproveitada globalmente), busca vectorial sem reformulação de query conversacional, ausência
  de injecção determinística para o chunk de `tabela-precos` (assimetria face ao catálogo de
  especialidades) e `CONSULTATION_WORD_REGEX` só reconhecendo "consulta" (Psicologia usa
  "sessão"). Implementado em `server/src/routes/chat.route.ts`: `withPriceContext()` força a
  inclusão do chunk de `config.rag.priceSource` sempre que a mensagem tiver intenção de preço,
  espelhando `withCatalogContext()`; `CONSULTATION_WORD_REGEX` alargado para
  `/consulta|sess[aã]o|avalia[cç][aã]o/i`; `dropConflictingPriceChunks` deixou de exigir que o
  preço já estivesse entre os chunks recuperados para remover `€` conflituantes de outras fontes
  — evita reintroduzir o bug price-context-conflation (2026-07-21). 3 testes novos em
  `server/tests/chat.route.test.ts`. Suite completa validada: 49 ficheiros, 946 testes, 0
  falhas; `tsc --noEmit` 0 erros (server, client, e2e). Deploy do servidor concluído em produção
  no mesmo dia (health check OK). Restante (query rewriting conversacional, desacoplar `topK` do
  ADR-004, hybrid search, reranking, RAG eval/golden-set) mapeado como plano pendente em
  `/memories/repo/demo-engine-roadmap.md`. Ver
  [FEATURES.md](FEATURES.md#f28--injecção-determinística-de-preço--vocabulário-alargado-2026-07-25).

---

## Módulo de Pagamento — Estado 2026-07-29

### O que está implementado (Sprint 1 — código em produção, feature OFF)

| Componente | Ficheiro | Estado |
|---|---|---|
| `TenantPaymentConfig` em `shared/types.ts` | `shared/types.ts` | ✅ |
| `PaymentProviderAdapter` interface | `services/payment/provider.interface.ts` | ✅ |
| Stripe adapter (MB WAY, Multibanco, Pix, Cartão) | `services/payment/stripe.adapter.ts` | ✅ |
| Payment registry (lazy init) | `services/payment/registry.ts` | ✅ |
| Payment service (checkout, webhook, refund, expiry, cancel) | `services/payment/payment.service.ts` | ✅ |
| Payment model + índices | `models/payment.model.ts` | ✅ |
| Payment repository | `repositories/payment.repository.ts` | ✅ |
| Payment routes (webhook + admin refund) | `routes/payment.route.ts` | ✅ |
| `pending_payment` no `AppointmentStatus` | `models/appointment.model.ts` | ✅ |
| Índice slot renomeado (`uniq_bookable_*`) | `models/appointment.model.ts` | ✅ GAP-26 |
| `isSlotBooked` + `getBookedSlotIds` incluem `pending_payment` | `repositories/appointment.repository.ts` | ✅ |
| `cancelAppointment` check-before-cancel com mensagem por estado | `tools/agenda.tool.ts` | ✅ |
| Confirmação explícita da proposta cria `pending_payment` + checkout quando aplicável | `tools/agenda.tool.ts` | ✅ |
| `llm.service.ts` — branch `paymentPending` anti-alucinação | `services/llm.service.ts` | ✅ GAP-03 |
| Rate limiter dedicado para webhook | `app.ts` | ✅ GAP-13 |
| `APP_BASE_URL` em `env.ts` (engine-level) | `env.ts` | ✅ PAY-005 |
| Aviso startup Stripe secrets em produção | `env.ts` | ✅ PAY-003 |
| Terminal status guard no webhook (PAY-002) | `payment.service.ts` | ✅ |
| `cancelPaymentForAppointment` (GAP-07) | `payment.service.ts` | ✅ |
| Script PM2 cron de expiração | `scripts/expire-payments.ts` | ✅ TASK-09 / DB-005 |
| Orphan appointment fallback no cron | `scripts/expire-payments.ts` | ✅ DB-006 |
| PM2 entry `demo-engine-payment-expiry` | `deploy/ecosystem.config.cjs` | ✅ |
| Integration test do ciclo completo (13 testes) | `tests/integration/payment-cycle.integration.test.ts` | ✅ Passo 3 protocolo |

### Pendente (Sprint 2 — não bloqueante para o código ir a produção)

| Item | Descrição |
|---|---|
| **TASK-07/08** | Admin UI — tab "Pagamentos" no `AdminPage.tsx` + rotas admin de listagem |
| **GAP-09** | ✅ Resolvido: cancelamentos de pagamentos persistem intenção de promoção e o cron retoma promoções/expirações da lista de espera (`waitlist-automatic.service.ts`; ver [FEATURES.md](FEATURES.md#f32--promoção-automática-da-lista-de-espera-2026-12-15)) |
| **GAP-10** | `consultar_minhas_consultas` mostrar `pending_payment` com data de expiração |
| **TASK-10** | Activar tenant `cmp` — adicionar bloco `"payment"` ao `config.json` no VPS + configurar `STRIPE_WEBHOOK_SECRET` |

### Pré-requisitos antes do primeiro deploy

- [ ] Criar conta Stripe em stripe.com e obter `sk_live_*` + `whsec_*`
- [ ] Configurar `STRIPE_SECRET_KEY` e `STRIPE_WEBHOOK_SECRET` no `.env` do VPS
- [ ] Após deploy: `mongosh --eval 'db.appointments.dropIndex("uniq_active_appointment_slot_per_tenant")'`
- [ ] Reviews ainda pendentes: **`@code-reviewer`** + **`@knowledge-manager`** + Engineering Manager sign-off

### Reviews concluídos

| Review | Estado | Issues resolvidos |
|---|---|---|
| Security Engineer | ✅ Concluído 2026-07-29 | PAY-001 a PAY-009 (todos) |
| Database Engineer | ✅ Concluído 2026-07-29 | DB-001, DB-005, DB-006 (todos críticos/altos) |
| Code Reviewer | ✅ Concluído 2026-07-29 | PAY-001 (crítico) a PAY-010 (todos) |

---

### Adições confirmadas em 2026-07-29

- **Módulo de Pagamento — Sprint 1 (ADR-012, Stripe adapter)** — implementação completa do ciclo `pending_payment → checkout → webhook → active → refund/cancel`. Provider Stripe suporta MB WAY, Multibanco (Portugal), Pix (Brasil) e cartão (global). Feature off por defeito — activada por tenant via `config.payment.enabled`. Passa o Protocolo de Auditoria Pré-Implementação completo (tsc + grep + 13 integration tests). Todos os issues de Security Engineer (9) e Database Engineer (críticos/altos) resolvidos. Script PM2 de expiração (`expire-payments.ts`) criado seguindo padrão Incidente 2. Índice MongoDB renomeado para `uniq_bookable_appointment_slot_per_tenant` (GAP-26) para evitar `IndexKeySpecsConflict` no deploy. 51 ficheiros de teste, 974 testes, 0 falhas.

---

## Documentação de Referência

| Documento | O que cobre |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Arquitectura detalhada, fluxos, componentes |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Setup local, comandos, dev workflow |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Deploy VPS, checklist, configuração Nginx/PM2 |
| [TESTING.md](TESTING.md) | Estratégia de testes, Vitest, Playwright |
| [SECURITY.md](SECURITY.md) | OWASP, GDPR, práticas de segurança |
| [FEATURES.md](FEATURES.md) | Features implementadas com estado |
| [TENANTS.md](TENANTS.md) | Como criar e configurar tenants |
| [INGEST.md](INGEST.md) | Pipeline de ingestão RAG |
| [agents/agent-registry.md](agents/agent-registry.md) | Catálogo de todos os agentes |
| [START-HERE.md](START-HERE.md) | Onboarding — começar aqui |
| [AGENTS.md](../AGENTS.md) | Operações VPS, deploy checklist, comandos |

### ⚠️ Gap conhecido em aberto (2026-07-25) — gate `npm audit` do client bloqueado

`cd client && npm run build` inclui `npm audit --omit=dev --audit-level=high` como gate. Este gate
está actualmente **vermelho**, por vulnerabilidades pré-existentes (não introduzidas por nenhuma
mudança recente): `postcss <=8.5.17` (path traversal em source maps, GHSA-r28c-9q8g-f849, high) e
`react-router 6.0.0–7.17.0` (open redirect / constructor injection, moderate). `npx tsc --noEmit`
(client) passa normalmente — só o wrapper `npm run build` fica bloqueado pelo `npm audit`. Correcção
(`npm audit fix`) não foi aplicada nesta sessão por estar fora do escopo pedido e por poder envolver
um bump de major version do `react-router` com potencial breaking change — requer validação própria
(Frontend Engineer + QA Engineer) antes de aceitar. Enquanto não resolvido, qualquer deploy do
`client/dist` deve compilar com `npx vite build` directamente (bypassando o wrapper `npm run build`)
após confirmar `npx tsc --noEmit` limpo, documentando explicitamente o bypass do gate de auditoria.
