# Features — Inventário Completo

## Estado do sistema (actualizado 2026-12-15)

**Stack:** Node.js 20 + TypeScript + Express + MongoDB + React 18 + Vite
**Testes:** ver contagem actual em [project-context.md](project-context.md) (fonte canónica)
**TypeScript:** 0 erros (server + client)
**Produção:** `demo.quantumtechwld.com` (HostGator VPS)

---

## Features implementadas

### F1 — Multi-tenant Engine
| Componente | Ficheiro | Estado |
|---|---|---|
| Config loader com cache em memória | `services/tenant.service.ts` | ✅ |
| Isolamento por namespace RAG | `repositories/chunk.repository.ts` | ✅ |
| Isolamento de dados por tenantSlug | Todos os models MongoDB | ✅ |
| Zero code changes para novo tenant | `configs/<slug>/config.json` | ✅ |

### F2 — Chat com RAG
| Componente | Ficheiro | Estado |
|---|---|---|
| Streaming SSE via OpenAI | `services/llm.service.ts` | ✅ |
| RAG pipeline (embed + busca) | `services/rag.service.ts` | ✅ |
| Busca local por coseno (dev) | `repositories/chunk.repository.ts` | ✅ |
| Atlas Vector Search (produção) | `repositories/chunk.repository.ts` | ✅ |
| Histórico de sessão persistido | `repositories/session.repository.ts` | ✅ |
| Compressão de histórico (memory) | `services/memory.service.ts` | ✅ |

### F3 — Agent Router
| Componente | Ficheiro | Estado |
|---|---|---|
| Classificação de intent via LLM | `agents/triage.agent.ts` | ✅ |
| Agente FAQ (informativo) | `agents/faq.agent.ts` | ✅ |
| Agente Scheduling (com tools) | `agents/scheduling.agent.ts` | ✅ |
| Agente Complaint | `agents/complaint.agent.ts` | ✅ |
| Escalation para staff | `services/escalation.service.ts` | ✅ |
| Overlays de specialist por intent | `config.json → specialistOverlays` | ✅ |

### F4 — Agenda Tool
| Capacidade | Ferramenta | Estado |
|---|---|---|
| Buscar disponibilidade (slots) | `buscar_disponibilidade` | ✅ |
| Reservar consulta | `reservar_consulta` | ✅ |
| Cancelar por ID | `cancelar_consulta` | ✅ |
| Cancelar por paciente+data+hora | `cancelar_consulta` | ✅ |
| Consultar histórico do paciente | `consultar_minhas_consultas` | ✅ |
| Verificar identidade por OTP (Twilio Verify / SMS) | `enviar_otp` + `verificar_otp` | ✅ |
| Horários disponíveis ao sábado (09:00–13:30) | `buscar_disponibilidade` | ✅ |
| Slots de segunda a sábado com cálculo correcto de datas | `buscar_disponibilidade` | ✅ |
| Campo de unidade clínica | `reservar_consulta.unidade` | ✅ |
| Aviso de consulta duplicada | resposta `aviso_consulta_existente` | ✅ |
| Consultar entradas activas na fila de espera | `consultar_minha_fila` | ✅ |
| Cancelar entrada na fila de espera por `filaId` | `cancelar_fila` | ✅ |
| Listar unidades com profissionais activos por especialidade | `listar_opcoes_agenda` | ✅ |
| Calcular data a partir de expressão textual ("dia 20", "20/07", "20 de julho") | `calcular_data` | ✅ |

### F5 — No-Show Risk
| Componente | Ficheiro | Estado |
|---|---|---|
| Score de risco calculado antes da reserva | `services/noshow.service.ts` | ✅ |
| `noShowScore`, `noShowRisk`, `noShowFactors` persistidos | `models/appointment.model.ts` | ✅ |
| Badge Risco Alto/Médio no Admin | `pages/AdminPage.tsx` | ✅ |
| Tooltip com factores no Admin | `pages/AdminPage.tsx` | ✅ |

### F6 — RBAC (Auth)
| Componente | Ficheiro | Estado |
|---|---|---|
| JWT access (15m) + refresh (7d) | `services/auth.service.ts` | ✅ |
| `POST /api/auth/public-token/:tenant` para tenants com `publicChat=true` | `routes/auth.route.ts` | ✅ |
| `roleSecretHashes` por papel | `config.json` + `auth.service.ts` | ✅ |
| `authenticate` middleware | `middleware/authenticate.ts` | ✅ |
| `requireRole` middleware | `middleware/require-role.ts` | ✅ |
| Login gate no AdminPage | `pages/AdminPage.tsx` | ✅ |
| Auto-login com `?key=` no ChatPage | `pages/ChatPage.tsx` | ✅ |
| Token armazenado em sessionStorage | `api/auth.ts` | ✅ |
| `apiFetch` com header Auth automático | `api/http.ts` | ✅ |
| Role preservado no refresh token | `services/auth.service.ts` | ✅ |
| Tenants sem `secretHash` bloqueados em produção (HTTP 503) | `middleware/authenticate.ts` | ✅ |
| Token público limitado a `scope: public_chat` | `middleware/authenticate.ts` + `services/auth.service.ts` | ✅ |

### F7 — Feedback Loop (completo)
| Componente | Ficheiro | Estado |
|---|---|---|
| Botões 👍/👎 no chat | `pages/ChatPage.tsx` | ✅ |
| `POST /feedback/:tenant` público | `routes/feedback.route.ts` | ✅ |
| Binding `actorKey/sessionId` para impedir reuse cross-actor | `routes/feedback.route.ts` + `repositories/session.repository.ts` | ✅ |
| `GET /feedback/:tenant` (admin) | `routes/feedback.route.ts` | ✅ |
| Marcar gap de conhecimento | `PATCH /feedback/:tenant/:id/gap` | ✅ |
| Aba Feedback no Admin | `pages/AdminPage.tsx` | ✅ |
| Filtro "só gaps" | `pages/AdminPage.tsx` | ✅ |
| `source` nos chunks do `RagContext` | `services/rag.service.ts` | ✅ |
| Header `X-Rag-Sources` no stream SSE | `routes/chat.route.ts` | ✅ |
| `ragChunks` capturados e enviados no feedback | `pages/ChatPage.tsx` + `api/chat.ts` | ✅ |
| Exibição de fontes RAG por item no Admin | `pages/AdminPage.tsx` | ✅ |
| Gap → criação automática de draft chunk com título e preview | `routes/feedback.route.ts` | ✅ |
| Draft de gap aparece em `/knowledge/:tenant/docs/drafts` | `routes/knowledge.route.ts` | ✅ |
| Preview do conteúdo no card de rascunho | `pages/AdminPage.tsx` | ✅ |
| Guarda `looksLikeDataInput` relaxada — só descarta (204) telefone/data/hora ou texto sem letras; texto curto legítimo ("sim", "ok", "obrigado") já não é silenciosamente perdido (2026-07-22) | `routes/feedback.route.ts` | ✅ |

### F8 — Tabela de Preços
| Componente | Ficheiro | Estado |
|---|---|---|
| Modelo + repositório | `models/price-table.model.ts` | ✅ |
| `GET/PUT /knowledge/:tenant/prices` | `routes/knowledge.route.ts` | ✅ |
| Re-ingestão RAG automática ao guardar | `routes/knowledge.route.ts` | ✅ |
| Formato markdown enriquecido | `buildPriceMarkdown()` | ✅ |
| Formulário tabular no Admin | `pages/AdminPage.tsx` | ✅ |
| Fix de foco (chave estável por linha) | `pages/AdminPage.tsx` | ✅ |

### F9 — Ingestão e Gestão de Documentos via Admin
| Componente | Ficheiro | Estado |
|---|---|---|
| `status: draft\|published` nos chunks | `models/chunk.model.ts` | ✅ |
| Audit log append-only | `models/audit-log.model.ts` | ✅ |
| Content scanner (12 padrões + normalização Unicode) | `core/content-scanner.ts` | ✅ |
| `POST /knowledge/:tenant/docs` (aceita `replaceSource?`) | `routes/knowledge.route.ts` | ✅ |
| `GET /knowledge/:tenant/docs/drafts` | `routes/knowledge.route.ts` | ✅ |
| `GET /knowledge/:tenant/docs/sources` — fontes publicadas | `routes/knowledge.route.ts` | ✅ |
| `findPublishedSources()` — agrega fontes activas | `repositories/chunk.repository.ts` | ✅ |
| Aprovar/Rejeitar draft (swap atómico: apaga antigos + publica novos) | `routes/knowledge.route.ts` | ✅ |
| Preview de chunks por query | `routes/knowledge.route.ts` | ✅ |
| Sub-tab Rascunhos no Admin | `pages/AdminPage.tsx` | ✅ |
| Sub-tab Fontes Activas no Admin (substituição source-based) | `pages/AdminPage.tsx` | ✅ |

### F10 — Admin Dashboard
| Funcionalidade | Estado |
|---|---|
| Tabela de consultas com filtro De/Até e status | ✅ |
| Colunas Profissional (especialidade + médico) e Unidade na tabela de consultas | ✅ |
| Badge de risco no-show com tooltip | ✅ |
| Alterar status de consulta | ✅ |
| Fila de espera | ✅ |
| Analytics (sessões, consultas, waitlist) | ✅ |
| Aba Feedback com marcação de gaps | ✅ |
| Base de Conhecimento — Fontes Activas com substituição | ✅ |
| Aba Base de Conhecimento (preços + docs) | ✅ |

### F11 — Unidades Clínicas
| Componente | Estado |
|---|---|
| Documento `unidades.md` no RAG | ✅ |
| Campo `unidade` em `reservar_consulta` | ✅ |
| Campo `unidade` persistido em Appointment | ✅ |
| Overlay scheduling com lista de unidades e moradas | ✅ |
| LLM apresenta unidades antes de marcar | ✅ |
| LLM confirma morada após escolha | ✅ |

### F12 — Segurança e Deploy
| Componente | Estado |
|---|---|
| Helmet.js + CORS + rate limiting | ✅ |
| Nginx como origem canónica dos headers de browser no edge; CSP mantida na app Node | ✅ |
| Fail2ban (4 jails) | ✅ |
| SSH key-only + porta não-standard | ✅ |
| TLS 1.3 + HSTS preload | ✅ |
| Backup MongoDB diário (cron 3h, 7 dias) | ✅ |
| pm2-health com alertas email | ✅ |
| npm audit no build (bloqueia HIGH — server e client) | ✅ |
| SO actualizado (0 security updates pendentes) | ✅ |
| Content scanner — 12 padrões + normalização Unicode (anti-bypass) | ✅ |
| `role:'system'` bloqueado no ChatBodySchema | ✅ |
| Scan de injection em mensagens do chat (SEC-004) | ✅ |
| Scan de injection em feedback gap→RAG (SEC-007) | ✅ |
| JWT secrets obrigatórios sem default (fail-fast em produção) | ✅ |
| Role preservado no refresh token | ✅ |
| Tenants sem `secretHash` bloqueados em produção (HTTP 503) | ✅ |
| Public chat com `scope: public_chat` e sem equivalência a `tenant_editor` | ✅ |
| Binding `actorKey/sessionId` em chat e feedback | ✅ |
| `authLimiter`: 5 req / 15min (anti-brute-force) | ✅ |
| `/health` com rate limit | ✅ |
| Mensagens de erro auth normalizadas (anti-enumeração) | ✅ |
| Audit log GDPR com actor real | ✅ |
| `X-Rag-Sources` sanitizado (ASCII printable, max 100 chars) | ✅ |
| `server_tokens off` no Nginx (versão não exposta) | ✅ |

### F13 — OTP Identity Verification
| Componente | Ficheiro | Estado |
|---|---|---|
| `enviar_otp` tool — envia código por SMS (Twilio Verify) | `tools/agenda.tool.ts` | ✅ |
| `verificar_otp` tool — valida código e marca sessão como verificada | `tools/agenda.tool.ts` | ✅ |
| `otp.service.ts` — Twilio Verify API + bypass dev (`OTP_ENABLED=false`) | `services/otp.service.ts` | ✅ |
| Estado de verificação por sessão (in-memory, TTL 30 min) | `services/otp.service.ts` | ✅ |
| `sessionId` propagado por toda a cadeia de agentes | `shared/types.ts` + agentes | ✅ |
| Canal: SMS (não WhatsApp — compatível com todos os telemóveis) | `env: TWILIO_SMS_FROM` | ✅ |

### F14 — Cross-Session Memory (Perfis de Paciente)
| Componente | Ficheiro | Estado |
|---|---|---|
| `PatientProfileModel` — TTL 2 anos de inactividade (GDPR) | `models/patient-profile.model.ts` | ✅ |
| `getPatientProfile` / `upsertPatientProfile` / `deletePatientProfile` | `repositories/patient-profile.repository.ts` | ✅ |
| Perfil carregado após OTP verificado em `consultar_minhas_consultas` | `tools/agenda.tool.ts` | ✅ |
| Perfil actualizado após `reservar_consulta` (fire-and-forget) | `tools/agenda.tool.ts` | ✅ |
| Overlay: saudar utente recorrente + sugerir unidade habitual | `configs/<slug>/config.json` | ✅ |
| Listagem de perfis no Admin (telefone mascarado) | `routes/admin.route.ts` + `AdminPage.tsx` | ✅ |

### F15 — GDPR Compliance
| Componente | Ficheiro | Estado |
|---|---|---|
| TTL automático nas sessões (90 dias) | `models/session.model.ts` | ✅ |
| TTL automático nos perfis (2 anos inactividade) | `models/patient-profile.model.ts` | ✅ |
| `DELETE /admin/:tenant/gdpr/:telefone` — apaga todos os dados por telefone | `routes/admin.route.ts` | ✅ |
| Botão "Apagar dados" no Admin com confirmação e audit log | `pages/AdminPage.tsx` | ✅ |
| `delete-pii.mjs` sistemático (Appointments + Profiles + Waitlist + Feedback + Sessões) | `delete-pii.mjs` | ✅ |

### F16 — Notificações SMS
| Componente | Ficheiro | Estado |
|---|---|---|
| `sendSms` via Twilio (confirmação de marcação) | `services/notification.service.ts` | ✅ |
| `sendReminderNotification` (lembrete dia anterior — template separado) | `services/notification.service.ts` | ✅ |
| Notificação de vaga em lista de espera via SMS | `services/notification.service.ts` | ✅ |
| `TWILIO_SMS_FROM` env var (número E.164) | `env.ts` | ✅ |
| Bypass em dev (`NOTIFICATIONS_ENABLED=false`) | `env.ts` | ✅ |
| Templates configuráveis por tenant (`appointmentConfirmed`, `appointmentReminder`) | `shared/types.ts` | ✅ |
| Twilio conta paga, geo permissions Portugal activadas | VPS `.env` | ✅ |

### F17 — UX Chat
| Componente | Ficheiro | Estado |
|---|---|---|
| Auto-foco no campo de texto ao abrir o chat | `pages/ChatPage.tsx` | ✅ |
| Cursor regressar automaticamente após cada resposta (streaming end) | `pages/ChatPage.tsx` | ✅ |
| Cursor regressar ao clicar em área de mensagens | `pages/ChatPage.tsx` | ✅ |

### F18 — RAG — Gap-Feedback Source-Linked Invalidation
| Componente | Ficheiro | Estado |
|---|---|---|
| Gap chunks armazenam APENAS a pergunta (não a resposta do LLM) | `routes/feedback.route.ts` | ✅ |
| `metadata.relatedSource` — liga gap à fonte mais similar no momento de criação | `routes/feedback.route.ts` | ✅ |
| `deleteGapsByRelatedSource(namespace, source)` — apaga só gaps da fonte alterada | `repositories/chunk.repository.ts` | ✅ |
| Aprovação de rascunho invalida APENAS gaps com `relatedSource` igual | `routes/knowledge.route.ts` | ✅ |
| Actualização de preços invalida APENAS gaps de `tabela-precos` | `routes/knowledge.route.ts` | ✅ |
| Padrão LlamaIndex/LangChain parent-doc (source-linked, não nuclear) | Arquitectura | ✅ |

### F19 — OTP Gate obrigatório para marcação
| Componente | Ficheiro | Estado |
|---|---|---|
| Gate OTP em `reservar_consulta` (quando `OTP_ENABLED=true`) | `tools/agenda.tool.ts` | ✅ |
| Fallback de sessão: usa telefone verificado quando LLM omite | `tools/agenda.tool.ts` | ✅ |
| Anti-loop: `enviar_otp` retorna `already_verified` se sessão já autenticada | `tools/agenda.tool.ts` | ✅ |
| `OTP_ENABLED=true` em produção | VPS `.env` | ✅ |
| 6 testes automatizados para o gate OTP (incluindo anti-loop) | `tests/agenda.tool.test.ts` | ✅ |

### F20 — i18n Completo (react-i18next) ✅ COMPLETO (2026-07-13)
- `i18n.ts` inicialização module-level + guard HMR
- `locales/pt.json` + `locales/en.json` — ~80 chaves (admin tabs, botões, labels, mensagens)
- `useTenantLocale(tenant)` — hook que lê `config.ui.locale` e muda língua da UI
- `AdminPage.tsx` e `ChatPage.tsx` completamente traduzidos via `t()` + `<Trans>`
- `i18next.d.ts` — TypeScript safety nas chaves de tradução
- Activar: `configs/<slug>/config.json → "ui": { "locale": "en-GB" }`

### F21 — Language Lock RAG (Consistência Multilíngue) ✅ COMPLETO (2026-07-13)
- `language.service.ts` — `detectSessionLanguage(messages[])` com votação ponderada (last=3x)
- `buildLanguageLock()` — instrução EN injectada APÓS contexto RAG (não no system prompt)
- `franc-min` — detecção de língua offline, 0ms latência adicional
- `topK: 5` — elimina 85% do contexto PT injectado (era 29 chunks = corpus completo)
- 72 testes cobrindo 9 vulnerabilidades identificadas (mensagens curtas, typos, terminologia médica)
- Taxa de consistência multilíngue: ~95-97%
- `phoneCountryCode` — OTP responde no country code correcto por tenant

### F22 — Gestão de Ofertas e Provisionamento Básico (implementação local)
| Componente | Ficheiro | Estado |
|---|---|---|
| `GET /knowledge/:tenant/catalog/specialties` — lista especialidades do catálogo | `routes/knowledge.route.ts` | ✅ |
| `PATCH /knowledge/:tenant/catalog/specialties/:id` — activa/desactiva + resincroniza RAG | `routes/knowledge.route.ts` | ✅ |
| Sub-tab "Catálogo — Especialidades" no Admin (toggle activo/inactivo) | `pages/AdminPage.tsx` | ✅ |
| `GET/POST/PATCH /knowledge/:tenant/catalog/offers` — gestão de ofertas existentes no catálogo | `routes/knowledge.route.ts` | ✅ local |
| Painel Admin de ofertas, preços e estado activo | `pages/admin/CatalogOffersPanel.tsx` | ✅ local |
| Formatação de preço por `payment.currency` e `ui.locale` do tenant | `operational-catalog.service.ts` + `agenda.tool.ts` | ✅ local |
| `npm run tenant:provision` — cria config em filesystem e catálogo MongoDB vazio | `scripts/provision-tenant.ts` | ✅ local |
| Disponível em produção | — | ❌ Não implantado |
| Criar unidades, especialidades, profissionais, serviços, conteúdo RAG e credenciais no onboarding | — | ❌ Não incluído; continua manual/pendente |

### F23 — Widget Embutível para Sites Externos ("Opção C", 2026-07-20)
| Componente | Ficheiro | Estado |
|---|---|---|
| Entry point + lógica do widget (Shadow DOM) | `client/widget/widget.ts` | ✅ |
| Build separado (`npm run build:widget` → `client/dist-widget/widget.js`) | `vite.widget.config.ts` | ✅ |
| Validação de origem (`allowedOrigins`) | `server/src/middleware/verify-origin.ts` | ✅ |
| SRI hashes + fix de reverse-tabnabbing no snippet de embed | `docs/WIDGET-INTEGRATION.html` | ✅ |
| Contrato 403 `sessionId não pertence ao actor` (drop + retry) | `client/widget/api.ts` | ✅ |

> ⚠️ `client/dist` (build principal, `npm run build`) e `client/dist-widget/widget.js` (build do
> widget, `npm run build:widget`) são **artefactos completamente separados** — um deploy de um
> nunca actualiza o outro. Ver `AGENTS.md` (Incidente 3).

### F24 — SEC-018: Exfiltração via URL/Imagem em Conteúdo RAG (2026-07-20)
| Componente | Ficheiro | Estado |
|---|---|---|
| Detecção de imagem markdown com URL remota | `core/content-scanner.ts` | ✅ |
| Detecção de instrução de engenharia social ("clique aqui") | `core/content-scanner.ts` | ✅ |
| Detecção de encurtadores de URL conhecidos | `core/content-scanner.ts` | ✅ |
| Scan activo no contexto RAG antes de injectar no prompt do LLM | `core/content-scanner.ts` | ✅ |

Ver `docs/SECURITY.md` para os 16 padrões completos.

### F25 — Latência de Chat e Fix do Guard de Feedback (2026-07-22)
| Componente | Ficheiro | Estado |
|---|---|---|
| Prefetch do token JWT no widget em paralelo com `fetchTenantUi` (esconde round-trip antes do 1º envio) | `client/widget/api.ts` (`prefetchToken`) + `client/widget/widget.ts` | ✅ |
| `config.agent.triageModel` — split de modelo para a chamada de triagem, reduz consumo de TPM OpenAI sem afectar qualidade da resposta do especialista | `shared/types.ts` + `server/src/services/tenant.service.ts` + `agents/triage.agent.ts` | ✅ |
| `triageModel: "gpt-4o-mini"` activo em produção para `cmp` (que usa `gpt-4o` no `llm.model`) | `configs/cmp/config.json` (VPS) | ✅ |
| Fix do guard `looksLikeDataInput` em `POST /feedback/:tenant` — deixou de descartar respostas curtas legítimas | `routes/feedback.route.ts` | ✅ |

**Contexto:** investigação de produção (Mongo + logs) confirmou feedback do widget a retornar `204` sem gravar documento — rastreado até este guard, cuja condição genérica `length < 10` rejeitava qualquer texto curto, mesmo com letras reais. Ver [project-context.md](project-context.md) para detalhes do diagnóstico e `AGENTS.md`/`memories/repo/demo-engine-roadmap.md` para o histórico completo da investigação.

### F26 — Fix de Sessão Expirada no Admin (2026-07-21)
| Componente | Ficheiro | Estado |
|---|---|---|
| Evento `admin-session-expired` disparado no 401 de scope admin | `client/src/api/http.ts` | ✅ |
| Listener em `AdminGate` repõe `loggedIn=false` + aviso de sessão expirada | `client/src/pages/AdminPage.tsx` | ✅ |

> Ver `AGENTS.md` (Incidente 3) — o deploy deste fix expôs o bug do `scp -r dist` aninhado.

### F27 — Persistência de Sessão Admin via Refresh Token Silencioso (2026-07-25)
| Componente | Ficheiro | Estado |
|---|---|---|
| `refreshAdminSession()` — troca o refresh token guardado por um par novo via `POST /api/auth/refresh` (com deduplicação de chamadas concorrentes) | `client/src/api/auth.ts` | ✅ |
| `storeRefreshToken()` / `clearRefreshToken()` — persistência em `sessionStorage` sob `jwt_refresh_admin_<tenant>` | `client/src/api/auth.ts` | ✅ |
| `revokeAdminSession()` — revoga o refresh token no servidor (`POST /api/auth/logout`, best-effort) no logout explícito | `client/src/api/auth.ts` | ✅ |
| No 401 de scope `admin`, tenta `refreshAdminSession` e reenvia o pedido antes de emitir `admin-session-expired` | `client/src/api/http.ts` | ✅ |
| Login OTP guarda o `refreshToken` recebido; logout revoga a sessão no servidor | `client/src/pages/AdminPage.tsx` | ✅ |

**Contexto:** o mecanismo de refresh token (rotação, TTL 7 dias) já existia por completo no servidor
(`services/auth.service.ts`, `POST /api/auth/refresh`, `POST /api/auth/logout`) mas nunca tinha sido
ligado ao cliente Admin — o access token de 15 min expirava e forçava sempre um novo login completo
(via F26 acima). Esta feature liga o fluxo já existente: a sessão do Admin agora sobrevive
silenciosamente à expiração do access token, só voltando ao ecrã de login quando o refresh token
de 7 dias também expira ou é revogado. Nenhuma alteração no servidor foi necessária. 20 novos
testes unitários (`client/src/api/auth.test.ts`, `client/src/api/http.test.ts`).

### F28 — Injecção Determinística de Preço + Vocabulário Alargado (2026-07-25)
| Componente | Ficheiro | Estado |
|---|---|---|
| `withPriceContext()` — injecta deterministicamente o chunk de `config.rag.priceSource` quando há intenção de preço, independente do ranking de similaridade | `server/src/routes/chat.route.ts` | ✅ |
| `CONSULTATION_WORD_REGEX` alargado para `/consulta\|sess[aã]o\|avalia[cç][aã]o/i` | `server/src/routes/chat.route.ts` | ✅ |
| `dropConflictingPriceChunks` já não exige que o preço estivesse entre os chunks recuperados por similaridade para remover `€` conflituantes de outras fontes | `server/src/routes/chat.route.ts` | ✅ |

**Contexto:** bug reportado — o preço da Psicologia Clínica (70€, existente em `PriceTableModel`)
não surgia numa pergunta de seguimento ("qual o valor e como funciona a sessão") apesar de o LLM
saber do assunto via histórico conversacional. Causa-raiz: 4 factores combinados — `topK:5`
(ADR-004, mitigação de mistura de idiomas reaproveitada globalmente), busca vectorial sem
reformulação de query conversacional, ausência de injecção determinística para o chunk de preços
(assimetria face ao catálogo de especialidades) e `CONSULTATION_WORD_REGEX` só reconhecendo
"consulta" (Psicologia usa "sessão"). 3 testes novos em `server/tests/chat.route.test.ts`. Deploy
em produção concluído no mesmo dia. Restante (query rewriting, desacoplar `topK`, hybrid
search/reranking, RAG eval) mapeado como plano pendente em
`/memories/repo/demo-engine-roadmap.md`. Ver [project-context.md](project-context.md).

---

### F29 — Módulo de Pagamento — Sprint 1 (2026-07-29)

| Componente | Ficheiro | Estado |
|---|---|---|
| `TenantPaymentConfig` em `shared/types.ts` | `shared/types.ts` | ✅ |
| `PaymentProviderAdapter` interface (PSP-agnóstica) | `services/payment/provider.interface.ts` | ✅ |
| `StripeAdapter` — MB WAY, Multibanco (PT), Pix (BR), Cartão (global) | `services/payment/stripe.adapter.ts` | ✅ |
| Payment registry com lazy init (sem crash se secrets não configurados) | `services/payment/registry.ts` | ✅ |
| `payment.service.ts` — checkout, webhook, refund, cancel, expiry | `services/payment/payment.service.ts` | ✅ |
| `PaymentModel` com `PaymentStatus` completo (8 estados) | `models/payment.model.ts` | ✅ |
| `appointment.model.ts` — status `pending_payment` + índice renomeado (GAP-26) | `models/appointment.model.ts` | ✅ |
| Confirmação explícita da proposta cria appointment como `pending_payment` + retorna checkout | `tools/agenda.tool.ts` | ✅ |
| `cancelar_consulta` check-before-cancel com mensagem específica por estado | `tools/agenda.tool.ts` | ✅ |
| `llm.service.ts` — guardrail `paymentPending` (anti-alucinação) | `services/llm.service.ts` | ✅ |
| Rate limiter dedicado para webhook (`paymentWebhookLimiter`) | `app.ts` | ✅ |
| Routers separados: webhook (sem auth) e admin (com auth) | `routes/payment.route.ts` + `app.ts` | ✅ |
| Script PM2 cron `expire-payments.ts` (a cada 5 min) | `scripts/expire-payments.ts` | ✅ |
| Novo processo PM2 `demo-engine-payment-expiry` | `deploy/ecosystem.config.cjs` | ✅ |
| 13 integration tests do ciclo completo | `tests/integration/payment-cycle.integration.test.ts` | ✅ |

**Feature off por defeito** — activada por tenant via `config.payment.enabled = true`. Nenhum tenant activo actualmente. Sprint 2 pendente: Admin UI de pagamentos, `consultar_minhas_consultas` com `pending_payment`, activação do tenant `cmp`.

### F30 — Conversação WhatsApp por texto e áudio (2026-12-14)

**Estado:** o código suporta conversação WhatsApp por texto e áudio. O processamento de áudio
está **desactivado por defeito** e só é activado com `WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED=true`;
o webhook WhatsApp tem ainda a configuração independente `WHATSAPP_ENABLED` (também `false` por
defeito). A presença do código não significa activação em produção.

| Capacidade / limite | Comportamento |
|---|---|
| Conversação por texto | Mensagens WhatsApp seguem o pipeline conversacional do tenant. |
| Áudio recebido | Um áudio por mensagem; MIME permitido: `audio/ogg`, `audio/mpeg`, `audio/mp4`, `audio/wav` ou `audio/webm`. |
| Tamanho | Máximo de **5.000.000 bytes** por áudio. |
| Transcrição | Só quando `WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED=true`: o áudio é enviado ao Whisper; quando a mensagem também contém texto, ambos são combinados como um único turno textual do utilizador. |
| Download protegido | Aceita apenas um redirect HTTP **307**, para os hosts exactos `media.twiliocdn.com` ou `s3-external-1.amazonaws.com`; o header `Authorization` é removido no redirect. Timeout total: **10 segundos**. |
| Concorrência | Até **4** processamentos de áudio simultâneos; não há fila. Uma operação acima do limite falha imediatamente. |
| Idempotência | Deduplicação pela combinação de tenant e `MessageSid`, com TTL de **7 dias**. |
| Fallback | Se o áudio não puder ser processado, pedir ao utilizador que envie a mensagem por texto; não inventar uma transcrição. |
| Armazenamento | Os bytes do áudio não são persistidos localmente. A transcrição, combinada com o texto quando aplicável, é conteúdo textual da conversa e pode ser guardada no histórico de sessão existente. |

**Confiabilidade (trade-off aprovado):** o receipt de idempotência é gravado antes do ACK, mas o
trabalho é agendado em `setImmediate`, sem outbox ou worker durável. Se o processo cair após o ACK,
uma redelivery será deduplicada e a mensagem pode ficar sem processamento até o receipt expirar
(7 dias). O fluxo é best-effort, não exactly-once nem durável; recuperação automática está fora do
escopo actual.

**Privacidade e revisão:** áudio e transcrição podem conter dados pessoais e, dependendo do
conteúdo, dados de saúde. A implementação técnica não determina a base legal nem comprova que
o texto apresentado ou o mecanismo de consentimento são legalmente suficientes ou conformes.
Essa avaliação e a decisão de activação pertencem ao responsável pelo tratamento.

Ver [ADR-014](adr/014-whatsapp-audio-processing.md) para a decisão, alternativas e trade-offs.

---

### F31 — Handoff humano leve no Admin (P1 item 6 — piloto WhatsApp)

**Estado:** implementado na branch `feat/whatsapp-audio`; não activado em produção.

| Capacidade | Comportamento |
|---|---|
| Canal do piloto | Apenas WhatsApp; sem CometChat, Twilio Conversations ou chat web. |
| Aba Atendimentos | Master-detail por tenant, com filtros Bot, Aguardando humano, Humano ativo e Todos. |
| Resumo | Intenção, dados recolhidos e motivo do transbordo persistidos de forma determinística, sem chamada LLM adicional. |
| Pausa/retoma | `Assumir atendimento` pausa o bot por TTL atómico de 8 horas; `Retomar Bot` reabre o processamento automático. |
| Mensagens durante pausa | São persistidas no histórico, mas não geram resposta do bot. |
| Áudio | A transcrição é mantida no histórico e identificada visualmente como “Áudio transcrito”. |
| Envio da recepção | Usa o número oficial do tenant através de uma variável de ambiente referenciada no `config.json`; texto vazio ou demasiado longo é rejeitado/segmentado. |
| Segurança | `tenant_editor` ou superior, isolamento por `tenantSlug + sessionId`, auditoria de assumir/retomar/enviar e bloqueio externo quando `WHATSAPP_ENABLED=false`. |
| Falha Twilio | Erro é devolvido à recepção; a mensagem não é gravada como entregue. |

O piloto não constitui activação de tenant nem configuração de credenciais reais. Ver a nota de
escopo piloto no [ADR-013](adr/013-human-handoff-twilio-conversations.md#nota-de-escopo-do-piloto-p1-item-6).

---

### F31 — Proposta de marcação com confirmação explícita (P1 item 2, 2026-12-15)

`reservar_consulta` valida os dados e a disponibilidade, mas grava primeiro uma **proposta**,
não uma consulta. A consulta só é persistida após confirmação explícita. O fluxo aplica-se ao
chat de pacientes na web (incluindo o widget) e à confirmação textual WhatsApp suportada; a
criação manual de consultas no Admin está excluída.

| Capacidade | Comportamento |
|---|---|
| Vínculo e isolamento | Cada proposta é limitada por `tenantSlug`, `sessionId`, `actorKey` e canal (`web` ou `whatsapp`). |
| Consentimento | A API verifica o consentimento registado no servidor antes de propor, confirmar ou invalidar; não confia apenas no estado visual do cliente. |
| Confirmação | A resposta textual tem de ser uma afirmação inequívoca do turno actual; perguntas, negações, ressalvas ou alterações não confirmam. Na web/widget, o cartão de proposta também disponibiliza acções explícitas para confirmar ou alterar. |
| Expiração | A proposta pendente expira em **10 minutos**. |
| Alterações | Uma nova proposta/informação de marcação invalida a proposta pendente anterior; uma nova mensagem que não seja confirmação também a invalida. |
| Revalidação | No momento da confirmação, o servidor volta a validar a oferta do catálogo e o slot; se já não estiver disponível, não cria a consulta. |
| Idempotência | Claims atómicos e recuperação do resultado evitam criar duplicados em confirmações concorrentes ou repetidas. Isto não é uma garantia de entrega SMS exactly-once. |
| UI web/widget | O cartão apresenta o resumo e validade da proposta, com acções de confirmar ou alterar. |
| WhatsApp | Proposta e confirmação são tratadas no fluxo textual quando o canal está configurado; a confirmação tem de ser uma resposta textual inequívoca. |

O consentimento guardado no servidor é um controlo técnico do fluxo. Não se afirma que o texto
de consentimento ou a base legal sejam juridicamente suficientes ou conformes. O protocolo
também não se aplica à criação manual de consultas no Admin.

**Estado de aprovação: EM APROVAÇÃO.** O texto aprovado do aviso e a base legal para tratar
dados de especialidade/saúde ainda não foram fornecidos. A implementação prossegue; enquanto a
aprovação estiver pendente, não afirmar conformidade ou clearance legal/security.

Ver [ARCHITECTURE.md](ARCHITECTURE.md) para o modelo e as rotas, e
[RUNTIME-FLOWS.md](RUNTIME-FLOWS.md) para a sequência em runtime.

---

### F32 — Promoção automática da lista de espera (2026-12-15)

Uma vaga libertada por um cancelamento elegível é oferecida por SMS ao próximo paciente
compatível. A oferta dura **15 minutos**, mas não reserva a vaga: outra marcação pode ocupá-la
antes de o paciente aceitar.

| Etapa / condição | Comportamento confirmado |
|---|---|
| Oferta | A atribuição é FIFO entre pacientes elegíveis; o SMS contém um código de 8 dígitos e validade de 15 minutos. A vaga continua disponível para outras marcações até haver uma reserva efectiva. |
| Aceite ou recusa no chat | O turno inteiro tem de ser `ACEITAR <código>` ou `RECUSAR <código>` (o código recebido por SMS, sem texto adicional). O modelo não aceita uma paráfrase, uma negação ou uma frase que apenas contenha o comando. |
| Aceite | O servidor reivindica o código uma única vez, revalida o slot, a ausência profissional e a oferta activa, e só então cria a consulta. O índice único de slots reserváveis é a última guarda atómica contra duas reservas concorrentes. |
| Pagamento | A consulta aceite só começa em `pending_payment` quando `payment.enabled && payment.mandatory`; uma consulta elegível como retorno gratuito continua sem cobrança. |
| Rotação | Após recusa, expiração ou falha confirmada de envio SMS, a promoção tenta o próximo paciente e revalida a vaga. O mesmo paciente não volta a receber a mesma combinação origem/vaga: as tentativas ficam persistidas. Se o SMS tiver resultado ambíguo por interrupção, a oferta activa é recuperada sem reenviar um SMS potencialmente duplicado. |
| Recuperação | A intenção de promoção é persistida atomicamente com o cancelamento. O caminho imediato tenta processá-la; o cron de expiração de pagamentos retoma promoções pendentes/recuperáveis e ofertas expiradas após reinício ou falha. |
| Ausência profissional | Uma ausência torna o profissional indisponível e não liberta uma vaga utilizável para promover a fila existente. As consultas afectadas são canceladas e os próprios pacientes são adicionados à fila, quando existe telefone e dados da oferta. |
| Google Calendar | A sincronização é enfileirada separadamente e é best-effort; falha ou atraso no calendário não bloqueia o cancelamento, a libertação da vaga ou a promoção. |
| Acompanhamento humano | Quando a oferta deixa de poder ser concluída automaticamente, `humanFollowUpRequired` é exposto na API e assinalado na lista de espera do Admin. |

Ver [ARCHITECTURE.md](ARCHITECTURE.md#automatic-waitlist-promotion) para o estado durável
e o diagrama do fluxo, e [TESTING.md](TESTING.md#automatic-waitlist-promotion) para os testes
focados e respectivos comandos.

---

### F33 — Google Calendar por profissional (2026-12-15)

**Estado:** implementado no código; testes focados verdes; **não configurado nem validado em produção**.

Cada profissional pode ligar a sua conta Google no painel admin. A ligação usa OAuth 2.0
Authorization Code + PKCE, scopes `openid email
https://www.googleapis.com/auth/calendar.events` e callback dedicado
`/integrations/google-calendar/callback`. As operações admin são montadas em
`/admin/:tenant/calendar/professionals/:professionalId` para iniciar, consultar e revogar.

| Capacidade / limite | Comportamento |
|---|---|
| Conta | OAuth por profissional; a conta ligada é validada por email verificado |
| Calendário | `primary` da conta autenticada |
| Evento | Título fixo genérico `Consulta` |
| Dados pessoais | Nome/telefone só na descrição se `googleCalendar.includePatientDetailsInDescription: true` no config do tenant; default `false` |
| Sincronização | Worker best-effort a cada 15 segundos; falhas não bloqueiam a marcação |
| Refresh tokens | AES-256-GCM com keyring dedicado configurado por ambiente |
| Estado | Ligado, revogação ou falha são reflectidos no painel admin |

A configuração exige as cinco variáveis `GOOGLE_CALENDAR_*` descritas em
[DEPLOYMENT.md](DEPLOYMENT.md). O keyring aceita várias chaves; na rotação, chaves antigas
devem ser mantidas até o respectivo segredo ser migrado por reautorização ou removido. Não
existe migração automática.

Esta integração não deve ser apresentada como validada ou activa em produção enquanto o
OAuth Google, a URI de callback, o keyring e um fluxo real de profissional não tiverem sido
verificados no ambiente.

## Features em desenvolvimento / backlog

| Feature | Prioridade | Complexidade | Notas |
|---|---|---|---|
| MFA para acesso admin | Alta | Média | TOTP via QR code |
| Atlas Vector Search | Baixa | Baixa | Activar quando base > 1000 chunks |
| Entity Extraction no agent-router (contexto estruturado) | Média | Média | Activar quando gapRate > 20% ou feedback 👎 > 10% |
| Self-Reflection (LLM avalia resposta antes de enviar) | Média | Média | Pré-requisito para Planeamento Dinâmico |
| Dashboard de queries falhadas RAG | Média | Média | Logs já existem |
| Human handoff (escalada para agente humano via CometChat) | Média | Alta | Activar quando escalationRate > 5% |
| Provisionamento completo de tenant (entidades do catálogo + RAG + credenciais + validação operacional) | Média | Alta | O provisionador local cria apenas config e catálogo vazio; ver [TENANTS.md](TENANTS.md#provisionamento-básico-local) |

---

## Decisões de arquitectura (ADRs)

| ADR | Decisão | Racional |
|---|---|---|
| [001](adr/001-mern-stack.md) | Stack MERN (Mongo+Express+React+Node) | Consistência TypeScript full-stack |
| [002](adr/002-mongodb-vector-search.md) | MongoDB para RAG | Unified storage, Atlas Vector Search opcional |
| [003](adr/003-multi-tenant-config.md) | Config por ficheiro JSON | Config-driven sem DB migrations |
| [004](adr/004-multilingual-language-lock.md) | Language Lock multilíngue (franc-min + topK:5 + session voting) | Consistência de língua sem latência adicional |
| [005](adr/005-otp-twilio-verify.md) | OTP via Twilio Verify | Verificação de posse do telefone sem app adicional |
| [006](adr/006-gdpr-ttl-data-minimization.md) | TTL GDPR via índice MongoDB + minimização de dados de saúde | Expiração garantida pelo motor de BD, sem depender de cron aplicativo |
| [007](adr/007-proactive-agent-pm2-cron.md) | Lembretes SMS via PM2 `cron_restart` (não `node-cron`) | Evita corrida entre dois agendadores (Incidente 2) |
| [008](adr/008-operational-catalog-guardrail.md) | Catálogo operacional multi-profissional + guardrail contextual | Fatos operacionais confiáveis sem depender só de RAG |
| [009](adr/009-rag-catalog-knowledge-sources.md) | 6 fontes de conhecimento RAG/Catálogo + fronteira factos vs. narrativo | Separa fatos confirmáveis de conteúdo informativo |
| [010](adr/010-dashboard-architecture.md) | Dashboard admin padrão (Recharts + TanStack Table + sidebar + widgets config-driven) | Extensível engine-level sem reescrever para Next.js |
| [011](adr/011-google-calendar-per-professional.md) | Google Calendar por profissional via OAuth2, sincronização best-effort | Cada profissional usa o calendário que já conhece, sem ponto único de falha |
| [012](adr/012-payment-provider-adapter.md) | Pagamento via Payment Provider Adapter (registry por tenant, multi-PSP, multi-país) | Novo tenant/país custa só um adapter, nunca reescrita do motor; reembolso já modelado sem migração futura |
| [014](adr/014-whatsapp-audio-processing.md) | Processamento efémero de áudio WhatsApp com transcrição e controlos de download | Adiciona entrada por áudio sem persistir ficheiros locais; permanece desligado em produção até decisão e aprovação operacional/legal |
