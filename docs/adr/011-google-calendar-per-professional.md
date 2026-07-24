# ADR-011 — Integração Google Calendar por Profissional (OAuth2)

**Date:** 2026-07-21
**Status:** Accepted

---

## Context

No âmbito do trabalho do dashboard admin (ADR-010), o utilizador pediu para avaliar a
integração do calendário de agendamentos com o Google Calendar. Confirmado explicitamente:
**modelo por profissional** (cada profissional liga a sua própria conta Google), não um
calendário único partilhado pelo tenant.

Investigação confirmou que **não existe hoje nenhuma integração Google/OAuth/calendar** no
código (`server/src/**`). O `IAppointment` (`server/src/models/appointment.model.ts`) já tem
`professionalId`, `date` (string `YYYY-MM-DD`), `time` (string `HH:MM`), `paciente`, `telefone`
— dados suficientes para gerar um evento de calendário, mas sem `duration` explícito (os slots
são gerados a 30 min em `agenda.tool.ts`) nem timezone explícito por marcação (implícito ao
tenant).

O padrão de integração externa já estabelecido no projecto (Twilio, `notification.service.ts`)
é: credenciais via `env.ts`, chamada **best-effort** que nunca bloqueia o fluxo principal de
negócio, falhas apenas logadas (nunca lançadas para o utilizador final).

---

## Decision

### Modelo de dados

Nova colecção MongoDB `GoogleCalendarIntegrationModel`, chave `{tenantSlug, professionalId}`:

```ts
interface IGoogleCalendarIntegration {
  tenantSlug: string
  professionalId: string
  refreshTokenEncrypted: string   // AES-256-GCM, nunca em texto simples
  calendarId: string              // normalmente "primary"
  connectedByEmail: string        // email da conta Google ligada (auditoria/UI)
  scope: string
  connectedAt: Date
  revokedAt?: Date
}
```

### Fluxo OAuth2 (Authorization Code)

1. Admin (role `knowledge_manager`+) abre "Ligar Google Calendar" na ficha do profissional →
   `GET /admin/:tenant/integrations/google-calendar/:professionalId/connect` → redirect para o
   consentimento Google.
2. Callback `GET /admin/:tenant/integrations/google-calendar/callback` troca o `code` por
   tokens, encripta o `refreshToken` (AES-256-GCM, chave via `GOOGLE_TOKEN_ENCRYPTION_KEY`) e
   grava o documento.
3. **Se o profissional nunca ligar a conta, o fluxo de marcação funciona exactamente como hoje**
   — a sincronização é puramente aditiva/opcional, nunca bloqueante.

### Serviço

`server/src/services/google-calendar.service.ts` (novo), usando `googleapis`:
- `createEvent(tenantSlug, professionalId, appointment)` — chamado a partir de
  `agenda.tool.ts` após `createAppointment()`, best-effort (try/catch + log, nunca lança).
- `updateEvent(...)` / `deleteEvent(...)` — chamados a partir de `cancelAppointment()` /
  `updateAppointmentStatus()`.
- Scope mínimo: `https://www.googleapis.com/auth/calendar.events` (nunca `calendar` completo).
- Refresh de access token gerido automaticamente pela lib `googleapis` a partir do
  `refreshToken` guardado.

### Minimização de dados pessoais (GDPR)

Enviar `paciente`/`telefone` para o Google Calendar torna a Google **subprocessador de dados
pessoais** (Art. 28 GDPR). Por omissão:
- **Título do evento sem nome do paciente**: `"Consulta — {serviceName}"`.
- Detalhe completo (nome, telefone) só na descrição do evento, e só se
  `config.json` → `googleCalendar.includePatientDetailsInDescription: boolean` (default
  `false`) estiver activo para esse tenant — decisão explícita do tenant, não do engine.

### Novas variáveis de ambiente

```
GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET
GOOGLE_REDIRECT_URI
GOOGLE_TOKEN_ENCRYPTION_KEY   (min. 32 chars, validado como os secrets JWT — falha rápido em produção se ausente/default)
```

### PWA (adiado — não faz parte deste ADR)

A viabilidade de app Android/iOS foi avaliada em paralelo (ver nota em
`/memories/repo/demo-engine-roadmap.md`): recomendado **PWA** como primeiro passo de baixo
custo e **Capacitor** como caminho para lojas de aplicações, evitando React Native (perderia o
investimento em Shadcn/Tailwind). **Decisão explícita do utilizador: registar apenas como opção
futura, sem entrar no backlog agora.**

---

## Rationale

**Por que por profissional em vez de calendário único do tenant?**
Decisão explícita do utilizador — cada profissional já usa tipicamente o seu próprio Google
Calendar pessoal para gerir a agenda do dia-a-dia; ligar o calendário de cada um evita um passo
manual de repasse de marcações e não depende de uma única credencial partilhada como ponto único
de falha/revogação.

**Por que OAuth2 por utilizador em vez de Service Account + domain-wide delegation?**
Domain-wide delegation só funciona com Google Workspace (pago) e exige que o admin do Workspace
do tenant a configure — não é garantido que todos os tenants o tenham. OAuth2 por profissional
funciona com qualquer conta Google (Workspace ou Gmail pessoal), sendo mais universal.

**Por que best-effort/não-bloqueante?**
Segue o mesmo padrão já validado para SMS (Twilio) — a marcação em si (fonte de verdade,
MongoDB) nunca deve falhar por indisponibilidade de um serviço externo secundário.

---

## Consequences

**Positivas:**
- Profissionais veem os agendamentos automaticamente no calendário que já usam diariamente.
- Sem credencial partilhada como ponto único de falha; cada profissional revoga o acesso
  independentemente a qualquer momento (via Google Account settings ou UI do Admin).
- Zero impacto nos profissionais que não ligarem a conta — comportamento actual inalterado.

**Negativas / trade-offs:**
- Mais superfície a gerir do que um calendário único (N tokens em vez de 1); requer UI de
  estado de ligação por profissional no Admin.
- Necessário processo de encriptação/rotação de `GOOGLE_TOKEN_ENCRYPTION_KEY` — se a chave for
  perdida, todos os `refreshToken` armazenados ficam inutilizáveis (requer re-autorização manual
  de cada profissional).
- Nova dependência (`googleapis`) e novo fluxo OAuth para validar em `npm audit` e nos testes.

---

## Alternatives Considered

| Alternativa | Razão de rejeição |
|---|---|
| Calendário único do tenant (1 OAuth) | Rejeitado pelo utilizador — prefere o modelo por profissional |
| Service Account + domain-wide delegation | Só funciona com Google Workspace pago; menos universal que OAuth2 por utilizador |
| PWA/Capacitor agora | Adiado a pedido do utilizador — registado como opção futura, não implementado nesta fase |
