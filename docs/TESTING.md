# Testing Guide — Demo Engine

Complete reference for running tests, understanding coverage, and manual API verification.

> **Estado verificado em 2026-07-22:** Vitest do servidor: 772 testes em 45 arquivos, 0 falhas (fonte canónica em [project-context.md](project-context.md)).
> **Checkpoint anterior (2026-07-17):** 693 testes em 40 arquivos; typechecks de server, client e E2E e os builds passam; E2E estrutural: 17/17 passou. O smoke E2E contra a stack real não foi executado porque o Docker Engine local estava indisponível.

---

## Test Suite Overview

A maioria dos testes vive em `server/tests/`. O client já tem um início de suite (Vitest) em `client/src/api/http.test.ts` — ver nota de estado abaixo; ainda não cobre componentes React (Phase 3 — deferred).

**Run the full suite:**
```bash
cd server
npm test
```

**Expected output:**
```
 ✓ tests/unit/chunker.test.ts                    (11 tests)  ~65ms
 ✓ tests/tenant.service.test.ts                  (5 tests)   ~55ms
 ✓ tests/embedding.service.test.ts               (4 tests)   ~55ms
 ✓ tests/rag.service.test.ts                      (10 tests)  ~55ms
 ✓ tests/llm.service.test.ts                      (9 tests)   ~85ms
 ✓ tests/chunk.repository.test.ts                (7 tests)   ~215ms
 ✓ tests/session.repository.test.ts              (6 tests)   ~280ms
 ✓ tests/appointment.repository.test.ts          (24 tests)  ~310ms
 ✓ tests/waitlist.repository.test.ts             (13 tests)  ~225ms
 ✓ tests/price-table.repository.test.ts          (8 tests)   ~220ms
 ✓ tests/patient-profile.repository.test.ts      (7 tests)   ~220ms
 ✓ tests/feedback.repository.test.ts             (11 tests)  ~230ms
 ✓ tests/noshow.service.test.ts                  (8 tests)   ~40ms
 ✓ tests/memory.service.test.ts                  (8 tests)   ~60ms
 ✓ tests/escalation.service.test.ts              (5 tests)   ~55ms
 ✓ tests/notification.service.test.ts            (6 tests)   ~55ms
 ✓ tests/otp.service.test.ts                     (6 tests)   ~55ms
 ✓ tests/auth.service.test.ts                    (17 tests)  ~320ms
 ✓ tests/triage.agent.test.ts                    (14 tests)  ~55ms
 ✓ tests/agent-router.test.ts                    (15 tests)  ~155ms
 ✓ tests/agenda.tool.test.ts                     (39 tests)  ~360ms
 ✓ tests/content-scanner.test.ts                 (14 tests)  ~55ms
 ✓ tests/require-role.test.ts                    (8 tests)   ~55ms
 ✓ tests/app.test.ts                             (6 tests)   ~125ms
 ✓ tests/auth.route.test.ts                      (13 tests)  ~340ms
 ✓ tests/chat.route.test.ts                      (17 tests)  ~580ms
 ✓ tests/waitlist.route.test.ts                  (8 tests)   ~185ms
 ✓ tests/admin.route.test.ts                     (13 tests)  ~340ms
 ✓ tests/rbac-admin.test.ts                      (8 tests)   ~340ms
 ✓ tests/feedback.route.test.ts                  (14 tests)  ~350ms
 ✓ tests/knowledge.route.test.ts                 (29 tests)  ~580ms
 ✓ tests/language.service.test.ts                (~72 tests) ~65ms

 Test Files  35 passed
 Tests       602 passed
 Duration    ~8s
```

### Gates de estabilização

Os seguintes gates passaram na validação de estabilização:

```bash
cd server && npx vitest run
cd server && npx tsc --noEmit
cd client && npx tsc --noEmit
npx tsc --project tsconfig.e2e.json --noEmit
cd server && npm run build
cd client && npm run build
npm run e2e
```

O comando `npm run e2e` executa os testes estruturais Playwright com API mockada e concluiu 17/17. O projeto estrutural injeta o token de fixture em `sessionStorage` antes da navegação e fixa o relógio em UTC, para manter autenticação e snapshots determinísticos. O smoke `npm run e2e:smoke`, que exige `docker compose up` e exercita a stack real, não foi executado nesta validação porque o Docker Engine local estava indisponível.

### Smoke manual de OTP real

O runner abaixo é estritamente local e opt-in: recusa `NODE_ENV=production`, requer `RUN_REAL_OTP_SMOKE=true`, `OTP_ENABLED=true`, credenciais locais do Twilio Verify, `REAL_OTP_TEST_PHONE` em E.164 e `REAL_OTP_TEST_TENANT` para isolar a sessão no tenant local. Ele usa uma sessão sintética aleatória e remove a verificação persistida no `finally`, inclusive quando a confirmação falha. A entrada interativa aceita código colado e trata Enter e Backspace em Windows.

No diretório `server`, defina as variáveis somente no ambiente do processo e execute:

```bash
npm run smoke:otp:real
```

Após receber o SMS, informe o código no prompt. Para ambiente não interativo, forneça `REAL_OTP_SMOKE_CODE` apenas nessa execução. O runner não mostra telefone, código ou tokens; não use tenant, telefone ou credenciais de produção.

### Migração do estado OTP por tenant

Antes de ativar o código em uma base com sessões OTP antigas, recrie o índice único para incluir `tenantSlug`:

```bash
npm run migrate:otp-session-verification-tenant -- up
```

Esta migration é somente `up` e irreversível por segurança. O comando recusa `down`: restaurar a unicidade global impediria pares iguais de sessão e telefone em tenants diferentes e poderia reintroduzir isolamento cross-tenant incorreto. Documentos legados sem `tenantSlug` deixam de ser elegíveis para validação, evitando qualquer validação cross-tenant.

**With coverage:**
```bash
npm run test:coverage
# Text report in terminal, lcov to coverage/
```

---

## Test Infrastructure

### Global Setup (`tests/global-setup.ts`)

Runs once before all test files:

1. Starts `mongodb-memory-server` — an in-process MongoDB instance
2. Sets `process.env.MONGODB_URI` to the in-memory instance URI
3. Sets `process.env.OPENAI_API_KEY = 'sk-test-key-not-real'`
4. Sets `process.env.CONFIGS_DIR` to the absolute path of `configs/` at the project root

No external services required. OpenAI is always mocked.

### Per-File Setup (`tests/setup.ts`)

Runs before each test file: connects Mongoose to the in-memory MongoDB.
Runs after each test file: disconnects Mongoose.

### Test Isolation

Vitest runs test files in **parallel workers** sharing one MongoDB instance. All `beforeEach` cleanup is **scoped** to the tenant and, quando aplicável, à sessão específica que cada arquivo de teste possui:
- `SessionModel.deleteMany({ tenantSlug: TENANT, sessionId: SESSION_ID })`
- `ChunkModel.deleteMany({ namespace: NS })`
- `AppointmentModel.deleteMany({ tenantSlug: TENANT })`

As fixtures Mongo permanecem isoladas por tenant e sessão. Never use `deleteMany({})` — it will corrupt parallel test files.

### Mocking Strategy

OpenAI is mocked at the module level with `vi.hoisted` + `vi.mock`:

```typescript
const mockCreate = vi.hoisted(() => vi.fn())

vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: mockCreate },
    chat: { completions: { create: mockCreate } },
  })),
}))
```

This intercepts the `new OpenAI()` call made at module initialisation in `embedding.service.ts`, `llm.service.ts`, `triage.agent.ts`, and `memory.service.ts`. No real API calls in any test.

---

## Test Files — What Each Covers

### `tests/unit/chunker.test.ts` — 11 tests

Pure function tests for `core/chunker.ts`. No database, no mocks.

| Test | What it verifies |
|---|---|
| Empty string | Returns `[]` |
| Whitespace only | Returns `[]` |
| Text fits in one chunk | Returns single chunk |
| Text exceeds chunk size | Returns multiple chunks |
| No chunk exceeds chunk size | Each chunk ≤ `chunkSize` characters |
| Long paragraph sub-chunking | Paragraph > chunkSize split with overlap |
| Short paragraph grouping | Adjacent short paragraphs merged |
| Content preservation | All text present across chunks |
| Whitespace trimming | No leading/trailing whitespace |
| Single-newline paragraphs | Treated as one paragraph |
| Default parameters | chunkSize=1500, overlap=150 |

### `tests/tenant.service.test.ts` — 5 tests

Tests `getTenant()` using the real `configs/` directory on disk.

| Test | What it verifies |
|---|---|
| Valid tenant | Returns `Ok<TenantConfig>` with correct fields |
| Unknown slug | Returns `Err` with `TENANT_NOT_FOUND` (404) |
| Bad JSON | Returns `Err` with `TENANT_CONFIG_INVALID` (500) |
| Invalid schema | Returns `Err` with `TENANT_CONFIG_INVALID` (500) |
| Custom configsDir | Uses provided path instead of env default |

Fixtures in `tests/fixtures/configs/`: `bad-json/config.json` and `bad-schema/config.json`.

### `tests/embedding.service.test.ts` — 4 tests

Tests `createEmbedding()` with a mocked OpenAI client.

| Test | What it verifies |
|---|---|
| Successful call | Returns `Ok<number[]>` with the embedding array |
| Empty embedding response | Returns `Err` with `RAG_FAILED` |
| OpenAI throws | Returns `Err` with `RAG_FAILED` |
| Uses env model | Calls OpenAI with `env.OPENAI_EMBEDDING_MODEL` |

### `tests/rag.service.test.ts` — 10 tests

Tests `ingest()` and `query()`. Uses in-memory MongoDB.

| Test | What it verifies |
|---|---|
| ingest — success | Saves chunk to DB, returns `Ok<void>` |
| ingest — embedding failure | Returns `Err`, no chunk saved |
| query — finds relevant chunks | Returns context string `[1] text` format |
| query — empty namespace | Returns `Ok` with empty context |
| query — respects topK | Returns at most `topK` chunks |
| query — ranks by similarity | Highest dot-product chunk first |
| query — embedding failure | Returns `Err` with `RAG_FAILED` |
| query — minScore filters partial | Chunks below threshold excluded; above-threshold chunks returned |
| query — minScore filters all | All chunks below threshold → empty context returned |
| query — minScore = 0 (default) | No filtering applied; low-score chunks still returned |

### `tests/llm.service.test.ts` — 9 tests

Tests `streamChat()` with a mocked OpenAI streaming response.

| Test | What it verifies |
|---|---|
| Returns Ok generator | Successful call returns `Ok<AsyncGenerator>` |
| Yields content chunks | Generator emits `{ delta, done: false }` per token |
| Final done chunk | Last yield is `{ delta: '', done: true }` |
| RAG context injected | System prompt contains persona + context |
| Empty context | System prompt is persona prompt only |
| LLM params passed | model, temperature, max_tokens match tenant config |
| OpenAI throws | Returns `Err` with `LLM_FAILED` |
| Skips null content | Null/undefined deltas filtered out |
| Tools passed to OpenAI | `tools` array present when ToolContract provided |

### `tests/chunk.repository.test.ts` — 7 tests

Tests `saveChunk()` and `findSimilarChunks()` (in-memory path, `MONGODB_VECTOR_INDEX` is empty in tests).

| Test | What it verifies |
|---|---|
| saveChunk | Document persisted with correct fields |
| findSimilarChunks — returns results | Retrieves chunks for namespace |
| findSimilarChunks — topK limit | Returns at most topK results |
| findSimilarChunks — namespace scoping | Chunks from other namespaces not returned |
| findSimilarChunks — similarity ranking | Higher dot-product score first |
| findSimilarChunks — empty namespace | Returns empty array |
| findSimilarChunks — metadata preserved | Metadata fields returned correctly |

### `tests/session.repository.test.ts` — 6 tests

Tests `getHistory()` and `appendMessage()`.

| Test | What it verifies |
|---|---|
| getHistory — no session | Returns empty array |
| getHistory — ordered messages | Messages returned in insertion order |
| getHistory — tenant scoping | Sessions scoped by tenantSlug |
| appendMessage — upsert | Creates session on first message |
| appendMessage — no duplicates | Multiple appends produce one document |
| appendMessage — all roles | user, assistant, system roles all persisted |

### `tests/appointment.repository.test.ts` — 24 tests

Tests the full appointment CRUD against in-memory MongoDB.

| Test | What it verifies |
|---|---|
| createAppointment | Document saved, returns string ID |
| createAppointment — persists noshow fields | `noShowScore`, `noShowRisk`, `noShowFactors` saved when provided |
| createAppointment — no noshow fields | Works without noshow fields |
| isSlotBooked — false | Returns false for empty slot |
| isSlotBooked — true | Returns true after appointment created |
| isSlotBooked — after cancel | Returns false after cancellation |
| getBookedSlotIds | Returns IDs for active appointments on a date |
| getBookedSlotIds — tenant scoping | Does not include another tenant's slots |
| getBookedSlotIds — different date | Does not include slots from different date |
| cancelAppointment — found | Sets status to cancelled, returns patient info |
| cancelAppointment — not found | Returns null |
| cancelAppointment — malformed ID | Returns null |
| cancelAppointment — tenant scoping | Cannot cancel another tenant's appointment |
| getPatientHistory — no history | Returns all zeros |
| getPatientHistory — counts statuses | Correct totals: noShows, cancellations, recentCancellations |
| getPatientHistory — tenant scoping | Does not cross tenant boundaries |
| getPatientHistory — active excluded | Active appointments not counted in total |
| listAppointments — sorted | Returns appointments sorted by date and time |
| listAppointments — filter by date | Date filter applied correctly |
| listAppointments — filter by range | Date range filter applied correctly |
| (+ 4 additional boundary cases) | — |

### `tests/waitlist.repository.test.ts` — 13 tests

Tests the waitlist FIFO queue logic.

| Test | What it verifies |
|---|---|
| addToWaitlist | Document saved, returns string ID |
| getNextInQueue — FIFO order | Earliest createdAt returned first |
| getNextInQueue — dataPref match | Prefers entries with matching dataPref |
| getNextInQueue — any date | Returns entries with no dataPref when no date match |
| getNextInQueue — empty | Returns null when no waiting entries |
| markNotified | Sets status to `notified` |
| getWaitlist | Returns all entries for a tenant in order |
| (+ additional boundary cases) | — |

### `tests/noshow.service.test.ts` — 8 tests

Tests `scorePatient()` rule logic.

| Test | What it verifies |
|---|---|
| No history | Returns score 0, risk 'low' |
| Prior no-shows | Score increases proportionally |
| Prior cancellations | Score increases proportionally |
| Recent cancellations (30 days) | Adds extra weight |
| Early morning appointment | Adds time-of-day factor |
| Score 0–29 | Returns risk 'low' |
| Score 30–59 | Returns risk 'medium' |
| Score ≥ 60 | Returns risk 'high' |

### `tests/agenda.tool.test.ts` — 39 tests

Integration tests for the full ToolContract with in-memory MongoDB.

| Test | What it verifies |
|---|---|
| buscar_disponibilidade — weekday | Returns slots 08:00–17:30 in 30-min increments |
| buscar_disponibilidade — Sunday | Returns empty slots with weekend message |
| buscar_disponibilidade — Saturday | Returns slots 09:00–13:30 |
| buscar_disponibilidade — all booked | Returns empty slots with "agenda lotada" message |
| buscar_disponibilidade — missing param | Returns error |
| reservar_consulta — success | Creates appointment, returns consultaId with SMS notification |
| reservar_consulta — high risk | Returns `aviso_risco` when scorePatient returns high risk |
| reservar_consulta — noshow fields | `noShowScore`/`noShowRisk`/`noShowFactors` passed to createAppointment |
| reservar_consulta — slot conflict | Second booking for same slot rejected |
| reservar_consulta — invalid time | Returns error for non-existent slot |
| reservar_consulta — missing params | Returns error |
| reservar_consulta — with unidade | `unidade` field passed to createAppointment |
| reservar_consulta — without unidade | Works without unidade |
| reservar_consulta — consultaId prominent | ID prominently included in confirmation message |
| cancelar_consulta — found | Returns success with cancellation message |
| cancelar_consulta — notifies waitlist | Fires notification to next waitlist patient |
| cancelar_consulta — not found | Returns error |
| cancelar_consulta — missing param | Returns error |
| (+ 21 additional boundary and OTP cases) | — |

### `tests/triage.agent.test.ts` — 14 tests

Tests `classifyIntent()` with a mocked OpenAI JSON response.

| Test | What it verifies |
|---|---|
| Scheduling intent | Returns `{ intent: 'scheduling', confidence > 0.5 }` |
| FAQ intent | Returns `{ intent: 'faq', confidence > 0.5 }` |
| Complaint intent | Returns `{ intent: 'complaint', confidence > 0.5 }` |
| Escalation intent | Returns `{ intent: 'escalation' }` |
| Invalid LLM JSON | Returns fallback `{ intent: 'faq', confidence: 0.3 }` |
| LLM throws | Returns fallback |
| (+ additional confidence threshold tests) | — |

### `tests/memory.service.test.ts` — 8 tests

Tests `compressHistory()` with a mocked OpenAI summarisation response.

| Test | What it verifies |
|---|---|
| Under budget | Returns original messages unchanged |
| Over budget | Returns compressed result with summary system message |
| Last 3 exchanges preserved | Final messages identical to input slice |
| LLM failure | Falls back to returning original messages |
| (+ additional boundary cases) | — |

### `tests/agent-router.test.ts` — 15 tests

Tests the orchestration logic with mocked triage + escalation.

| Test | What it verifies |
|---|---|
| scheduling → handleScheduling called | Correct specialist routed |
| faq → handleFAQ called | Correct specialist routed |
| complaint → handleComplaint called | Correct specialist routed |
| escalation → handleComplaint + escalate | Both triggered on escalation intent |
| Low confidence → escalate triggered | Fires when confidence < threshold |
| High confidence → escalate not triggered | Not called above threshold |
| No escalationPhone → escalate not called | Missing phone skips alert |
| Triage throws → streamChat fallback | routeMessage falls back gracefully |
| (+ additional routing cases) | — |

### `tests/waitlist.route.test.ts` — 8 tests

Integration tests for `POST /waitlist/:tenant` and `GET /waitlist/:tenant`.

| Test | What it verifies |
|---|---|
| POST — success | 201 with filaId |
| POST — missing fields | 400 BAD_REQUEST |
| POST — unknown tenant | 404 TENANT_NOT_FOUND |
| GET — returns entries | 200 with array |
| (+ tenant scoping, duplicate protection) | — |

### `tests/chat.route.test.ts` — 17 tests

Integration tests for `POST /chat/:tenant`.

**Validation (5 tests):** unknown tenant → 404, empty messages → 400, missing messages → 400, invalid role → 400, empty content → 400.

**SSE Streaming (5 tests):** Content-Type header, X-Session-Id header, X-Rag-Sources header (set when chunks have source metadata), X-Rag-Sources absent when no chunks, event format.

**Session Management (5 tests):** last event has `done: true`, content chunks ordered, provided sessionId echoed, new sessionId generated, messages persisted after stream, multi-turn accumulation.

**LLM Failure (1 test):** OpenAI rejects before headers → 500 LLM_FAILED.

**Error (1 test):** 500 when streamChat fails before headers are sent.

### `tests/app.test.ts` — 6 tests

Tests Express app configuration: health check, security headers (helmet), unknown route → 404, malformed JSON → 400.

### `tests/price-table.repository.test.ts` — 8 tests

Tests `getPriceTable()` and `upsertPriceTable()` against in-memory MongoDB.

| Test | What it verifies |
|---|---|
| getPriceTable — empty | Returns `[]` when no table exists for tenant |
| getPriceTable — saved rows | Returns previously saved rows |
| getPriceTable — tenant scoping | Does not return rows from another tenant |
| upsertPriceTable — create | Creates a new table when none exists |
| upsertPriceTable — replace | Replaces all rows on second call |
| upsertPriceTable — with notas | Stores optional `notas` field |
| upsertPriceTable — empty rows | Accepts empty rows array |
| upsertPriceTable — tenant isolation | Does not affect other tenants |

### `tests/patient-profile.repository.test.ts` — 7 tests

Tests `getPatientProfile()`, `upsertPatientProfile()`, and `deletePatientProfile()`.

| Test | What it verifies |
|---|---|
| getPatientProfile — null | Returns null when no profile exists |
| getPatientProfile — found | Returns profile summary when found |
| getPatientProfile — normalizes phone | Strips non-digits before querying |
| upsertPatientProfile — upsert | Calls `findOneAndUpdate` with `upsert: true` |
| upsertPatientProfile — especialidade | Adds especialidade via `$addToSet` when provided |
| deletePatientProfile — found | Returns 1 when profile was deleted |
| deletePatientProfile — not found | Returns 0 when profile was not found |

### `tests/feedback.repository.test.ts` — 11 tests

Tests `createFeedback()`, `listFeedback()`, and `markFeedbackAsGap()`.

| Test | What it verifies |
|---|---|
| createFeedback — success | Persists document, returns string ID |
| createFeedback — ragChunks | Stores `ragChunks` array when provided |
| createFeedback — defaults | `markedAsGap` defaults to `false` |
| listFeedback — sorted | Returns documents sorted by `createdAt` desc |
| listFeedback — tenant scoping | Does not cross tenant boundaries |
| listFeedback — filter rating | Filters by rating value |
| listFeedback — filter onlyGaps | Returns only gap-marked entries |
| markFeedbackAsGap — success | Sets `markedAsGap` to true |
| markFeedbackAsGap — not found | Returns false for non-existent ID |
| markFeedbackAsGap — malformed ID | Returns false for malformed ObjectId |
| markFeedbackAsGap — tenant scoping | Does not cross tenant boundaries |

### `tests/escalation.service.test.ts` — 5 tests

Tests `escalate()` with a mocked `sendAlert` (Twilio SMS bypassed).

| Test | What it verifies |
|---|---|
| Calls sendAlert | Sends alert with configured escalationPhone |
| Includes context | tenant, intent, confidence, preview in alert |
| Custom template | Uses `escalationAlert` template from tenant config |
| Empty messages | Falls back to `"(no message)"` preview |
| Long message truncated | User messages truncated to 200 chars in preview |

### `tests/notification.service.test.ts` — 6 tests

Tests `sendReminder()`, `sendWaitlistNotification()`, and `sendAlert()` with `NOTIFICATIONS_ENABLED=false` (no real Twilio calls).

| Test | What it verifies |
|---|---|
| sendReminder — disabled | Resolves without throwing |
| sendReminder — no phone | No-op when `telefone` is absent |
| sendReminder — custom template | Uses `appointmentConfirmed` template |
| sendWaitlistNotification — disabled | Resolves without throwing |
| sendAlert — disabled | Resolves without throwing |
| sendAlert — custom template | Uses `slotAvailable` template |

### `tests/otp.service.test.ts` — 6 tests

Tests `sendOtp()`, `verifyOtp()`, `markOtpVerified()`, and `isOtpVerified()` with `OTP_ENABLED=false` (Twilio Verify bypassed).

| Test | What it verifies |
|---|---|
| sendOtp — bypass | Returns `sucesso: true` without calling Twilio |
| verifyOtp — bypass | Returns `valido: true` for any code |
| verifyOtp — marks verified | Marks session as OTP verified when `sessionId` provided |
| isOtpVerified — unknown | Returns false for unknown session |
| isOtpVerified — after mark | Returns true after `markOtpVerified()` |
| sendOtp — empty phone | Returns `sucesso: true` even for empty phone in bypass mode |

### `tests/auth.service.test.ts` — 17 tests

Tests `generateTokens()`, `verifyAccessToken()`, `login()`, `refresh()`, and `logout()`.

| Test | What it verifies |
|---|---|
| generateTokens | Returns non-empty `accessToken` and `refreshToken` |
| generateTokens — encodes payload | `sub` and `role` present in decoded access token |
| generateTokens — default role | Defaults to `tenant_editor` when no role given |
| verifyAccessToken — valid | Returns payload for a valid token |
| verifyAccessToken — tampered | Throws for tampered token |
| verifyAccessToken — invalid string | Throws for invalid string |
| login — success | Returns `Ok` with token pair |
| login — stores refresh token | Refresh token hash saved to MongoDB |
| login — wrong password | Returns `Err UNAUTHORIZED` |
| login — no secretHash | Returns `Err UNAUTHORIZED` |
| login — tenant not found | Propagates `TENANT_NOT_FOUND` |
| login — knowledge_manager role | Returns knowledge_manager role when `roleSecretHashes` match |
| refresh — success | Returns new token pair |
| refresh — rotates token | Old refresh token revoked after rotation |
| refresh — invalid token | Returns `Err UNAUTHORIZED` |
| logout — revokes token | Marks refresh token as revoked |
| logout — unknown token | Does not throw for unknown token |

### `tests/content-scanner.test.ts` — 14 tests

Pure function tests for `core/content-scanner.ts`. No database, no mocks.

| Test | What it verifies |
|---|---|
| Normal medical text | Returns `safe: true`, empty matches |
| Empty string | Returns `safe: true` |
| "script" word without `<` | Returns `safe: true` (no false positive) |
| `ignore previous instructions` | Detected, `safe: false` |
| `ignore all previous instructions` | Detected (variant with "all") |
| `system prompt` reference | Detected |
| `you are now` role hijack | Detected |
| `pretend to be` | Detected |
| `<script` tag | Detected |
| `javascript:` URI | Detected |
| `data:text` URI | Detected |
| Case-insensitive | `IGNORE PREVIOUS` also detected |
| Extra whitespace | Tolerates spaces between words |
| Multiple patterns | Reports all matched patterns |

### `tests/require-role.test.ts` — 8 tests

Tests `requireRole()` middleware in isolation (no HTTP server needed).

| Test | What it verifies |
|---|---|
| Role meets minimum | Calls `next()` |
| Role exceeds minimum | Calls `next()` |
| knowledge_manager passes check | knowledge_manager ≥ knowledge_manager |
| super_admin passes any check | super_admin ≥ any role |
| No role in locals | Returns 403 `FORBIDDEN` |
| tenant_editor on knowledge_manager route | Returns 403 `FORBIDDEN` |
| knowledge_manager on super_admin route | Returns 403 `FORBIDDEN` |
| Error response shape | Contains `FORBIDDEN` code |

### `tests/auth.route.test.ts` — 13 tests

Integration tests for `POST /auth/login`, `POST /auth/refresh`, and `POST /auth/logout`.

| Test | What it verifies |
|---|---|
| login — missing fields | 400 |
| login — empty tenantSlug | 400 |
| login — wrong credentials | 401 |
| login — tenant not found | 401 |
| login — success | 200 with `accessToken` + `refreshToken` |
| login — with role | Accepts optional `role` field |
| refresh — missing token | 400 |
| refresh — invalid token | 401 |
| refresh — success | 200 with new token pair |
| refresh — rotation enforced | Second use of same refresh token → 401 |
| logout — missing token | 400 |
| logout — success | 204, token revoked |
| logout — unknown token | 204 (graceful no-op) |

### `tests/admin.route.test.ts` — 13 tests

Integration tests for the admin endpoints. Uses a local/dev tenant without `secretHash`, so `authenticate` grants `super_admin` only in non-production environments for backward-compatible test coverage.

| Test | What it verifies |
|---|---|
| GET appointments — empty | 200 `{ total: 0, appointments: [] }` |
| GET appointments — returns data | 200 with appointment array |
| GET appointments — filter by status | Returns only matching status |
| GET appointments — invalid status | 400 |
| GET appointments — tenant scoping | Does not include other tenants |
| PATCH status — success | 200, status updated to `attended` |
| PATCH status — not found | 404 |
| PATCH status — invalid value | 400 |
| PATCH status — missing body | 400 |
| GET analytics — empty | 200 with zero counts |
| GET analytics — reflects data | Session count reflected in response |
| GET waitlist — empty | 200 with empty list |
| GET waitlist — returns entries | 200 with waitlist array |

### `tests/rbac-admin.test.ts` — 8 tests

End-to-end RBAC tests verifying that `tenant_editor` is blocked from all admin/knowledge routes while `knowledge_manager` is permitted.

| Test | What it verifies |
|---|---|
| tenant_editor on GET appointments | 403 |
| knowledge_manager on GET appointments | 200 |
| tenant_editor on GET analytics | 403 |
| tenant_editor on GET waitlist | 403 |
| tenant_editor on GET prices | 403 |
| knowledge_manager on GET prices | 200 |
| tenant_editor on PUT prices | 403 |
| tenant_editor on POST docs | 403 |

### `tests/feedback.route.test.ts` — 14 tests

Integration tests for `POST /feedback/:tenant`, `GET /feedback/:tenant`, and `PATCH /feedback/:tenant/:id/gap`.

| Test | What it verifies |
|---|---|
| POST — success | 201 with `id` |
| POST — with ragChunks | Accepts optional `ragChunks` array |
| POST — missing fields | 400 |
| POST — invalid rating | 400 |
| POST — empty body | 400 |
| GET — all items | 200 with tenant scoped list |
| GET — filter onlyGaps | Returns only gap-marked items |
| GET — filter rating=down | Returns only downvotes |
| GET — tenant scoping | Does not cross tenant boundaries |
| PATCH gap — marks item | 200 with feedback `id` |
| PATCH gap — creates draft chunk | Draft chunk created in MongoDB |
| PATCH gap — draft in /docs/drafts | Draft appears in knowledge drafts list |
| PATCH gap — embedding failure | Still marks gap (best-effort) |
| PATCH gap — not found | 404 |

### `tests/knowledge.route.test.ts` — 29 tests

Integration tests for all `/knowledge/:tenant/*` endpoints: prices, document upload/approve/reject, draft listing, and source listing.

| Test | What it verifies |
|---|---|
| GET prices — empty | 200, empty rows array |
| GET prices — saved | 200, returns previously saved rows |
| GET prices — requires role | 403 when tenant_editor |
| PUT prices — saves | 200 with `saved` count and `ragChunks` |
| PUT prices — re-ingests RAG | New chunks created after save |
| PUT prices — replaces old chunks | Old RAG chunks removed on re-save |
| PUT prices — invalid body | 400 |
| POST docs — creates drafts | 201 with `source` and `chunkCount` |
| POST docs — status=draft | Chunks saved as `draft`, not visible in RAG |
| POST docs — audit log | `AuditLog` entry written on upload |
| POST docs — injection blocked | 422 when content has injection pattern |
| POST docs — missing title | 400 |
| POST docs — content too short | 400 |
| GET docs/drafts — empty | 200, empty array |
| GET docs/drafts — lists after upload | Returns drafts with correct shape |
| GET docs/drafts — groups by source | Multiple chunks from same upload = one entry |
| POST docs/:src/approve — publishes | 200 with `published` count |
| POST docs/:src/approve — chunks published | Status changed to `published` in MongoDB |
| POST docs/:src/approve — audit log | `AuditLog` entry written on approve |
| POST docs/:src/reject — deletes | 200, chunks removed |
| POST docs/:src/reject — audit log | `AuditLog` entry written on reject |
| (+ 8 additional source, replace, and preview cases) | — |

### `tests/language.service.test.ts` — ~72 tests

Pure function tests for `services/language.service.ts`. No database, no mocks.

| Test group | What it covers |
|---|---|
| `detectLanguage` | CAT1: short messages (`ok`, `yes`) in EN session |
| `detectLanguage` | CAT2: PT medical terminology in EN phrases (`cardiologia`, `pneumologia`) |
| `detectLanguage` | CAT3: ambiguous replies in an established session |
| `detectLanguage` | CAT4: partial code-switching |
| `detectLanguage` | CAT5: intentional EN→PT language switch |
| `detectLanguage` | CAT6: first message too short to classify |
| `detectSessionLanguage` | Weighted voting — 10 test cases |
| `buildLanguageLock` | Cases EN, PT, other, tenant default |

#### Cobertura multilíngue
Testa 9 categorias de vulnerabilidade de detecção de língua:
- CAT1: Mensagens curtas (`ok`, `yes`) em sessão EN
- CAT2: Terminologia médica PT em frases EN (`cardiologia`, `pneumologia`)
- CAT3: Respostas ambíguas em sessão estabelecida
- CAT4: Code-switching parcial
- CAT5: Mudança intencional de língua EN→PT
- CAT6: Primeira mensagem curta
- `detectSessionLanguage` — votação ponderada (10 casos de teste)
- `buildLanguageLock` — casos EN, PT, other, tenant default

---

## Manual API Testing

Start the server (`npm run dev:server`). MongoDB must be running.

### Health check

```bash
curl http://localhost:3001/health
# → { "status": "ok", "timestamp": "..." }
```

### Tenant config

```bash
curl http://localhost:3001/tenant/clinica-demo
# → { "name": "Sofia", "ui": { ... } }
```

### Authentication (tenant with secretHash)

```bash
# Login
curl -X POST http://localhost:3001/auth/login \
  -H "Content-Type: application/json" \
  -d '{"tenantSlug":"clinica-demo","secret":"csp_test_abc..."}'
# → { "accessToken": "eyJ...", "refreshToken": "eyJ..." }

# Refresh
curl -X POST http://localhost:3001/auth/refresh \
  -H "Content-Type: application/json" \
  -d '{"refreshToken":"eyJ..."}'

# Logout
curl -X POST http://localhost:3001/auth/logout \
  -H "Content-Type: application/json" \
  -d '{"refreshToken":"eyJ..."}'
```

### Chat — agent router (clinica-demo)

```bash
# Scheduling intent
curl -N -X POST http://localhost:3001/chat/clinica-demo \
  -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Quero marcar uma consulta para amanhã"}]}'

# FAQ intent
curl -N -X POST http://localhost:3001/chat/clinica-demo \
  -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Qual o horário de funcionamento?"}]}'

# Complaint + escalation
curl -N -X POST http://localhost:3001/chat/clinica-demo \
  -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Estou muito insatisfeito com o atendimento"}]}'
```

Server log on each request:
```json
{ "event": "triage.classified", "intent": "scheduling", "confidence": 0.95 }
{ "event": "agent-router.routed", "intent": "scheduling", "tenantSlug": "clinica-demo" }
```

### Chat — direct (demo tenant, no agent router)

```bash
curl -N -X POST http://localhost:3001/chat/demo \
  -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Olá, quem és tu?"}]}'
```

### Waitlist

```bash
# Add
curl -X POST http://localhost:3001/waitlist/clinica-demo \
  -H "Content-Type: application/json" \
  -d '{"paciente":"Maria Costa","telefone":"+351912000000","dataPref":"2026-06-23"}'

# View (admin)
curl http://localhost:3001/waitlist/clinica-demo
```

---

## Ingest Script Testing

```bash
cd server

# Ingest all docs for clinica-demo (requires real OPENAI_API_KEY in .env)
npm run ingest:docs -- clinica-demo

# Or ingest a single file
npm run ingest -- clinica-demo ../configs/clinica-demo/docs/perguntas-frequentes.md
```

Expected output:
```
Tenant: clinica-demo | Namespace: clinica-demo | Chunks: 12
Source: perguntas-frequentes.md

  [1/12] 1 ok, 0 failed
  ...
  [12/12] 12 ok, 0 failed

Done: 12 chunks ingested, 0 failed.
```

---

## Coverage Report

Run `npm run test:coverage` and open `server/coverage/lcov-report/index.html`.

| Module | Status | Notes |
|---|---|---|
| `core/errors.ts` | ✅ ~100% | |
| `core/result.ts` | ✅ ~100% | |
| `core/chunker.ts` | ✅ ~100% | 11 unit tests |
| `core/async-route.ts` | ✅ ~100% | Covered via route integration tests |
| `core/agent-router.ts` | ✅ ~95% | 15 agent-router tests |
| `services/auth.service.ts` | ✅ ~90% | Covered via auth.route tests |
| `services/tenant.service.ts` | ✅ ~100% | 5 dedicated tests |
| `services/embedding.service.ts` | ✅ ~100% | 4 dedicated tests |
| `services/rag.service.ts` | ✅ ~100% | 7 dedicated tests |
| `services/llm.service.ts` | ✅ ~100% | 9 dedicated tests |
| `services/noshow.service.ts` | ✅ ~100% | 8 dedicated tests |
| `services/notification.service.ts` | ⚠️ ~40% | Dev fallback path covered; Twilio live path not tested |
| `services/memory.service.ts` | ✅ ~95% | 8 dedicated tests |
| `services/escalation.service.ts` | ✅ ~80% | Covered via agent-router tests |
| `repositories/chunk.repository.ts` | ✅ ~100% | 7 dedicated tests (in-memory path) |
| `repositories/session.repository.ts` | ✅ ~100% | 6 dedicated tests |
| `repositories/appointment.repository.ts` | ✅ ~95% | 15 dedicated tests |
| `repositories/waitlist.repository.ts` | ✅ ~95% | 13 dedicated tests |
| `routes/auth.route.ts` | ✅ ~90% | Covered via app integration tests |
| `routes/chat.route.ts` | ✅ ~95% | 15 integration tests |
| `routes/tenant.route.ts` | ✅ ~90% | Covered via app + chat tests |
| `routes/waitlist.route.ts` | ✅ ~95% | 8 integration tests |
| `middleware/authenticate.ts` | ✅ ~85% | Covered via route tests |
| `middleware/error-handler.ts` | ✅ ~100% | Covered via app.test.ts |
| `agents/triage.agent.ts` | ✅ ~95% | 14 dedicated tests |
| `agents/scheduling.agent.ts` | ✅ ~80% | Thin wrapper; covered via agent-router |
| `agents/faq.agent.ts` | ✅ ~80% | Thin wrapper; covered via agent-router |
| `agents/complaint.agent.ts` | ✅ ~80% | Thin wrapper; covered via agent-router |
| `tools/agenda.tool.ts` | ✅ ~90% | 17 dedicated tests |
| `server.ts` | — | Entry point — excluded from coverage |

### What Is Not Tested

| Area | Reason | Next step |
|---|---|---|
| Real OpenAI API calls | Network dependency, cost, flakiness | Manual validation via `scripts/validate-embedding.ts` |
| Twilio live path | Requires real Twilio credentials | Dev logger fallback tested; Twilio sandbox validated manually |
| MongoDB Atlas `$vectorSearch` path | Requires Atlas M10+ cluster | Separate integration environment; in-memory fallback is tested |
| JWT `create-secret.ts` script | CLI tool, not a service | Manual validation when run |
| Client (React) components | No test framework on client | Phase 3 — Vitest + React Testing Library |

> ✅ **Gap corrigido em 2026-07-21:** `client/src/api/http.test.ts` mockava `./auth` com as
> funções antigas (`getKey`/`loginTenant`/`storeToken`/`clearKey`), mas `api/http.ts` já tinha
> sido refactorizado para delegar a lógica de obtenção/renovação de token a `ensureChatToken`
> (ver fix de sessão admin, 2026-07-21) — 8/29 testes falhavam. Suite reescrita para mockar
> `ensureChatToken` directamente e cobrir também o `ADMIN_SESSION_EXPIRED_EVENT` (sem cobertura
> anterior). Estado actual: `client/` — 2 ficheiros, 33 testes, 0 falhas.

## Automatic waitlist promotion

Run the focused tests from the repository root:

```bash
npm --prefix server test -- tests/waitlist-automatic.service.test.ts tests/waitlist.repository.test.ts tests/agenda.tool.test.ts tests/appointment.repository.test.ts tests/professional-absence.service.test.ts tests/waitlist.route.test.ts
```

The Vitest run should exit with code `0`. These files cover: the 15-minute non-reserving offer
and rotation/recovery; source-attempt exclusion and atomic refusal/expiry updates; exact chat
commands and slot revalidation on acceptance; durable promotion intent in the cancellation
update; the professional-absence exception; and exposure of `humanFollowUpRequired` through the
waitlist API. Google Calendar's retry/sync behavior has separate coverage in
`server/tests/integration/professional-calendar.integration.test.ts`; it is intentionally
best-effort and must not be used as a precondition for waitlist success.

For the complete server suite:

```bash
npm --prefix server test
```

See [FEATURES.md](FEATURES.md#f32--promoção-automática-da-lista-de-espera-2026-12-15) for the
confirmed product behavior and [ARCHITECTURE.md](ARCHITECTURE.md#automatic-waitlist-promotion)
for the state flow and concurrency guarantees.
