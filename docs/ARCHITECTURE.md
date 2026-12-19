# Architecture — Demo Engine

Technical reference for the implemented system.
For the engine concept and tenant model, see [ENGINE.md](ENGINE.md) and [TENANTS.md](TENANTS.md).
For security architecture, see [SECURITY.md](SECURITY.md).

> Last updated: 2026-12-15

---

## System Purpose

Demo Engine is a **multi-tenant AI assistant platform**. One running instance serves any number of tenants. `configs/<slug>/config.json` declares the tenant persona, LLM parameters, RAG namespace, UI theme, optional tools, and optional agent router configuration. The shared engine must remain tenant-agnostic: no production behavior may be selected by hardcoded tenant slug. Operational catalogs remain a separate, tenant-scoped source of truth; generic catalog provisioning and automatic validation of `slug`/config/namespace coherence are not yet implemented. See [ENGINE.md](ENGINE.md) for the non-negotiable contract and current gaps.

**Current tenants:** `cmp` (Grupo Saúde Plus — produção), `demo` (genérico), `win-trader` (B3 trading), `clinica-demo`.

---

## Layer Diagram

```
┌────────────────────────────────────────────────────────────────┐
│                   CLIENT  (React 18 + Vite)                    │
│                                                                 │
│  App.tsx  /:tenant         → ChatPage (auto-login ?key=)       │
│  App.tsx  /:tenant/admin   → AdminPage (AdminGate + login)     │
│  api/auth.ts   loginTenant(), storeToken(), hasToken()         │
│  api/http.ts   apiFetch(tenant, url, scope) — JWT auto inject  │
│  api/chat.ts   streamMessage() → AsyncGenerator<ChatChunk>     │
│  api/admin.ts  fetchAppointments(), patchStatus(), knowledge() │
│  i18n.ts + locales/pt.json + en.json  (~80 keys, PT/EN)        │
│  hooks/useTenantLocale(tenant) → reads config.ui.locale         │
└────────────────────────┬───────────────────────────────────────┘
                         │ HTTP REST + SSE  (/api/* → :3001)
┌────────────────────────▼───────────────────────────────────────┐
│                  ROUTE LAYER  (Express routes)                  │
│                                                                 │
│  POST /auth/login|refresh|logout → auth.route.ts               │
│  GET  /tenant/:slug              → tenant.route.ts             │
│  POST /chat/:tenant              → authenticate → chat.route   │
│  POST /chat/:tenant/booking-proposals/:id/confirm              │
│  POST /chat/:tenant/booking-proposals/:id/invalidate           │
│  POST /waitlist/:tenant          → authenticate → waitlist.    │
│  GET  /waitlist/:tenant          → authenticate → waitlist.    │
│  GET  /admin/:tenant/appointments   → authenticate → admin.    │
│  PATCH /admin/:tenant/appointments/:id/status → admin.route    │
│  GET  /admin/:tenant/waitlist       → authenticate → admin.    │
│  GET  /health                                                   │
│                                                                 │
│  Rate limiters applied before route handlers (express-rate-limit)
│  authenticate middleware: per-tenant opt-in JWT validation     │
│  asyncRoute() wraps all async handlers for error piping        │
│  Zod validates all request payloads before service calls       │
└───────────┬────────────────────────────────────────────────────┘
            │
┌───────────▼────────────────────────────────────────────────────┐
│                 CORE / AGENT LAYER                               │
│                                                                 │
│  core/agent-router.ts                                          │
│    routeMessage(messages, context, config, tools)              │
│    1. compressHistory()  — memory.service.ts                   │
│    2. classifyIntent()   — agents/triage.agent.ts              │
│    3. escalate()         — escalation.service.ts  (async)      │
│    4. handleScheduling() | handleFAQ() | handleComplaint()     │
│       sessionId propagado por toda a cadeia → tools            │
│                                                                 │
│  agents/triage.agent.ts   → OpenAI JSON call → Intent score   │
│  agents/scheduling.agent.ts → streamChat() with tools overlay  │
│  agents/faq.agent.ts        → streamChat() with FAQ overlay    │
│  agents/complaint.agent.ts  → streamChat() with empathy overlay│
└───────────┬────────────────────────────────────────────────────┘
            │
┌───────────▼───────────┐  ┌────────────────────────────────────┐
│    SERVICE LAYER       │  │       REPOSITORY LAYER              │
│                        │  │                                    │
│  auth.service.ts       │  │  chunk.repository.ts               │
│  tenant.service.ts     │  │  session.repository.ts             │
│  embedding.service.ts  │  │  appointment.repository.ts         │
│  rag.service.ts        │  │  waitlist.repository.ts            │
│  llm.service.ts        │  │  patient-profile.repository.ts     │
│  noshow.service.ts     │  │  feedback.repository.ts            │
│  notification.service  │  │                                    │
│  memory.service.ts     │  │  No Express or route imports.      │
│  otp.service.ts (NEW)  │  │  Services call repositories.       │
│  escalation.service.ts │  │  Repositories call models.         │
│  language.service.ts   │  │                                    │
└───────────────────────┘  └────────────┬───────────────────────┘
                           ┌────────────▼──────────────────────┐
┌───────────────────────┐  │       MONGODB  (Mongoose)          │
│    CORE (pure TS)      │  │                                    │
│                        │  │  chunks         (RAG knowledge)    │
│  errors.ts             │  │  sessions       (TTL 90 dias)      │
│  result.ts             │  │  appointments   (marcações)        │
│  chunker.ts            │  │  waitlist       (fila de espera)   │
│  async-route.ts        │  │  patientprofiles (TTL 2 anos)      │
│  content-scanner.ts    │  │  feedbacks      (👍/👎)            │
│                        │  │  auditlogs      (GDPR + docs)      │
│  Zero framework deps   │  │  refresh_tokens (JWT rotation)     │
└───────────────────────┘  └────────────────────────────────────┘
```

**Dependency rule:** outer layers import from inner layers only. `core/` imports nothing from the project. `services/` import from `core/` and `repositories/`. Routes import from `services/` and `core/` only.

---

## Request Flow — Chat Endpoint

```
POST /chat/:tenant
Headers: Authorization: Bearer <accessToken>   (required if tenant has secretHash)
Body: { messages: Message[], sessionId?: string }

  0. Rate limiter (chatLimiter: 60 req/min per IP)
  1. authenticate middleware
       → getTenant(slug) from cache or disk
  → if no secretHash on tenant: dev/test → next(); production → 503 NOT_CONFIGURED
    → controlled public chat uses publicChat + anonymous JWT from POST /api/auth/public-token/:tenant with scope public_chat
       → verify Bearer token → 401/403 on failure
  2. asyncRoute wrapper catches any thrown error → next(err)
  3. Extract tenantSlug from req.params — return 400 if missing
  4. Zod validates request body — return 400 on schema failure
  5. getTenant(tenantSlug) — from in-process cache or disk
       → validates against TenantConfigSchema (Zod)
       → 404 if not found, 500 if invalid
  6. getHistory(sessionId, tenantSlug) — empty array if new session
  7. ragQuery(lastUserMessage, namespace, topK) [best-effort]
       → createEmbedding(text) → OpenAI embeddings API
       → findSimilarChunks(vector, namespace, topK)
           → if MONGODB_VECTOR_INDEX set: Atlas $vectorSearch (HNSW)
           → else: in-memory dot-product (dev/test fallback)
       → formats as "[1] chunk text\n\n[2] chunk text"
       → if RAG fails, continues with empty context (not fatal)
  8. Routing decision:
       if config.agent.enabled → routeMessage() [agent router]
       else                    → streamChat()   [direct]

  ─ routeMessage() path (agent.enabled = true) ─────────────────
  8a. compressHistory([...history, ...messages], maxTokens)
        → token estimation (~chars/4)
        → if over budget: summarise oldest via LLM call
        → always keeps last 3 exchanges verbatim
  8b. classifyIntent(compressed)
        → LLM call, response_format: json_object
        → returns { intent, confidence, reasoning }
        → intent is one of the strings in config.agent.intents[].name
  8c. if confidence < threshold OR intent == escalationIntent:
        escalate() [fire-and-forget]
          → SMS alert to config.agent.escalationPhone
  8d. route to specialist:
        toolIntents[]  → handleScheduling() → streamChat() + tools + overlay
        faq            → handleFAQ()        → streamChat() + faq overlay
        complaint      → handleComplaint()  → streamChat() + empathy overlay
        escalation     → handleComplaint()  → (human follow-up via SMS)

  ─ Tool Call Chain (scheduling agent) ────────────────────────
  T1. LLM decide chamar ferramenta (ex: enviar_otp)
  T2. chunkGenerator recebe tool_calls, executa contract.handler()
       → ToolCall inclui sessionId (propagado desde chat.route)
  T3. enviar_otp(telefone) → otp.service.sendOtp() → Twilio Verify SMS
  T4. verificar_otp(telefone, codigo, sessionId)
       → otp.service.verifyOtp() → Twilio Verify check
       → se aprovado: markOtpVerified(sessionId, telefone) [in-memory]
  T5. consultar_minhas_consultas(paciente, telefone)
       → isOtpVerified(sessionId, telefone) → gate OTP
       → getAppointmentsByPatient() → histórico
       → getPatientProfile(telefone, tenantSlug) → preferências cross-session
       → retorna histórico + perfil ao LLM
  T6. reservar_consulta(paciente, data, hora, telefone, unidade)
       → createAppointment() → consultaId
       → sendSms() [fire-and-forget] → confirmação ao utente
       → upsertPatientProfile() [fire-and-forget] → actualiza preferências
  ───────────────────────────────────────────────────────────────
  ───────────────────────────────────────────────────────────────

  9. Set SSE headers:
       Content-Type: text/event-stream
       Cache-Control: no-cache
       Connection: keep-alive
       X-Session-Id: <uuid or provided sessionId>
 10. Consume AsyncGenerator — for each chunk:
       res.write(`data: ${JSON.stringify(chunk)}\n\n`)
 11. finally block (always runs):
       appendMessage() for each user message
       appendMessage() for assistant content if non-empty
       res.end()
 12. Error middleware converts AppError → JSON { error: { code, message, traceId } }
```

---

## Request Flow — Authentication Endpoints

```
POST /auth/login
Rate: authLimiter (20 req / 15 min per IP)
Body: { tenantSlug: string, secret: string }

  1. Zod validates body
  2. getTenant(tenantSlug) — must exist and have secretHash
  3. bcrypt.compare(secret, config.secretHash) — 12 rounds
  4. generateTokens(tenantSlug)
       → accessToken:  JWT signed with JWT_ACCESS_SECRET, expires in JWT_ACCESS_EXPIRES_IN
       → refreshToken: JWT signed with JWT_REFRESH_SECRET, expires in JWT_REFRESH_EXPIRES_IN
  5. Store SHA-256 hash of refreshToken in refresh_tokens collection
  6. Return { accessToken, refreshToken }

POST /auth/refresh
Rate: authLimiter (20 req / 15 min per IP)
Body: { refreshToken: string }

  1. jwt.verify(refreshToken, JWT_REFRESH_SECRET)
  2. findOne({ tokenHash: sha256(refreshToken) })
  3. Check tokenHash exists and revokedAt is absent
  4. Revoke old token (set revokedAt)
  5. Generate new token pair
  6. Store new refreshToken hash
  7. Return { accessToken, refreshToken }

POST /auth/logout
Body: { refreshToken: string }

  1. Set revokedAt on the stored hash
  2. Return 204 No Content
```

The `accessToken` is **stateless** (15 min TTL, verified by signature). The `refreshToken` is stored as a SHA-256 hash with TTL index for automatic cleanup. A MongoDB TTL index on `expiresAt` deletes expired documents automatically.

**Token rotation:** each `POST /auth/refresh` revokes the presented token and issues a fresh pair, preventing token reuse attacks.

**Client usage (2026-07-25):** the Admin panel (`client/src/api/auth.ts` / `http.ts`) calls
`POST /auth/refresh` automatically whenever an admin-scope request receives a 401, so the
15-minute access token no longer forces a full re-login while the 7-day refresh token remains
valid. `POST /auth/logout` is called on explicit sign-out. See
[FEATURES.md](FEATURES.md#f27--persistência-de-sessão-admin-via-refresh-token-silencioso-2026-07-25).

---

## Request Flow — Tenant Config Endpoint

```
GET /tenant/:slug

  1. getTenant(slug) — same path as above
  2. Returns only the public subset:
     { name: config.persona.name, ui: config.ui }

  System prompt, LLM parameters, agent config, and secretHash
  are never exposed to the client.
```

---

## Agent Router — Intent Classification

The triage agent classifies each conversation into one of the tenant's configured intents using a dedicated LLM call (non-streaming, `temperature: 0`, `response_format: json_object`):

**Default intents for `clinica-demo`:**

| Intent | Triggers | Specialist |
|---|---|---|
| `scheduling` | Booking, cancellation, availability, waitlist | `scheduling.agent.ts` — tools enabled |
| `faq` | Clinic info, hours, services, procedures, prices | `faq.agent.ts` — RAG context only |
| `complaint` | Dissatisfaction, problem reports, negative feedback | `complaint.agent.ts` — empathetic persona |
| `escalation` | Explicit human request, medical emergency, out-of-scope | `complaint.agent.ts` + SMS alert |

**Intents are fully configurable per tenant** via `config.agent.intents[]`. The triage prompt and specialist persona overlays can also be customised per tenant (`triagePrompt`, `specialistOverlays`). See the Tenant Configuration Schema section below.

**Triage model override (`config.agent.triageModel`, 2026-07-22):** the triage call only needs strict JSON classification, not the full capability of the tenant's main response model. When set, this field decouples the triage LLM call from `config.llm.model` (used for the specialist response), letting a tenant on a heavier model (e.g. `gpt-4o` for `cmp`) run triage on a cheaper/faster model (e.g. `gpt-4o-mini`) — reducing OpenAI TPM (tokens-per-minute) consumption without affecting specialist response quality. Falls back to `config.llm.model` when unset (fully retrocompatible). Implemented in `agents/triage.agent.ts`.

**Escalation:** fires when `confidence < threshold` (default 0.4) **or** intent equals `config.agent.escalationIntent`. Sends an SMS alert to `config.agent.escalationPhone`. The patient still receives an AI response — escalation is a parallel notification.

**Memory compression:** before classification, `compressHistory()` checks the token budget (default 3 000 tokens). If exceeded, the oldest messages are summarised with a short LLM call and replaced with a `[Resumo da conversa anterior]` system message. The last 3 exchanges are always kept verbatim.

**Fallback:** if the triage LLM call throws, `agent-router.ts` catches and falls back to direct `streamChat()`.

---

## Rate Limiting

Implemented in `app.ts` using `express-rate-limit`. All rate limit information is exposed via standard headers (`RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`).

| Limiter | Routes | Window | Limit | Rationale |
|---|---|---|---|---|
| `authLimiter` | `/auth/*` | 15 min | 20 req/IP | Brute-force protection on login/refresh |
| `chatLimiter` | `/chat/*` | 1 min | 60 req/IP | Each SSE stream is one long-lived request |
| `generalLimiter` | `/tenant/*`, `/waitlist/*`, `/admin/*` | 1 min | 120 req/IP | Standard REST operations |

The `/health` endpoint is exempt from rate limiting.

---

## Authentication — Middleware

`middleware/authenticate.ts` runs before every `/chat/:tenant` and `/waitlist/:tenant` request:

1. Load tenant config (from in-process cache — no disk I/O on subsequent requests)
2. If tenant has no `secretHash` → `next()` only in dev/test; production returns `503 NOT_CONFIGURED`
3. Require `Authorization: Bearer <token>` header → 401 if missing
4. `jwt.verify(token, JWT_ACCESS_SECRET)` → 401 if invalid or expired
5. Assert `payload.sub === req.params.tenant` → 403 if token is for a different tenant

This design means:
- Tenants added without `secretHash` remain easy to use in local development and tests
- Production does not expose tenants without `secretHash` by default
- Public production chat must be enabled explicitly with `publicChat=true` and `POST /api/auth/public-token/:tenant`

---

## Data Models

### `chunks` collection — RAG knowledge base

```typescript
{
  text:      string
  embedding: number[]               // 1536 dimensions (text-embedding-3-small)
  namespace: string                 // tenant slug — scopes queries
  metadata:  Record<string, unknown> // { source: filename, chunkIndex: n }
  createdAt: Date
}
```

Index: `{ namespace: 1 }`.

**Similarity search — dual path:**

- **Atlas `$vectorSearch`** (when `MONGODB_VECTOR_INDEX` is set): server-side HNSW index, `numCandidates = max(topK * 15, 100)`, pre-filter by `namespace`. Production-ready at any scale.
- **In-memory fallback** (when `MONGODB_VECTOR_INDEX` is empty): dot-product over all chunks in the namespace, sorted descending, sliced to `topK`. Suitable for development and tests only.

Both paths return the same `SimilarChunk[]` interface — the rest of the codebase is unaffected by which path is active.

**Score threshold filtering (`minScore`):**

After retrieval, `rag.service.ts` discards any chunk whose similarity score is below `config.rag.minScore`. This prevents low-relevance chunks from polluting the LLM context window. When all retrieved chunks fall below the threshold, the RAG context is empty and the LLM answers from its system prompt alone (graceful degradation). Default is `0` (no filtering). Recommended production values: `0.25` for `clinica-demo`, `0.20` for generic demos.

**Source attribution:**

`RagContext.chunks` now includes an optional `source` field (e.g. `"faq.md"`, `"tabela-precos"`) extracted from each chunk's `metadata.source`. The chat route collects unique sources from the retrieved chunks and emits them in the `X-Rag-Sources` response header (comma-separated). The React client reads this header and stores the sources per assistant message, sending them as `ragChunks` when the user submits feedback. This closes the observability gap: the admin can see exactly which knowledge documents informed each answer.

### `sessions` collection — conversation history

```typescript
{
  sessionId:  string
  tenantSlug: string
  messages:   Array<{ role: 'user' | 'assistant' | 'system'; content: string }>
  createdAt:  Date
  updatedAt:  Date
}
```

Unique index: `{ sessionId: 1, tenantSlug: 1 }`. Messages are appended with `$push` via `findOneAndUpdate + upsert: true`.

### `AppointmentProposal` model — pending patient booking proposals

A proposal is a short-lived, tenant/session/actor/channel-bound request to book a slot; it is
not an appointment. `reservar_consulta` stores the proposal only after consent is recorded
server-side and the selected offer and slot have been checked. The proposal expires after
**10 minutes** (MongoDB TTL index, with application-level expiry checks).

The scope includes `tenantSlug`, `sessionId`, `actorKey` and `channel` (`web` or `whatsapp`).
Creating another proposal or changing the requested details invalidates the previous pending
proposal. Confirmation requires an explicit user action: an unambiguous textual affirmation,
or the confirm action on the web chat proposal card. The server rechecks the current offer and
slot at confirmation time. Atomic claims/CAS prevent concurrent confirmations from creating
duplicate appointments and allow recovery when appointment persistence succeeded before proposal
finalization.

The web endpoints are `POST /chat/:tenant/booking-proposals/:proposalId/confirm` and
`POST /chat/:tenant/booking-proposals/:proposalId/invalidate`; WhatsApp uses the supported
text-confirmation flow. This protocol applies to patient chat, not manual appointment creation
in Admin. Server-side consent recording is a technical gate; this description does not establish
legal sufficiency of the consent wording or legal basis.

### `appointments` collection — scheduled consultations

```typescript
{
  tenantSlug:  string
  slotId:      string              // "slot-YYYY-MM-DD-HHMM"
  paciente:    string
  date:        string              // "YYYY-MM-DD"
  time:        string              // "HH:MM"
  telefone?:   string              // SMS for notifications
  status:      'active' | 'attended' | 'no_show' | 'cancelled'
  createdAt:   Date
  updatedAt:   Date
}
```

Indexes: `{ tenantSlug, slotId, status }`, `{ tenantSlug, date, status }`.

Slots are generated dynamically (weekdays, 08:00–17:30, 30-min intervals, 14-day window). Availability is derived by querying `status: 'active'` for a given date — no separate slot documents are stored.

**Repository functions:** `createAppointment`, `isSlotBooked`, `getBookedSlotIds`, `cancelAppointment`, `getPatientHistory`, `listAppointments(tenantSlug, { date?, status? })`, `updateAppointmentStatus(id, tenantSlug, status)`.

### `waitlist` collection — slot wait queue

```typescript
{
  tenantSlug: string
  paciente:   string
  telefone:   string               // destino do SMS de oferta
  dataPref?:  string               // preferred date "YYYY-MM-DD", absent = any date
  status:     'waiting' | 'notified' | 'booked' | 'cancelled'
  offeredSlotId?: string
  offeredDate?: string
  offeredTime?: string
  offerExpiresAt?: Date            // oferta, não reserva, expira em 15 min
  promotionAttempts?: { sourceId: string; reason: string }[]
  humanFollowUpRequired?: boolean
  createdAt:  Date
  updatedAt:  Date
}
```

Indexes include `{ tenantSlug, status, createdAt }` and a partial unique index on
`{ tenantSlug, offeredSlotId }` while an entry is `notified`. The latter prevents two active
offers for the same slot; it does **not** reserve the appointment itself.

#### Automatic waitlist promotion

The appointment cancellation update stores a durable `waitlistPromotion` intent in the same
atomic MongoDB update that marks the appointment cancelled and frees its slot. A fast path then
processes the intent; `scripts/expire-payments.ts` also calls the payment expiry service, whose
cron recovery pass resumes pending/expired waitlist promotions. Leases prevent concurrent
workers from issuing duplicate offers.

```mermaid
sequenceDiagram
    participant C as Cancellation flow
    participant A as Appointment repository
    participant W as Waitlist promotion service
    participant Q as Waitlist repository
    participant S as SMS provider
    participant P as Patient chat
    participant T as Payment expiry cron

    C->>A: cancel appointment + persist promotion intent atomically
    A-->>C: freed slot and promotion source
    C->>W: fast-path processing
    W->>A: claim source lease; revalidate slot and absence
    W->>Q: assign next eligible entry (15-minute offer)
    Note over Q,A: Offer is not a slot reservation
    W->>S: send SMS with one-time 8-digit code
    P->>W: ACEITAR [código] / RECUSAR [código]
    W->>Q: atomically claim valid, unexpired code
    alt accept
        W->>A: revalidate offer and slot; atomic unique slot guard on create
        A-->>W: appointment created or slot conflict
    else refuse / expiry / confirmed SMS failure
        W->>Q: record attempt for source; exclude this patient on rotation
        W->>Q: offer the vacancy to the next eligible entry
    end
    T->>W: resume durable or expired promotions after interruption
```

Acceptance requires the entire current chat turn to be `ACEITAR <código>`; refusal requires
`RECUSAR <código>`. The code is claimed once and must still be valid. Before creating the
appointment, the service checks the slot, professional absence and active catalog offer again.
The appointment collection's unique reservable-slot index is the final atomic concurrency guard,
so a race with another booking cannot create two appointments.

Decline, expiry and confirmed SMS-delivery failure record `(sourceId, reason)` in
`promotionAttempts`; FIFO selection excludes entries already attempted for that source. An
ambiguous SMS exception is not treated as a confirmed delivery failure: recovery finds the
existing active offer and does not send another SMS. If the vacancy becomes occupied or the
professional is absent, rotation stops rather than offering an unavailable slot.

Professional absence is a different case from a patient cancellation: the professional is
unavailable, so no usable vacancy exists for the existing queue. The affected patients are
cancelled and added to the waitlist when contact and offer data are available; existing waiters
are not promoted for those slots.

Payment status follows the tenant's booking rule: `pending_payment` is used only when both
`payment.enabled` and `payment.mandatory` are true. Eligible return appointments remain free.
Google Calendar changes are queued independently and best-effort; calendar synchronization
failure does not block cancellation or waitlist processing.

The `humanFollowUpRequired` field is returned by waitlist reads and displayed by the Admin's
human-follow-up indicator when an offer cannot be completed automatically.

See [FEATURES.md](FEATURES.md#f32--promoção-automática-da-lista-de-espera-2026-12-15) for the
patient-facing behavior and [TESTING.md](TESTING.md#automatic-waitlist-promotion) for focused
verification commands.

### `refresh_tokens` collection — JWT refresh token store

```typescript
{
  tokenHash:  string    // SHA-256 hex of the raw refresh token
  tenantSlug: string
  expiresAt:  Date      // TTL index — MongoDB auto-deletes expired documents
  revokedAt?: Date      // set on logout or rotation
}
```

Indexes: TTL on `expiresAt`, regular on `tenantSlug`.

**Why SHA-256 (not bcrypt):** refresh tokens are already high-entropy random strings generated by `jwt.sign`. SHA-256 is sufficient for lookup protection and executes in microseconds — bcrypt's slow hashing is only needed for human-chosen passwords.

---

## Tenant Configuration Schema

```typescript
// shared/types.ts — the canonical shape
interface TenantConfig {
  slug:    string
  persona: { name: string; systemPrompt: string }
  llm:     { model: string; temperature: number; maxTokens: number }
  rag:     { topK: number; namespace: string; minScore?: number } // minScore: 0–1, chunks below threshold discarded
  ui:      { logo: string; primaryColor: string; placeholder: string; displayName: string }
  tools?:          string[]               // e.g. ["agenda"] — names registered in tools/registry.ts
  agent?:          TenantAgentConfig
  notifications?:  TenantNotificationTemplates
  phoneCountryCode?: string               // E.164 country code for OTP (e.g. "351" for PT, "44" for UK)
  secretHash?:     string                 // bcrypt hash — presence activates JWT auth for this tenant
}

interface TenantAgentConfig {
  enabled:              boolean
  escalationPhone?:     string            // phone with country code (E.164)
  confidenceThreshold?: number            // default 0.4 — escalate below this
  memoryMaxTokens?:     number            // default 3000
  triagePrompt?:        string            // custom system prompt for the triage LLM call
  triageModel?:         string            // model used only for the triage/intent-classification call — falls back to llm.model when unset (2026-07-22)
  intents?:             TenantAgentIntent[]  // custom intent list (name + description)
  specialistOverlays?:  Record<string, string>  // intent → persona overlay suffix
  escalationIntent?:    string            // intent name that always triggers escalation
  fallbackIntent?:      string            // default intent when confidence is too low
  toolIntents?:         string[]          // intents that receive tool calls (e.g. ["scheduling"])
}

interface TenantNotificationTemplates {
  appointmentConfirmed?: string  // supports {name} {date} {time} {id}
  slotAvailable?:        string  // supports {name} {date} {time}
  escalationAlert?:      string  // supports {tenant} {reasoning} {confidence} {intent} {preview}
}
```

`tenant.service.ts` validates every config against a Zod schema at load time. Invalid configs are rejected with `TENANT_CONFIG_INVALID` — the server continues serving other tenants.

**Tenant cache:** `tenant.service.ts` maintains an in-process `Map<slug, TenantConfig>`. The first request for each tenant reads from disk; subsequent requests are served from memory. `evictTenantCache(slug)` is called by `create-secret.ts --rotate` to force a reload after config changes.

---

## Tool Contract System

Tools are registered in `server/src/tools/registry.ts` and enabled per tenant via `config.json: "tools"`. The `chat.route.ts` loads tool definitions and passes them to `streamChat()` or `routeMessage()`, which injects them into the OpenAI function calling API.

```typescript
interface ToolContract {
  name:      string
  functions: ToolFunction[]          // OpenAI function definitions
  handler:   (call: ToolCall) => Promise<unknown>
}
```

**Agenda tool** (`tools/agenda.tool.ts`) — 12 functions:

| Function | Description |
|---|---|
| `buscar_disponibilidade` | Available slots for a given date (weekdays + Saturday, 08:00–17:30 / 09:00–13:30) |
| `reservar_consulta` | Validates and stores a short-lived proposal; appointment persistence waits for explicit confirmation |
| `confirmar_proposta_consulta` | Revalidates the offer and slot, then confirms a patient proposal with idempotent confirmation handling |
| `invalidar_proposta_consulta` | Invalidates a pending proposal when the patient requests a change or cancellation |
| `cancelar_consulta` | Cancels a booking, notifies the next waitlist entry |
| `avaliar_risco_no_show` | Scores a patient 0–100 by no-show history + time factors |
| `entrar_na_fila` | Adds a patient to the FIFO waitlist with optional date preference (SMS notification) |
| `consultar_minhas_consultas` | Returns patient appointment history (OTP gate required) |
| `enviar_otp` | Sends OTP code via Twilio Verify SMS; returns `already_verified` if session already authenticated |
| `verificar_otp` | Validates OTP code and marks session as verified |
| `consultar_minha_fila` | Returns active waitlist entries for a verified phone number (OTP gate required) |
| `cancelar_fila` | Cancels a waitlist entry by `filaId` |
| `listar_opcoes_agenda` | Lists only the units where a given specialty has active professionals (not all units) |
| `calcular_data` | Converts a date expression to `YYYY-MM-DD` (supports: "dia 20", "20", "20/07", "20 de julho", "próxima segunda") |

**Tool call streaming:** OpenAI sends function arguments as fragmented SSE chunks. `llm.service.ts` accumulates fragments by `tool_call.index`, executes the handler after `finish_reason === 'tool_calls'`, injects the result, and makes a recursive second LLM call (max depth 5).

---

## Text Chunking — Ingest Pipeline

`splitIntoChunks(text, chunkSize = 1500, overlap = 150)` in `core/chunker.ts`:

1. Split text by two or more consecutive newlines (paragraph boundaries)
2. Group consecutive paragraphs into chunks of up to `chunkSize` characters
3. If a single paragraph exceeds `chunkSize`, split with `overlap` characters of context carried forward
4. Each chunk is trimmed; blank chunks are discarded

1500 chars ≈ 375 tokens — leaves ample room in an 8K context window for the system prompt, conversation history, and generation.

---

### Language Detection Service (`language.service.ts`)

Serviço offline de detecção de língua usando `franc-min` (sem chamada API, 0ms latência).

**Funções:**
- `detectLanguage(text)` — detecta língua de uma mensagem individual; retorna `'en'`, `'pt'` ou `'other'`
- `detectSessionLanguage(messages[])` — votação ponderada sobre as últimas 5 mensagens do utilizador (last=3x, second=2x, rest=1x); robusto a typos e terminologia médica mista
- `buildLanguageLock(lang)` — instrução de língua injectada **APÓS** o contexto RAG no `llm.service.ts`

**Fluxo:**
```
chat.route.ts
  → detectSessionLanguage(allMessages) → detectedLang
  → ragQuery(...) → context (PT chunks)
  → streamChat(... detectedLang)
      → systemContent = prompt + context_PT + buildLanguageLock(detectedLang)
```

**Porquê DEPOIS do contexto:** A instrução de língua posicionada após os chunks RAG tem precedência sobre o sinal linguístico do contexto. Posicionada antes, dilui-se em contextos de 3000+ tokens PT.

---

## Error Contract

All domain errors flow through one path:

```
core/ and services/ return Result<T, AppError> — never throw
  │
  ▼
Route handler checks result.ok
  If false → res.status(err.statusHttp).json({ error: {...} })
  │
  ▼
middleware/error-handler.ts
  AppError    → { code, message, traceId }  HTTP status from err.statusHttp
  SyntaxError (bad JSON body) → 400 BAD_REQUEST
  Unknown     → 500 INTERNAL_SERVER_ERROR
```

Every error response:
```json
{
  "error": {
    "code": "TENANT_NOT_FOUND",
    "message": "Tenant 'xyz' not found",
    "traceId": "req-abc-123"
  }
}
```

`traceId` is the request ID injected by `pino-http` — maps directly to a log entry.

### Error Codes

| Code | HTTP | Meaning |
|---|---|---|
| `TENANT_NOT_FOUND` | 404 | `configs/<slug>/config.json` does not exist |
| `TENANT_CONFIG_INVALID` | 500 | config.json is malformed JSON or fails Zod schema |
| `RAG_FAILED` | 500 | OpenAI embeddings API failed |
| `LLM_FAILED` | 500 | OpenAI chat completions API failed |
| `BAD_REQUEST` | 400 | Zod validation failed on request body |
| `UNAUTHORIZED` | 401 | Missing or invalid access token |
| `FORBIDDEN` | 403 | Token is valid but not scoped to this tenant |
| `NOT_FOUND` | 404 | Route does not exist |
| `INTERNAL_SERVER_ERROR` | 500 | Unhandled exception |

---

## SSE Stream Format

```
HTTP/1.1 200 OK
Content-Type: text/event-stream
Cache-Control: no-cache
Connection: keep-alive
X-Session-Id: 7fc70b1d-3b61-471e-9890-56b5ad4ce5ae
RateLimit-Limit: 60
RateLimit-Remaining: 59

data: {"delta":"Olá","done":false}

data: {"delta":"! Como posso","done":false}

data: {"delta":" ajudar?","done":false}

data: {"delta":"","done":true}

```

- Each event is `data: <json>\n\n`
- `done: false` — content delta, append to display buffer
- `done: true` — stream ended, delta is empty string
- `X-Session-Id` carries the session identifier for subsequent requests

---

## Security

| Threat | Mitigation |
|---|---|
| Brute-force login | `authLimiter`: 20 req / 15 min per IP on `/auth/*` |
| Token replay | Refresh token rotation — each use revokes the old token |
| Token theft | Access token is short-lived (15 min); refresh token stored as SHA-256 hash only |
| Wrong tenant access | `authenticate` middleware: `payload.sub` must match `:tenant` param (403) |
| Expired tokens | JWT `exp` checked by `jsonwebtoken`; DB TTL index auto-deletes expired refresh tokens |
| Malicious tenant slug | `SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/` — path traversal fix; config path composed with `path.join` (no shell injection) |
| Path traversal | `path.join(configsDir, slug, 'config.json')` — slug is never interpolated in shell commands |
| Prompt injection | User messages are `role: "user"` — OpenAI API separates roles at the protocol level |
| Secret leakage | `envalid` validates all secrets at startup; `.env` is gitignored; system prompt, LLM params, and `secretHash` are stripped from the public tenant endpoint |
| XSS / clickjacking | `helmet` sets CSP, X-Frame-Options, HSTS, X-Content-Type-Options |
| Oversized payloads | `express.json({ limit: '1mb' })` |
| CORS | Allowed origins restricted to `CORS_ORIGIN` env var |

---

## Implementation Status

### Phase 1 — Foundation ✅

Core engine, RAG pipeline, chat + tenant routes, ingest CLI, validation UI.

### Phase 2 — Healthcare Tools ✅

| Feature | File(s) |
|---|---|
| Agenda ToolContract | `tools/agenda.tool.ts` — buscar, reservar, cancelar, noshow, fila |
| NoShow Score | `services/noshow.service.ts` — rule-based, 4 factors, 0–100 |
| Waitlist | `models/waitlist.model.ts`, `repositories/waitlist.repository.ts`, `routes/waitlist.route.ts` |
| SMS Notification | `services/notification.service.ts` — Twilio (channel: sms) |
| Appointment Persistence | `models/appointment.model.ts`, `repositories/appointment.repository.ts` |

### Phase 4 — Agent Router ✅

| Feature | File(s) |
|---|---|
| Triage agent | `agents/triage.agent.ts` — LLM JSON, confidence score |
| Memory compression | `services/memory.service.ts` — token estimation + LLM summarisation |
| Escalation | `services/escalation.service.ts` — SMS alert, fire-and-forget |
| Scheduling specialist | `agents/scheduling.agent.ts` |
| FAQ specialist | `agents/faq.agent.ts` |
| Complaint specialist | `agents/complaint.agent.ts` |
| Orchestrator | `core/agent-router.ts` — compress → classify → escalate → route |
| Generic intents | All intent strings, prompts, and overlays configurable per tenant |

### P3 — MongoDB Atlas `$vectorSearch` ✅

Dual-path implemented in `chunk.repository.ts`:
- `MONGODB_VECTOR_INDEX` set → `$vectorSearch` aggregation with HNSW, `numCandidates = max(topK*15, 100)`, `namespace` pre-filter
- `MONGODB_VECTOR_INDEX` empty → in-memory dot-product fallback (dev/test)

To enable Atlas in production:
1. Create a vector search index on the `chunks` collection in the Atlas UI with `embedding` (1536 dims, dotProduct) + `namespace` filter field
2. Set `MONGODB_VECTOR_INDEX=<index-name>` in the server `.env`

**Score filtering:** `rag.service.ts → query()` accepts a `minScore` parameter (sourced from `config.rag.minScore`). Chunks below the threshold are discarded before context assembly. Both tenant configs ship with recommended defaults (`clinica-demo: 0.25`, `demo: 0.20`). Set to `0` to disable.

### P7 — Feedback Loop Fechado ✅

O ciclo feedback→RAG está agora totalmente implementado em 3 camadas:

**Camada 1 — Rastreio de fontes (observabilidade)**
- `RagContext.chunks` inclui `source?: string` (nome do ficheiro, ex: `"faq.md"`)
- `chat.route.ts` calcula `ragSources[]` (deduplicação) e emite `X-Rag-Sources` header antes do stream SSE
- Cliente lê o header e armazena `ragSourcesMap[msgId]` por mensagem do assistente
- Quando o utilizador clica 👍/👎, o campo `ragChunks` é incluído no payload do feedback

**Camada 2 — Auto-draft ao marcar gap**
- `PATCH /feedback/:tenant/:id/gap` lê a pergunta e resposta do feedback
- Gera embedding do texto composto (pergunta + resposta dada)
- Cria um chunk com `status: 'draft'`, `metadata.source: 'gap-feedback'`, `metadata.title: 'Gap: <pergunta>'`, `metadata.uploadedBy: 'sistema'`
- O draft aparece automaticamente em `/knowledge/:tenant/docs/drafts` com título e preview visíveis
- É best-effort: se o embedding falhar, o gap é marcado na mesma (sem interromper o fluxo)

**Camada 3 — Revisão e aprovação no Admin**
- `knowledge_manager` vê o draft na aba "Rascunhos" com título, uploadedBy e preview do conteúdo
- Testa com perguntas reais antes de aprovar
- Chunks aprovados entram em produção no RAG imediatamente

**Camada 4 — Gestão de Fontes Activas (evitar conflitos RAG)**
- `GET /knowledge/:tenant/docs/sources` lista todas as fontes publicadas (`findPublishedSources()`)
- Admin vê lista de fontes na sub-tab "Fontes Activas" com contagem de chunks e preview
- Botão "Substituir" cria um draft com o mesmo `source` ID da fonte original
- Ao aprovar, `publishDraftsBySource()` faz swap atómico: elimina chunks antigos + publica novos
- Previne conflito de informação contraditória no RAG (problema crítico de RAG management)

Fluxo completo:
```
Utilizador 👎
  → POST /feedback/:tenant — ragChunks: ['faq.md'] gravados
  → Admin vê "Fontes RAG: faq.md" (ou "Sem contexto RAG")
  → PATCH /gap — markedAsGap: true + draft chunk criado (título: "Gap: <pergunta>")
  → knowledge_manager vê draft em "Rascunhos" com preview do conteúdo
  → Aprova draft → chunk entra no RAG

Correcção de fonte existente:
  → Admin vai a "Fontes Activas"
  → Localiza a fonte com informação errada
  → Clica "Substituir" → cola conteúdo corrigido → submete
  → Draft aparece em "Rascunhos" com mesmo source ID
  → knowledge_manager aprova → swap atómico: X chunks antigos eliminados + novos publicados
  → Zero conflito de informação
```

### P6 — RAG Evaluation Script ✅

`scripts/eval-rag.ts` measures retrieval quality against a labelled dataset using the configured embedding API, but without LLM answer generation:

```bash
npm run eval:rag -- clinica-demo
```

Requires documents already ingested (`npm run ingest:docs -- clinica-demo`). Reads `configs/<slug>/eval-queries.json` — an array of `{ question, expectedKeywords[], source }` objects. Queries may set `outOfScope: true` with empty keywords/source to calibrate rejection. For each query it calls `rag.service.query()`, checks whether expected keywords appear in the retrieved context, verifies whether the labelled source is among the returned chunks, and reports:

| Metric | Description |
|---|---|
| `Full hit` | All expected keywords found in context |
| `Partial` | Some keywords found |
| `Miss` | No keywords found |
| `Filtered` | All chunks discarded by `minScore` |
| `avg top score` | Mean similarity score of the best chunk per query |
| `avg chunks/query` | Mean number of chunks passing the threshold |
| `source hit rate` | Positive queries whose labelled source was retrieved |
| `negative reject` | Out-of-scope queries returning no chunks after `minScore` |

Exits with code `1` if the positive-query hit rate (full + partial) is below 70% — suitable for CI gating. The TypeScript build includes the script at `server/dist/server/scripts/eval-rag.js`. Dataset for `clinica-demo` ships in `configs/clinica-demo/eval-queries.json` (20 queries covering all 6 knowledge documents). The `cmp` baseline recorded on 2026-12-19 was 92% positive hit rate (12 full + 11 partial of 25), 96% source hit rate, 36 chunks, `topK=5`, `minScore=0.25`; five out-of-scope queries rejected 3/5, showing that negative calibration remains necessary before raising `minScore`.

### P4 — JWT Authentication ✅

Per-tenant opt-in. In production, tenants without `secretHash` are blocked by default; controlled public chat is exposed explicitly via `publicChat=true`.

To activate for a tenant:
```bash
cd server && npm run tenant:secret -- <slug>
# Prints the raw secret once; writes bcrypt hash to configs/<slug>/config.json
```

### P5 — Rate Limiting ✅

`express-rate-limit` wired in `app.ts`. See [Rate Limiting](#rate-limiting) section.

### Phase 3 — Professional UI ⏳ Deferred

Intentionally deferred until full backend validation in production. The current `ChatPage.tsx` (validation prototype) remains in place.

Planned scope: design system, `MessageBubble`, `ChatWindow`, `InputBar`, `useSSEChat` hook, tenant theming via CSS custom properties, mobile layout, Vitest + RTL component tests.

### Sprint 23 (2026-07-13)

i18n react-i18next, Language Lock RAG (`franc-min`), OTP country code (`phoneCountryCode`), SLUG_RE path traversal security fix, SMS templates PT europeu. `language.service.ts` + `language.service.test.ts` (~72 testes). `useTenantLocale` hook, `i18n.ts` init, `locales/pt.json` + `en.json` (~80 chaves). `topK` CMP: 29→5.

### Remaining Infrastructure

| Item | Priority | Notes |
|---|---|---|
| RAG ingest execution | High | Run `npm run ingest:docs -- clinica-demo` with real `.env` (OPENAI_API_KEY + Atlas URI) |
| Atlas index creation | High | Create in Atlas UI, set `MONGODB_VECTOR_INDEX` env var |
| Tenant secret generation | High | Run `npm run tenant:secret -- clinica-demo` to activate JWT for clinic |
| Admin API | Medium | Tenant CRUD via REST — currently filesystem only |
| CI/CD | Medium | `.github/workflows/` present, not pushed to remote |
| Production secrets | Medium | Move from `.env` to a dedicated secrets manager (e.g. Doppler / Vault) |
| ESLint for client | Low | `client/` has no ESLint config |
| Phase 3 — Professional UI | Low | Deferred by design |
