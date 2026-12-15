# Development Guide — Demo Engine

Guide for continuing development. Covers architectural rules, the local development workflow, and feature history.  
For feature inventory, see [FEATURES.md](FEATURES.md). For tenant config, see [TENANTS.md](TENANTS.md).

> Last updated: 2026-12-15

---

## Context

**Demo Engine** is a multi-tenant AI engine targeting any vertical without code changes. The system includes a full multi-agent router, JWT+RBAC authentication, RAG with Atlas Vector Search, rate limiting, no-show prediction, document approval pipeline and a full admin dashboard.

**Project location:** `C:\Users\HP\Desktop\DESENVOLVIMENTO\demo-engine`  
**Produção:** `https://demo.quantumtechwld.com` (HostGator VPS, Ubuntu 22.04)

All code, comments, commit messages, and documentation are in **English**.

---

## Architectural Rules

Every contributor must respect these invariants. They are enforced by TypeScript strict mode, ESLint, and the test suite.

1. **Layer boundaries** — `core/` imports nothing from Express, Mongoose, or routes. Services import from `core/` and `repositories/`. Routes import from `services/` and `core/` only. No cross-layer imports.

2. **No `any`** — TypeScript strict mode is on. `@typescript-eslint/no-explicit-any` is enforced. If a cast is unavoidable, add a comment explaining why.

3. **No throws for domain logic** — functions in `core/` and `services/` return `Result<T, AppError>`. Only `middleware/error-handler.ts` writes error responses. Route handlers call `next(error)` to delegate.

4. **No `console.*`** — use `logger` from `src/logger.ts` (Pino structured JSON). ESLint enforces this.

5. **Secrets never in repo** — `.env` is gitignored. `envalid` (in `env.ts`) validates all secrets at startup and exits with a clear error if anything is missing.

6. **Zod for all external input** — request bodies, tenant config files, and any third-party API response that reaches domain logic must pass a Zod schema before use.

7. **exactOptionalPropertyTypes** — TypeScript is configured with this flag. You cannot pass `{ key: undefined }` where `key?` is optional. Use a ternary or two separate object literals.

8. **noUncheckedIndexedAccess** — array access returns `T | undefined`. Always guard array element access.

9. **Test isolation** — Vitest runs test files in parallel workers sharing one MongoDB instance. All `beforeEach` cleanup must be scoped to identifiers owned by that test file (sessionId, namespace, tenantSlug). Never use `deleteMany({})`.

---

## What Is Implemented

### Phase 1 — Foundation

| File | Purpose |
|---|---|
| `core/errors.ts` | `AppError` class + `ErrorCode` enum |
| `core/result.ts` | `Result<T,E>` = `Ok<T> \| Err<E>` + helpers |
| `core/chunker.ts` | `splitIntoChunks()` — paragraph-aware text splitting |
| `core/async-route.ts` | Wraps async Express handlers — pipes errors to `next()` |
| `services/tenant.service.ts` | `getTenant(slug)` — reads + validates `config.json`, in-process cache |
| `services/embedding.service.ts` | `createEmbedding(text)` — OpenAI `text-embedding-3-small` |
| `services/rag.service.ts` | `ingest(text, namespace)` + `query(question, namespace, topK)` |
| `services/llm.service.ts` | `streamChat()` — OpenAI streaming + tool call accumulation (depth ≤ 5) |
| `repositories/chunk.repository.ts` | `saveChunk()`, `findSimilarChunks()` — dual-path (Atlas / in-memory) |
| `repositories/session.repository.ts` | `getHistory()`, `appendMessage()` — upsert pattern |
| `routes/chat.route.ts` | `POST /chat/:tenant` — full RAG + LLM + SSE stream; proposal confirmation/invalidation endpoints |
| `routes/tenant.route.ts` | `GET /tenant/:slug` — public UI config only |
| `scripts/ingest.ts` | CLI: ingest a single text file into a tenant namespace |
| `scripts/ingest-docs.ts` | CLI: ingest all `.md`/`.txt` from `configs/<slug>/docs/` |
| `scripts/validate-embedding.ts` | Validates real OpenAI API connectivity |

### Phase 2 — Healthcare Tools

| File | Purpose |
|---|---|
| `tools/agenda.tool.ts` | Agenda ToolContract: slots, booking proposals and confirmation, cancellation, no-show, waitlist and OTP |
| `tools/registry.ts` | `getTools(names[])` — lookup table name → ToolContract |
| `models/appointment.model.ts` | Mongoose schema for scheduled appointments |
| `repositories/appointment.repository.ts` | CRUD: create, query by slot/date/patient, cancel; `listAppointments(tenant, filters)`, `updateAppointmentStatus(id, tenant, status)` |
| `models/appointment-proposal.model.ts` | Short-lived patient booking proposal, scoped to tenant/session/actor/channel |
| `repositories/appointment-proposal.repository.ts` + `services/appointment-proposal.service.ts` | Proposal TTL, invalidation, atomic confirmation claim and recovery |
| `models/waitlist.model.ts` | Mongoose schema for the FIFO wait queue |
| `repositories/waitlist.repository.ts` | `addToWaitlist()`, `getNextInQueue()`, `markNotified()` |
| `routes/waitlist.route.ts` | `POST /waitlist/:tenant` + `GET /waitlist/:tenant` |
| `services/noshow.service.ts` | `scorePatient()` — rule-based 0–100 score, 4 factors |
| `services/notification.service.ts` | `sendReminder()`, `sendWaitlistNotification()`, `sendAlert()` via Twilio |

Key behaviours:
- Slots generated dynamically per date (weekdays 08:00–17:30 + Saturdays 09:00–13:30, 30-min, 14-day window)
- Cancellation automatically notifies the next waitlist entry via SMS (Twilio)
- NoShow score factors: prior no-show rate, prior cancellation rate, recent cancellations (30 days), time-of-day
- `NOTIFICATIONS_ENABLED=true` required to send real messages — log-only in dev

### Phase 4 — Agent Router

| File | Purpose |
|---|---|
| `core/agent-router.ts` | Orchestrator: compress → classify → escalate → route |
| `agents/triage.agent.ts` | `classifyIntent()` — LLM JSON call, returns `{ intent, confidence, reasoning }` |
| `agents/scheduling.agent.ts` | `handleScheduling()` — tools enabled, scheduling persona overlay |
| `agents/faq.agent.ts` | `handleFAQ()` — RAG-only, honest fallback overlay |
| `agents/complaint.agent.ts` | `handleComplaint()` — empathetic persona overlay |
| `services/memory.service.ts` | `compressHistory()` — token estimation, LLM summarisation, last 3 exchanges preserved |
| `services/escalation.service.ts` | `escalate()` — SMS alert to clinic staff, fire-and-forget |

All intent strings, prompts, and persona overlays are fully configurable per tenant via `config.agent`.

### Phase 7 — Admin Panel + CMP Tenant

| File | Purpose |
|---|---|
| `routes/admin.route.ts` | `GET /admin/:tenant/appointments`, `GET /admin/:tenant/waitlist`, `GET /admin/:tenant/analytics`, `GET /admin/:tenant/patients`, `PATCH /admin/:tenant/appointments/:id/status`, `DELETE /admin/:tenant/gdpr/:telefone` |
| `client/src/api/admin.ts` | `fetchAppointments()`, `patchAppointmentStatus()`, `fetchWaitlist()`, `fetchPatients()`, `deletePatientGdpr()` |
| `client/src/pages/AdminPage.tsx` | React admin dashboard: date/status filters, appointments table, waitlist, feedback, knowledge (prices + docs + sources), patients/GDPR |
| `configs/cmp/config.json` | CMP tenant (Grupo Saúde Plus): persona "Ana", topK 29, minScore 0.25, `tools: ["agenda"]`, `toolIntents: ["scheduling"]`, OTP + cross-session + booking overlay |
| `configs/cmp/docs/` | Documentos RAG: unidades, especialidades, horários, preços, marcações (29 chunks, re-ingeridos 2026-07-10) |
| `configs/cmp/eval-queries.json` | Queries de avaliação RAG do tenant |

Admin page is accessible at `http://localhost:5173/<tenant>/admin`. Authentication follows the same per-tenant `secretHash` opt-in as all other protected routes. In local dev/test, tenants without `secretHash` remain accessible for compatibility; in production they are blocked until explicitly configured.

**`specialistOverlays.scheduling`** in the CMP config injects a multi-step protocol into the scheduling agent's system prompt: OTP identity verification (`enviar_otp` / `verificar_otp`), cross-session profile lookup, slot search (`buscar_disponibilidade`), and a booking proposal (`reservar_consulta` with `unidade` + `telefone`). The server persists the appointment only after explicit patient confirmation and revalidates the slot; subsequent notifications depend on the configured flow. The overlay is fully configurable per tenant via `config.agent.specialistOverlays`.

### P3 — MongoDB Atlas `$vectorSearch`

`chunk.repository.ts` has a dual-path implementation:
- When `MONGODB_VECTOR_INDEX` is set: uses Atlas `$vectorSearch` aggregation with HNSW, `numCandidates = max(topK*15, 100)`, `namespace` pre-filter.
- When empty: falls back to in-memory dot-product (dev/test). Same `SimilarChunk[]` interface — rest of codebase unaffected.

### P4 — JWT Authentication

| File | Purpose |
|---|---|
| `services/auth.service.ts` | `login()`, `refresh()` (with rotation), `logout()`, `generateTokens()` |
| `middleware/authenticate.ts` | Per-tenant opt-in JWT validation — local/dev compatibility without `secretHash`, production block by default |
| `routes/auth.route.ts` | `POST /auth/login|refresh|logout` |
| `models/refresh-token.model.ts` | SHA-256 hash + TTL index + revokedAt flag |
| `scripts/create-secret.ts` | Generates `csp_live_<64 hex>`, bcrypt-hashes, writes to config.json |

Tenant secret format: `csp_live_<64 hex chars>` (production) or `csp_test_<64 hex chars>` (non-production).

### P5 — Rate Limiting

Three limiters in `app.ts`:
- `authLimiter`: 20 req / 15 min per IP on `/auth/*`
- `chatLimiter`: 60 req / min per IP on `/chat/*`
- `generalLimiter`: 120 req / min per IP on all other routes

---

## What Is Missing — Next Steps

### GDPR Sprint (obrigatório antes de uso real com pacientes)
Ver [FEATURES.md](FEATURES.md) secção F15 para o checklist completo. Itens pendentes:
- **P1 — Consentimento explícito no chat** (~0.5 dia): banner/checkbox antes da 1ª mensagem, `consentGiven` + timestamp na sessão
- **P2 — Remover especialidade do PatientProfile** (~0.5 dia): dado de saúde Art. 9 GDPR — remover `especialidadesFrequentes` do modelo
- **P4 — Política de Privacidade** (documento): conteúdo legal em `/cmp/privacy` com responsável, finalidade, retenção, direitos

### Atlas Vector Search (avaliar quando necessário)
Actualmente usa fallback in-memory (dot-product). Activar quando: base > 1000 chunks por tenant OU latência P95 > 500ms. Ver `chunk.repository.ts` para a implementação dual-path já existente.

### Medium-term infrastructure

| Item | Notes |
|---|---|
| CI/CD | `.github/workflows/` presente, não enviado ao remote |
| Widget embeddable | Chat como widget JS para sites de tenants (ver WIDGET-INTEGRATION.html) |
| Human handoff | Escalação para agente humano via CometChat |
| Secrets manager | Mover de `.env` para Doppler / Vault |

---

## Sprint History

### Sprint 23 — Multilingual + OTP + Security (2026-07-13)
i18n completo client-side (react-i18next, 80 chaves, `useTenantLocale`). Language Lock RAG server-side (`franc-min`, `detectSessionLanguage` com votação ponderada, language lock pós-contexto). OTP `toE164()` fix (respeita `+`, `phoneCountryCode` por tenant). SLUG_RE path traversal security fix. SMS templates PT europeu sem emojis. Infraestrutura de agentes AI (15 agents, 14 instructions, `copilot-instructions.md`). `topK` CMP: 29→5. **~467 testes · 32 ficheiros.**

### Sprint 1 — Foundation
Repository structure, TypeScript strict, ESLint, Prettier, Husky. `env.ts`, `logger.ts`, `db.ts`, `errors.ts`, `result.ts`, `error-handler.ts`. Express app factory, server bootstrap. `shared/types.ts`. `configs/demo/config.json`. Dockerfiles, `docker-compose.yml`, `.env.example`.

### Sprint 2 — Core Engine
`tenant.service.ts`, `embedding.service.ts`. Validated real OpenAI API: `text-embedding-3-small` → 1536 dims, magnitude 0.9998. `chunk.repository.ts` (in-memory dot-product). `rag.service.ts`. `session.repository.ts`. `llm.service.ts` (streaming, tool contract support). 42 tests.

### Sprint 3 — API Layer
`core/async-route.ts`. `routes/chat.route.ts` (full orchestration). `routes/tenant.route.ts`. 15 integration tests in `chat.route.test.ts`.

### Sprint 4 — Ingest + Validation UI
`core/chunker.ts`. `scripts/ingest.ts`. 11 unit tests in `chunker.test.ts`. `client/src/api/tenant.ts` + `api/chat.ts`. `pages/ChatPage.tsx` (validation UI).

### Sprint 5 — Healthcare Tools (Phase 2)
`configs/clinica-demo/config.json`. `tools/agenda.tool.ts` (5 functions, dynamic slots, MongoDB persistence). `tools/registry.ts`. Appointment + waitlist models, repositories, routes. `noshow.service.ts`. `notification.service.ts` (Twilio SMS, sandbox validated). `llm.service.ts` rewritten for tool call streaming + recursive second LLM call.

### Sprint 6 — Agent Router (Phase 4)
`agents/triage.agent.ts`, `scheduling.agent.ts`, `faq.agent.ts`, `complaint.agent.ts`. `services/memory.service.ts`. `services/escalation.service.ts`. `core/agent-router.ts`. `chat.route.ts` updated to use `routeMessage()`. `clinica-demo/config.json` agent block added. `demo` tenant unaffected.

### Sprint 7 — Engine Generification + Full Test Suite
All Phase 4 hardcoded healthcare strings extracted to tenant config. `TenantAgentIntent`, `TenantNotificationTemplates`, `TenantAgentConfig` expanded. Triage, agent-router, escalation, and memory all driven by tenant config. **168 tests** written across 17 files covering Phase 2 + Phase 4. Test isolation fixed (scoped `deleteMany`).

### Sprint 8 — RAG Documents for clinica-demo
6 Portuguese clinic documents created in `configs/clinica-demo/docs/`:
- `informacoes-gerais.md` — address, hours, contacts, accessibility
- `especialidades-servicos.md` — 8 specialties with prices, check-up packages
- `equipa-medica.md` — 10 fictional doctors with bios
- `precos-seguros.md` — full price tables, insurers, ADSE/IASFA, IRS deductions
- `marcacoes-politicas.md` — booking channels, cancellation policy, GDPR
- `perguntas-frequentes.md` — ~30 FAQs

`scripts/ingest-docs.ts` created. `npm run ingest:docs` script added to `package.json`.

### Sprint 9 — MongoDB Atlas `$vectorSearch`
`chunk.repository.ts` refactored to dual-path: Atlas `$vectorSearch` (when `MONGODB_VECTOR_INDEX` set) vs in-memory dot-product (fallback). `env.ts` extended with `MONGODB_VECTOR_INDEX`. Tests continue to use in-memory path.

### Sprint 10 — JWT Authentication (P4)
`models/refresh-token.model.ts` with TTL index. `services/auth.service.ts` with login, refresh (rotation), logout, revokeAll. `middleware/authenticate.ts` (per-tenant opt-in). `routes/auth.route.ts`. `scripts/create-secret.ts`. `env.ts` extended with JWT vars. `tenant.service.ts` extended with cache + `evictTenantCache`. `shared/types.ts` extended with `secretHash?`. `app.ts` updated to mount `/auth` and add `authenticate` to `/chat` and `/waitlist`.

### Sprint 11 — Rate Limiting (P5)
`express-rate-limit` wired in `app.ts` with three limiters: authLimiter (20/15 min), chatLimiter (60/min), generalLimiter (120/min). Rate limit headers in all responses.

### Sprint 12 — RAG Score Filtering + Evaluation Script (P6)
`TenantRAG` extended with `minScore?: number` in `shared/types.ts`. `rag.service.ts → query()` gains a `minScore` parameter (default `0`): chunks whose similarity score falls below the threshold are discarded before context assembly, preventing low-relevance content from polluting the LLM prompt. `chat.route.ts` reads `config.rag.minScore` and passes it through. Both tenant configs updated with recommended defaults (`clinica-demo: 0.25`, `demo: 0.20`). Three new tests added to `rag.service.test.ts` (now 10 tests). `scripts/eval-rag.ts` created — a TypeScript evaluation harness that connects to real MongoDB, runs 20 labelled queries, and reports full/partial/miss/filtered rates, average scores, and per-query details. `configs/clinica-demo/eval-queries.json` ships the evaluation dataset (20 queries, 6 source documents). `npm run eval:rag -- <slug>` added to `server/package.json`.

### Sprint 13 — CMP Tenant + Admin Panel (P7)
Real-world tenant created for **Grupo Saúde Plus** (antigo Centro Médico da Praça). 7 documents ingested. 29 chunks, 96% combined RAG hit rate at topK 6, minScore 0.25. `agenda.tool` fully activated (`tools: ["agenda"]`, `toolIntents: ["scheduling"]`). `specialistOverlays.scheduling` added with SMS confirmation protocol. `appointment.repository.ts` extended with `listAppointments` and `updateAppointmentStatus`. `routes/admin.route.ts` created (3 endpoints: list appointments, update status, list waitlist). `client/src/api/admin.ts` + `client/src/pages/AdminPage.tsx` — full React dashboard with date/status filters, status badges, inline action buttons (attended/no_show/cancel), waitlist tab. `/:tenant/admin` route registered in `App.tsx`.

### Sprint 14 — No-Show Risk + RBAC
`services/noshow.service.ts` integrado antes de `createAppointment`: `noShowScore`, `noShowRisk`, `noShowFactors` persistidos. Badge Risco Alto/Médio com tooltip no Admin. RBAC completo: `TenantRole`, `roleSecretHashes` no config, `authenticate` guarda role em `res.locals`, `require-role.ts` com hierarquia de níveis, login aceita `role` opcional. Extras: `consultar_minhas_consultas`, `cancelar_consulta` por paciente+data+hora, filtro De/Até no Admin, rota corrigida. **201 testes.**

### Sprint 15 — Feedback Loop (F7) + Tabela de Preços (F8)
`FeedbackModel`, `feedback.repository.ts`, `feedback.route.ts`. Botões 👍/👎 no chat após cada resposta. Aba Feedback no Admin com filtro "só gaps" e botão "Marcar gap". `PriceTableModel`, `price-table.repository.ts`. `GET/PUT /knowledge/:tenant/prices`. Re-ingestão RAG automática ao guardar preços (`buildPriceMarkdown` com linguagem natural). Formulário tabular no Admin com chave estável por linha.

### Sprint 16 — Ingestão de Documentos via Admin (F9)
`status: 'draft'|'published'` nos chunks. `audit-log.model.ts` append-only. `content-scanner.ts` (7 padrões de injecção). Pipeline completo: upload → scan → draft → aprovação/rejeição → publicação atómica. `GET/POST /knowledge/:tenant/docs/*`. Sub-tabs "Tabela de Preços" | "Documentos" no Admin. **227 testes.**

### Sprint 17 — Production Deploy + Auth Client (2026-07-06)
`client/src/api/http.ts`: `apiFetch` com injecção automática de JWT. `client/src/api/auth.ts`: `loginTenant`, `storeToken`, `hasToken`. `ChatPage.tsx`: auto-login com `?key=` → JWT → remove key do URL. `AdminPage.tsx`: AdminGate + AdminLogin (knowledge_manager). `deploy/nginx.conf`, `deploy/ecosystem.config.cjs`, `docs/DEPLOYMENT.md`. VPS HostGator <VPS_IP>, PM2, Fail2ban, backup MongoDB cron. Produção: `https://demo.quantumtechwld.com/cmp`.

### Sprint 18 — Feedback Loop Ciclo Fechado — RAG Sources (2026-07-08)
`rag.service.ts`: `RagContext.chunks` inclui `source?` (do `metadata.source`). `chat.route.ts`: header `X-Rag-Sources` antes do stream SSE. `api/chat.ts`: lê `x-rag-sources`; `FeedbackPayload` inclui `ragChunks?`. `ChatPage.tsx`: armazena `ragSourcesMap[msgId]`. `PATCH /feedback/:tenant/:id/gap` cria draft chunk (best-effort) + `getFeedbackById`. Admin exibe fontes RAG por item (badges azuis ou "Sem contexto RAG"). **Documentação actualizada:** `FEATURES.md`, `ARCHITECTURE.md`, `GUIA-UTILIZACAO.html`.

### Sprint 19 — Gestão de Conhecimento — Fontes Activas + Draft Preview (2026-07-08)
Draft preview: `findDraftSources` inclui `$first: '$text'`; card de draft mostra title, uploadedBy, preview. Fontes Activas: `PublishedSourceSummary` + `findPublishedSources()`. `GET /knowledge/:tenant/docs/sources`. `DocUploadSchema` aceita `replaceSource?`. Sub-tab "Fontes Activas" no Admin com substituição inline. Sub-tab "Documentos" renomeada para "Rascunhos". **346 testes.**

### Sprint 20 — Sábados + OTP + Cross-Session Memory (2026-07-10)
Sábados geram slots 09:00–13:30 (antes retornavam vazio). `otp.service.ts`: Twilio Verify API + bypass dev (`OTP_ENABLED=false`). Novas tools: `enviar_otp` + `verificar_otp`. `patient-profile.model.ts` (TTL 2 anos, índice único telefone+tenant). `patient-profile.repository.ts`: `getPatientProfile`, `upsertPatientProfile`. `sessionId` propagado por toda a cadeia de agentes. Overlay: fluxo OTP + saudar utente recorrente. Dados CMP reescritos → Grupo Saúde Plus.

### Sprint 21 — Aba Pacientes + GDPR Admin (2026-07-10)
`GET /admin/:tenant/patients` (listagem com telefone mascarado). `DELETE /admin/:tenant/gdpr/:telefone` (apaga Appointments + PatientProfile + Waitlist + Feedback + Sessions + AuditLog). Aba "Pacientes" no Admin com botão 🗑 e confirmação. TTL automático: sessions 90 dias, patientprofiles 2 anos de inactividade. `delete-pii.mjs` sistemático.

### Sprint 22 — SMS + UX + Bugfixes (2026-07-10)
`TWILIO_WHATSAPP_FROM` → `TWILIO_SMS_FROM`. `sendWhatsApp` → `sendSms` (sem prefixo `whatsapp:`). OTP canal: `'whatsapp'` → `'sms'`. Auto-foco no input após cada resposta (`inputRef` + `autoFocus` + `focus()` no `finally`). RAG CMP re-ingerido: 62 chunks antigos apagados, 29 chunks limpos. Prompt engineering CMP corrigido. **370 testes · 31 ficheiros.**

---

## Local Development Workflow

```bash
# 1. Start MongoDB (or use Atlas)
docker compose up mongodb -d

# 2. Configure environment
cp .env.example server/.env
# Edit server/.env — fill in OPENAI_API_KEY and MONGODB_URI

# 3. Start servers
npm run dev:server    # terminal 1 — http://localhost:3001
npm run dev:client    # terminal 2 — http://localhost:5173

# 4. Run tests (no external services needed — mongodb-memory-server)
cd server && npm test

# 5. Test the agent router
# Open http://localhost:5173/clinica-demo
# "Quero marcar uma consulta para amanhã"  → scheduling agent
# "Qual o horário de funcionamento?"        → faq agent
# "Estou insatisfeito com o serviço"        → complaint agent + escalation alert

# 6. Ingest docs (requires real OPENAI_API_KEY)
cd server && npm run ingest:docs -- clinica-demo

# 7. Measure RAG retrieval quality (requires ingested docs)
cd server && npm run eval:rag -- clinica-demo
# Reports hit_rate, avg_top_score, avg_chunks — exits 1 if hit rate < 70%

# 8. Admin panel (no extra setup needed)
# Open http://localhost:5173/admin/cmp
# View appointments, update status, check waitlist

# 9. Before committing — Husky runs these automatically
npm run lint
npm run typecheck
```

---

## Product Differentiation

The moat is not in the agent router or the RAG pipeline — those are replicable. It is in:

- **Outcome data** — tracking `attended`/`no_show` and surfacing recovered revenue in euros
- **Cross-clinic aggregate data** — ML no-show prediction improves with scale
- **Clinical software integrations** — connecting to existing booking and PMS systems
- **Demonstrable ROI** — closing the feedback loop between AI interaction and outcome

**Priority 1 from a product perspective:** tracking the outcome loop and surfacing the value recovered. Everything else is secondary until that number exists.

See [docs/STRATEGY.md](STRATEGY.md) for the full differentiation analysis.
