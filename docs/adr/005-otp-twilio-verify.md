# ADR-005 — Verificação de Identidade por OTP via Twilio Verify

**Date:** 2026-07-13 (implementado) · documentado retroactivamente em 2026-07-21
**Status:** Accepted

---

## Context

Ferramentas sensíveis do agente de agendamento (`consultar_minhas_consultas`, `reservar_consulta`,
`consultar_minha_fila`, `cancelar_fila`) operam sobre dados pessoais e de saúde associados a um
número de telefone. Sem verificação de identidade, qualquer utilizador do chat poderia consultar
ou alterar o histórico de consultas de outra pessoa apenas fornecendo o telefone dela — uma falha
directa de controlo de acesso (OWASP A01).

Era necessário um mecanismo de verificação de posse do número de telefone (não apenas
conhecimento do número), compatível com o canal SMS já usado para confirmações e lembretes, e que
não exigisse instalar uma app adicional (ex.: WhatsApp Business API) para o utente.

---

## Decision

Usar o **Twilio Verify** (serviço dedicado do Twilio para OTP, distinto do envio de SMS
transaccional já usado em `notification.service.ts`) como mecanismo de verificação de identidade:

- `server/src/services/otp.service.ts` encapsula toda a integração:
  - `enviarOtp()` → `client.verify.v2.services(SID).verifications.create({ to, channel: 'sms' })`
  - `verificarOtp()` → `client.verify.v2.services(SID).verificationChecks.create({ to, code })`
- Estado de verificação por sessão persistido em MongoDB com **TTL de 30 minutos**
  (`OTP_SESSION_TTL_MS`), via `otp-session-verification.repository.ts` — não em memória do
  processo, para sobreviver a restarts do PM2.
- Chave de sessão guardada como hash SHA-256 do `sessionId` (`normalizeSessionKey`), nunca o
  `sessionId` em claro.
- **Flag `OTP_ENABLED`** (default `false`):
  - `false` (dev/test): todas as funções fazem bypass (`enviarOtp` sempre sucesso, `verificarOtp`
    sempre válido, `isOtpVerified` sempre `true`) — permite correr a suite de testes e o
    ambiente local sem depender do Twilio nem gastar créditos.
  - `true` (produção, `OTP_ENABLED=true` no `.env` do VPS): fluxo real via Twilio Verify.
- `toE164()` normaliza o número para o formato E.164 antes de qualquer chamada ao Twilio,
  incluindo correcção de um erro comum de input (zero espúrio a seguir ao indicativo do país) e
  suporte a `phoneCountryCode` configurável por tenant.
- Ferramenta `agenda.tool.ts` só executa `reservar_consulta` real quando
  `isOtpVerified(tenantSlug, sessionId, telefone, countryCode)` retorna `true` (gate obrigatório,
  ver `F19` em `docs/FEATURES.md`).

---

## Rationale

**Por que Twilio Verify e não OTP "artesanal" (gerar código + guardar + comparar)?**
Twilio Verify já trata expiração de código, rate limiting de tentativas, e formatos de canal
(SMS/voz/WhatsApp) sem código adicional — reduz superfície de bugs de segurança numa área
sensível (autenticação).

**Por que TTL de 30 minutos e persistido em MongoDB (não em memória do processo)?**
O PM2 reinicia o processo diariamente (`cron_restart: '0 4 * * *'`, ver ADR-007) e pode reiniciar
a qualquer momento por crash. Estado em memória seria perdido nesses eventos, forçando o
utilizador a repetir a verificação sem motivo aparente.

**Por que bypass total em dev/test em vez de um Twilio "sandbox"?**
A suite de testes (Vitest) precisa de ser determinística e correr sem rede/credenciais externas.
O bypass está isolado atrás de uma env var explícita e documentado no topo do próprio
`otp.service.ts`, reduzindo o risco de ficar activo por engano em produção (que exige
`OTP_ENABLED=true` explicitamente no `.env` do VPS).

---

## Consequences

- Qualquer ferramenta que exponha dados pessoais por telefone deve chamar `isOtpVerified` antes de
  responder — regra já testada em `tests/agenda.tool.test.ts`.
- Custo operacional: Twilio Verify tem custo por verificação enviada, adicional ao custo de SMS
  transaccional — considerado aceitável face ao risco mitigado (ver `docs/COMERCIAL-CUSTOS.html`).
- Qualquer novo canal de acesso a dados por telefone (ex.: futura API pública) deve reutilizar
  `isOtpVerified`, nunca reimplementar verificação própria.

## Referências

- `server/src/services/otp.service.ts`
- `server/src/repositories/otp-session-verification.repository.ts`
- `docs/FEATURES.md` — F13 (OTP Identity Verification) e F19 (OTP Gate obrigatório)
