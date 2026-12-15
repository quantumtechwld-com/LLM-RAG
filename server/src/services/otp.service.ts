/**
 * OTP Service — Twilio Verify + durable OTP session state
 *
 * When OTP_ENABLED=false (default, dev/test):
 *   - sendOtp  → returns sucesso:true without calling Twilio
 *   - verifyOtp → returns valido:true for any code
 *   - isOtpVerified → always returns true
 *
 * When OTP_ENABLED=true (production):
 *   - Uses Twilio Verify to send and check codes
 *   - markOtpVerified stores verified phones per tenant and sessionId in MongoDB with 30 min TTL
 *   - isOtpVerified checks that persisted state before allowing consultar_minhas_consultas
 */

import twilio from 'twilio'
import { createHash, randomInt } from 'node:crypto'
import { env } from '../env'
import { logger } from '../logger'
import {
  deleteOtpSessionVerifications,
  findVerifiedPhoneForSession,
  hasVerifiedPhoneForSession,
  saveOtpSessionVerification,
} from '@repositories/otp-session-verification.repository'
import {
  deleteEmailOtpCode,
  findEmailOtpCode,
  incrementEmailOtpAttempts,
  saveEmailOtpCode,
} from '@repositories/email-otp-code.repository'
import { getSessionActorBinding, getSessionChannel } from '@repositories/session.repository'

const OTP_SESSION_TTL_MS = 30 * 60 * 1000 // 30 minutes
const EMAIL_OTP_TTL_MS = 10 * 60 * 1000 // 10 minutes
const EMAIL_OTP_MAX_ATTEMPTS = 5

function normalizePhone(telefone: string): string {
  return telefone.replace(/\D/g, '')
}

function normalizeSessionKey(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex')
}

export function toE164(telefone: string, countryCode = '351'): string {
  const trimmed = telefone.trim()

  if (trimmed.startsWith('+')) {
    const digits = trimmed.slice(1).replace(/\D/g, '')
    // Fix common input error: spurious leading zero after country code.
    // Example: "+3510912091197" → "+351912091197"
    // Detected when: digits start with countryCode, next char is '0',
    // and stripping it yields the standard local-number length (9 digits for Portugal).
    const afterCode = digits.slice(countryCode.length)
    if (
      digits.startsWith(countryCode) &&
      afterCode.startsWith('0') &&
      afterCode.length === 10 // '0' + 9-digit local number
    ) {
      logger.info(
        { event: 'otp.e164.corrected', original: trimmed },
        'Corrected spurious leading zero after country code',
      )
      return `+${countryCode}${afterCode.slice(1)}`
    }
    return `+${digits}`
  }

  const digits = trimmed.replace(/\D/g, '')

  // Já tem country code como prefixo
  if (digits.startsWith(countryCode) && digits.length > countryCode.length + 6) {
    return `+${digits}`
  }

  // Número local → adicionar country code do tenant
  return `+${countryCode}${digits}`
}

export async function markOtpVerified(
  tenantSlug: string,
  sessionId: string,
  telefone: string,
): Promise<void> {
  const sessionKey = normalizeSessionKey(sessionId)
  const normalized = normalizePhone(telefone)
  const expiresAt = new Date(Date.now() + OTP_SESSION_TTL_MS)
  await saveOtpSessionVerification(tenantSlug, sessionKey, normalized, expiresAt)
}

export async function clearOtpSessionVerifications(
  tenantSlug: string,
  sessionId: string,
): Promise<void> {
  await deleteOtpSessionVerifications(tenantSlug, normalizeSessionKey(sessionId))
}

/**
 * Returns the first verified phone for the session, or null if none.
 * Used as a fallback when the LLM calls marcar_consulta without telefone
 * but the session already has a verified phone.
 */
export async function getVerifiedPhoneForSession(
  tenantSlug: string,
  sessionId: string,
): Promise<string | null> {
  const normalizedPhone = await findVerifiedPhoneForSession(
    tenantSlug,
    normalizeSessionKey(sessionId),
  )
  if (normalizedPhone) return `+${normalizedPhone}`

  // WhatsApp's verified identity comes from the signed Twilio inbound sender. Resolve it only
  // through the persisted tenant/session/channel/actor binding, never from tool arguments.
  const channel = await getSessionChannel(sessionId, tenantSlug)
  if (channel !== 'whatsapp') return null
  const binding = await getSessionActorBinding(sessionId, tenantSlug)
  const prefix = 'whatsapp:'
  if (!binding?.actorKey.startsWith(prefix)) return null
  const phone = binding.actorKey.slice(prefix.length)
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) return null
  if (sessionId !== `whatsapp:${tenantSlug}:${phone}`) return null
  return phone
}

export async function isOtpVerified(
  tenantSlug: string,
  sessionId: string,
  telefone: string,
  countryCode = '351',
): Promise<boolean> {
  if (!env.OTP_ENABLED) return true // bypass in dev/test

  // WhatsApp sessions: phone is verified by the Meta/Twilio platform — no OTP needed
  const channel = await getSessionChannel(sessionId, tenantSlug)
  if (channel === 'whatsapp') return true

  // BUG-FIX (waitlist lookup false-negative): canonicalize to E.164 before comparing —
  // otherwise a session verified with a full international number ("+351912091197")
  // would never match a check done with the bare local number ("912091197"), or vice-versa.
  const normalized = normalizePhone(toE164(telefone, countryCode))
  return hasVerifiedPhoneForSession(tenantSlug, normalizeSessionKey(sessionId), normalized)
}

// ─── Twilio Verify API ────────────────────────────────────────────────────────

export async function sendOtp(
  telefone: string,
  countryCode = '351',
): Promise<{
  sucesso: boolean
  mensagem: string
  canal: 'whatsapp' | 'sms' | 'bypass'
}> {
  if (!env.OTP_ENABLED) {
    logger.debug({ event: 'otp.bypass' }, 'OTP disabled — bypass')
    return {
      sucesso: true,
      mensagem: 'Verificação por código está desactivada neste ambiente.',
      canal: 'bypass',
    }
  }

  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_VERIFY_SERVICE_SID) {
    logger.warn({ event: 'otp.misconfigured' }, 'Twilio Verify not configured')
    return { sucesso: false, mensagem: 'Serviço de verificação não configurado.', canal: 'bypass' }
  }

  const e164 = toE164(telefone, countryCode)

  try {
    const client = twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN)
    await client.verify.v2
      .services(env.TWILIO_VERIFY_SERVICE_SID)
      .verifications.create({ to: e164, channel: 'sms' })

    logger.info({ event: 'otp.sent', canal: 'sms' }, 'OTP enviado')
    return {
      sucesso: true,
      mensagem: `Código enviado via SMS para ${e164}. Válido por 10 minutos.`,
      canal: 'sms',
    }
  } catch (err) {
    logger.error({ event: 'otp.send.failed', err }, 'Falha ao enviar OTP')
    return {
      sucesso: false,
      mensagem: 'Não foi possível enviar o código. Tente novamente.',
      canal: 'bypass',
    }
  }
}

export async function verifyOtp(
  telefone: string,
  codigo: string,
  tenantSlug: string,
  sessionId?: string,
  countryCode = '351',
): Promise<{ valido: boolean; motivo?: string }> {
  // BUG-FIX (waitlist lookup false-negative): always store the OTP-verified phone in its
  // canonical E.164 form. Previously this stored whatever raw string the caller passed
  // (e.g. "912091197" without country code), which could diverge from the E.164 form used
  // elsewhere (waitlist/appointments), causing verified users to fail later phone lookups.
  const e164 = toE164(telefone, countryCode)

  if (!env.OTP_ENABLED) {
    if (sessionId) await markOtpVerified(tenantSlug, sessionId, e164)
    return { valido: true }
  }

  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_VERIFY_SERVICE_SID) {
    return { valido: false, motivo: 'Serviço de verificação não configurado.' }
  }

  try {
    const client = twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN)
    const check = await client.verify.v2
      .services(env.TWILIO_VERIFY_SERVICE_SID)
      .verificationChecks.create({ to: e164, code: codigo })

    if (check.status === 'approved') {
      if (sessionId) await markOtpVerified(tenantSlug, sessionId, e164)
      logger.info(
        { event: 'otp.verified', tenantSlug, hasSession: Boolean(sessionId) },
        'OTP verificado com sucesso',
      )
      return { valido: true }
    }

    return { valido: false, motivo: 'Código inválido ou expirado. Solicite um novo código.' }
  } catch (err) {
    logger.error({ event: 'otp.verify.failed', err, tenantSlug }, 'Falha ao verificar OTP')
    return { valido: false, motivo: 'Erro ao verificar código. Tente novamente.' }
  }
}

// ─── F1a — Email OTP (passwordless admin login) ──────────────────────────────
// Sent via Resend (own 6-digit code, hashed at rest) instead of Twilio Verify's Email channel —
// that channel requires a separate SendGrid integration we don't have configured, while Resend
// is already validated in production (deploy/watchdog.sh alerts) for the same domain/sender.
// Bypasses under the same OTP_ENABLED=false dev/test convention as the SMS flow above.

function hashEmailOtpCode(code: string): string {
  return createHash('sha256').update(code).digest('hex')
}

async function sendViaResend(to: string, subject: string, html: string): Promise<boolean> {
  if (!env.RESEND_API_KEY) {
    logger.warn({ event: 'resend.misconfigured' }, 'RESEND_API_KEY not configured')
    return false
  }

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, html }),
    })

    if (!response.ok) {
      logger.error(
        { event: 'resend.send.failed', status: response.status },
        'Resend API retornou erro',
      )
      return false
    }

    return true
  } catch (err) {
    logger.error({ event: 'resend.send.error', err }, 'Falha ao contactar a API do Resend')
    return false
  }
}

/** Sends a one-time login code to the given email via Resend. */
export async function sendEmailOtp(
  tenantSlug: string,
  email: string,
): Promise<{ sucesso: boolean; mensagem: string }> {
  if (!env.OTP_ENABLED) {
    logger.debug({ event: 'otp.email.bypass' }, 'Email OTP disabled — bypass')
    return { sucesso: true, mensagem: 'Verificação por código está desactivada neste ambiente.' }
  }

  const code = randomInt(0, 1_000_000).toString().padStart(6, '0')
  const expiresAt = new Date(Date.now() + EMAIL_OTP_TTL_MS)
  await saveEmailOtpCode(tenantSlug, email, hashEmailOtpCode(code), expiresAt)

  const sent = await sendViaResend(
    email,
    'Código de acesso — Demo Engine',
    `<p>O seu código de acesso é: <strong>${code}</strong></p><p>Válido por 10 minutos. Se não foi você a pedir, ignore este email.</p>`,
  )

  if (!sent) {
    logger.error(
      { event: 'otp.email.send.failed', tenantSlug },
      'Falha ao enviar OTP por email via Resend',
    )
    return { sucesso: false, mensagem: 'Não foi possível enviar o código. Tente novamente.' }
  }

  logger.info({ event: 'otp.email.sent', tenantSlug }, 'Email OTP enviado via Resend')
  return {
    sucesso: true,
    mensagem: `Código enviado por email para ${email}. Válido por 10 minutos.`,
  }
}

/** Verifies a login code previously sent to the given email via sendEmailOtp. Single-use. */
export async function verifyEmailOtp(
  tenantSlug: string,
  email: string,
  codigo: string,
): Promise<boolean> {
  if (!env.OTP_ENABLED) return true // dev/test bypass — matches sendEmailOtp's bypass

  const stored = await findEmailOtpCode(tenantSlug, email)
  if (!stored) return false

  if (stored.expiresAt.getTime() < Date.now()) {
    await deleteEmailOtpCode(tenantSlug, email)
    return false
  }

  if (stored.attempts >= EMAIL_OTP_MAX_ATTEMPTS) {
    await deleteEmailOtpCode(tenantSlug, email)
    logger.warn(
      { event: 'otp.email.max_attempts', tenantSlug },
      'Código de email invalidado após demasiadas tentativas',
    )
    return false
  }

  if (stored.codeHash !== hashEmailOtpCode(codigo)) {
    await incrementEmailOtpAttempts(tenantSlug, email)
    return false
  }

  await deleteEmailOtpCode(tenantSlug, email)
  return true
}
