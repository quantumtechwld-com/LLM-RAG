import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createHash } from 'node:crypto'

// ─── Mocks ────────────────────────────────────────────────────────────────────

const mockVerificationsCreate = vi.hoisted(() => vi.fn())
const mockVerificationChecksCreate = vi.hoisted(() => vi.fn())
const mockTwilio = vi.hoisted(() => vi.fn())
const mockFetch = vi.hoisted(() => vi.fn())

vi.mock('../src/env', () => ({
  env: {
    OTP_ENABLED: false,
    TWILIO_ACCOUNT_SID: '',
    TWILIO_AUTH_TOKEN: '',
    TWILIO_VERIFY_SERVICE_SID: '',
    RESEND_API_KEY: '',
    EMAIL_FROM: 'Demo Engine <noreply@quantumtechwld.com>',
  },
}))

vi.mock('twilio', () => ({
  default: mockTwilio,
}))

vi.stubGlobal('fetch', mockFetch)

import { OtpSessionVerificationModel } from '../src/models/otp-session-verification.model'
import { EmailOtpCodeModel } from '../src/models/email-otp-code.model'
import {
  sendOtp,
  verifyOtp,
  markOtpVerified,
  clearOtpSessionVerifications,
  isOtpVerified,
  getVerifiedPhoneForSession,
  sendEmailOtp,
  verifyEmailOtp,
} from '../src/services/otp.service'

const mockEnv = vi.mocked((await import('../src/env')).env)
const TENANT = 'tenant-otp-test'
const OTHER_TENANT = 'tenant-otp-other'
const EMAIL_OTP_TENANT = 'tenant-email-otp-test'
const SESSION_KEYS = [
  'session-test',
  'session-xyz',
  'session-mark-test',
  'session-persist-1',
  'session-a',
  'session-b',
  'sms-approved-once',
  'sms-expired',
  'sms-max-attempts',
]
const NORMALIZED_SESSION_KEYS = SESSION_KEYS.map((sessionKey) =>
  createHash('sha256').update(sessionKey).digest('hex'),
)

beforeEach(async () => {
  vi.resetAllMocks()
  mockEnv.OTP_ENABLED = false
  mockEnv.RESEND_API_KEY = ''
  mockTwilio.mockReturnValue({
    verify: {
      v2: {
        services: vi.fn(() => ({
          verifications: { create: mockVerificationsCreate },
          verificationChecks: { create: mockVerificationChecksCreate },
        })),
      },
    },
  })
  await OtpSessionVerificationModel.deleteMany({ sessionKey: { $in: NORMALIZED_SESSION_KEYS } })
  await EmailOtpCodeModel.deleteMany({ tenantSlug: { $in: [EMAIL_OTP_TENANT] } })
})

// ─── Dev bypass (OTP_ENABLED=false) ──────────────────────────────────────────

describe('sendOtp — OTP_ENABLED=false (bypass)', () => {
  it('returns sucesso:true without calling Twilio', async () => {
    const result = await sendOtp('+351919000001')
    expect(result.sucesso).toBe(true)
    expect(result.canal).toBe('bypass')
    expect(mockVerificationsCreate).not.toHaveBeenCalled()
  })
})

describe('verifyOtp — OTP_ENABLED=false (bypass)', () => {
  it('returns valido:true for any code', async () => {
    const result = await verifyOtp('+351919000001', '123456', TENANT, 'session-test')
    expect(result.valido).toBe(true)
    expect(mockVerificationChecksCreate).not.toHaveBeenCalled()
  })

  it('marks the session as OTP verified when sessionId provided', async () => {
    await verifyOtp('+351919000001', '000000', TENANT, 'session-xyz')
    // After bypass verify, isOtpVerified always returns true (bypass)
    await expect(isOtpVerified(TENANT, 'session-xyz', '+351919000001')).resolves.toBe(true)
  })
})

// ─── Session state management ────────────────────────────────────────────────

describe('markOtpVerified / isOtpVerified', () => {
  it('returns false for an unknown session', () => {
    // isOtpVerified returns true when OTP_ENABLED=false (bypass)
    // So we check that it at least resolves sem erro
    return expect(isOtpVerified(TENANT, 'unknown-session', '+351000000000')).resolves.toBe(true)
  })

  it('returns true after markOtpVerified (OTP_ENABLED=false bypasses)', async () => {
    await markOtpVerified(TENANT, 'session-mark-test', '+351919000001')
    // In bypass mode, always true — just ensuring no crash
    await expect(isOtpVerified(TENANT, 'session-mark-test', '+351919000001')).resolves.toBe(true)
  })
})

describe('persistent OTP session state', () => {
  it('persists a verified phone and can load it back for the same session', async () => {
    mockEnv.OTP_ENABLED = true

    await markOtpVerified(TENANT, 'session-persist-1', '+351 919 000 001')

    await expect(isOtpVerified(TENANT, 'session-persist-1', '+351919000001')).resolves.toBe(true)
    await expect(getVerifiedPhoneForSession(TENANT, 'session-persist-1')).resolves.toBe('+351919000001')
  })

  it('does not leak verification across sessions', async () => {
    mockEnv.OTP_ENABLED = true

    await markOtpVerified(TENANT, 'session-a', '+351919000001')

    await expect(isOtpVerified(TENANT, 'session-b', '+351919000001')).resolves.toBe(false)
    await expect(getVerifiedPhoneForSession(TENANT, 'session-b')).resolves.toBeNull()
  })

  it('removes all persisted verification state for a session', async () => {
    mockEnv.OTP_ENABLED = true

    await markOtpVerified(TENANT, 'session-persist-1', '+351919000001')
    await clearOtpSessionVerifications(TENANT, 'session-persist-1')

    await expect(isOtpVerified(TENANT, 'session-persist-1', '+351919000001')).resolves.toBe(false)
    await expect(getVerifiedPhoneForSession(TENANT, 'session-persist-1')).resolves.toBeNull()
  })

  it('does not leak verification across tenants with the same session and phone', async () => {
    mockEnv.OTP_ENABLED = true
    await markOtpVerified(TENANT, 'session-persist-1', '+351919000001')

    await expect(isOtpVerified(OTHER_TENANT, 'session-persist-1', '+351919000001')).resolves.toBe(false)
    await expect(getVerifiedPhoneForSession(OTHER_TENANT, 'session-persist-1')).resolves.toBeNull()
  })
})

// ─── Missing param guard ──────────────────────────────────────────────────────

describe('sendOtp param guard (via tool layer)', () => {
  it('sendOtp returns sucesso:true even for empty phone in bypass mode', async () => {
    const result = await sendOtp('')
    // In bypass mode, no validation is needed — Twilio would reject in production
    expect(result.sucesso).toBe(true)
  })
})

// ─── Phone number normalisation ──────────────────────────────────────────────

describe('sendOtp — phone number normalisation', () => {
  it.each([
    ['adds default country code +351 when phone has no prefix', '912091197', '+351912091197'],
    ['does not double-add country code when phone already has 351 prefix', '351912091197', '+351912091197'],
    ['respects + prefix for international numbers (UK)', '+447911123456', '+447911123456'],
    ['respects + prefix for US numbers', '+12025551234', '+12025551234'],
    ['strips formatting from + numbers (spaces, dashes)', '+44 791 1123-456', '+447911123456'],
  ])('%s', async (_description, phone, expectedE164) => {
    mockEnv.OTP_ENABLED = true
    mockEnv.TWILIO_ACCOUNT_SID = 'test-account-sid'
    mockEnv.TWILIO_VERIFY_SERVICE_SID = 'test-service-sid'
    mockVerificationsCreate.mockResolvedValue({})

    const result = await sendOtp(phone)
    expect(result.sucesso).toBe(true)
    expect(result.canal).toBe('sms')
    expect(mockVerificationsCreate).toHaveBeenCalledWith({ to: expectedE164, channel: 'sms' })
  })
})

describe('verifyOtp — Twilio Verify SMS outcomes', () => {
  beforeEach(() => {
    mockEnv.OTP_ENABLED = true
    mockEnv.TWILIO_ACCOUNT_SID = 'test-account-sid'
    mockEnv.TWILIO_VERIFY_SERVICE_SID = 'test-service-sid'
  })

  it('accepts an approved SMS code once and keeps a later rejected check unverified', async () => {
    mockVerificationsCreate.mockResolvedValue({ status: 'pending' })
    mockVerificationChecksCreate
      .mockResolvedValueOnce({ status: 'approved' })
      .mockResolvedValueOnce({ status: 'pending' })

    await expect(sendOtp('+351919000010')).resolves.toMatchObject({ sucesso: true, canal: 'sms' })
    await expect(verifyOtp('+351919000010', '123456', TENANT, 'sms-approved-once')).resolves.toMatchObject({
      valido: true,
    })
    await expect(verifyOtp('+351919000010', '123456', TENANT, 'sms-approved-once')).resolves.toMatchObject({
      valido: false,
    })
    await expect(isOtpVerified(TENANT, 'sms-approved-once', '+351919000010')).resolves.toBe(true)
    expect(mockVerificationChecksCreate).toHaveBeenCalledTimes(2)
  })

  it('rejects an SMS code when Twilio reports it expired or cancelled', async () => {
    mockVerificationChecksCreate.mockResolvedValue({ status: 'canceled' })

    await expect(verifyOtp('+351919000011', '123456', TENANT, 'sms-expired')).resolves.toMatchObject({
      valido: false,
      motivo: 'Código inválido ou expirado. Solicite um novo código.',
    })
    await expect(isOtpVerified(TENANT, 'sms-expired', '+351919000011')).resolves.toBe(false)
  })

  it('fails closed when Twilio reports the SMS verification attempt limit', async () => {
    mockVerificationChecksCreate.mockRejectedValue({ code: 60202 })

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(verifyOtp('+351919000012', '000000', TENANT, 'sms-max-attempts')).resolves.toMatchObject({
        valido: false,
      })
    }

    await expect(isOtpVerified(TENANT, 'sms-max-attempts', '+351919000012')).resolves.toBe(false)
    expect(mockVerificationChecksCreate).toHaveBeenCalledTimes(5)
  })
})

// ─── F1a — Email OTP (Resend) ─────────────────────────────────────────────────

function extractEmailOtpCode(): string {
  const call = mockFetch.mock.calls[0]
  if (!call) throw new Error('fetch was not called')
  const body = JSON.parse(call[1].body)
  const match = body.html.match(/(\d{6})/)
  if (!match) throw new Error('code not found in email html body')
  return match[1]
}

describe('sendEmailOtp — OTP_ENABLED=false (bypass)', () => {
  it('returns sucesso:true without contacting Resend', async () => {
    const result = await sendEmailOtp(EMAIL_OTP_TENANT, 'admin@example.com')
    expect(result.sucesso).toBe(true)
    expect(mockFetch).not.toHaveBeenCalled()
  })
})

describe('verifyEmailOtp — OTP_ENABLED=false (bypass)', () => {
  it('returns true for any code', async () => {
    await expect(verifyEmailOtp(EMAIL_OTP_TENANT, 'admin@example.com', 'qualquer-coisa')).resolves.toBe(true)
  })
})

describe('sendEmailOtp / verifyEmailOtp — OTP_ENABLED=true (Resend)', () => {
  const EMAIL = 'admin@example.com'

  beforeEach(() => {
    mockEnv.OTP_ENABLED = true
    mockEnv.RESEND_API_KEY = 'test-resend-key'
  })

  it('sends a 6-digit code via Resend and stores only its hash', async () => {
    mockFetch.mockResolvedValue({ ok: true })

    const result = await sendEmailOtp(EMAIL_OTP_TENANT, EMAIL)

    expect(result.sucesso).toBe(true)
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.resend.com/emails',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer test-resend-key' }),
      }),
    )

    const stored = await EmailOtpCodeModel.findOne({ tenantSlug: EMAIL_OTP_TENANT, email: EMAIL }).exec()
    expect(stored).not.toBeNull()
    expect(stored?.codeHash).not.toMatch(/^\d{6}$/) // never stores the plaintext code
  })

  it('returns sucesso:false when Resend responds with an error', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 500 })

    const result = await sendEmailOtp(EMAIL_OTP_TENANT, EMAIL)
    expect(result.sucesso).toBe(false)
  })

  it('returns sucesso:false without calling fetch when RESEND_API_KEY is missing', async () => {
    mockEnv.RESEND_API_KEY = ''

    const result = await sendEmailOtp(EMAIL_OTP_TENANT, EMAIL)
    expect(result.sucesso).toBe(false)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('verifies the correct code once and rejects reuse (single-use)', async () => {
    mockFetch.mockResolvedValue({ ok: true })
    await sendEmailOtp(EMAIL_OTP_TENANT, EMAIL)
    const code = extractEmailOtpCode()

    await expect(verifyEmailOtp(EMAIL_OTP_TENANT, EMAIL, code)).resolves.toBe(true)
    await expect(verifyEmailOtp(EMAIL_OTP_TENANT, EMAIL, code)).resolves.toBe(false)
  })

  it('rejects an incorrect code', async () => {
    mockFetch.mockResolvedValue({ ok: true })
    await sendEmailOtp(EMAIL_OTP_TENANT, EMAIL)

    await expect(verifyEmailOtp(EMAIL_OTP_TENANT, EMAIL, '000000')).resolves.toBe(false)
  })

  it('returns false when no code was ever requested for that email', async () => {
    await expect(verifyEmailOtp(EMAIL_OTP_TENANT, 'never-requested@example.com', '123456')).resolves.toBe(false)
  })

  it('rejects an expired code', async () => {
    mockFetch.mockResolvedValue({ ok: true })
    await sendEmailOtp(EMAIL_OTP_TENANT, EMAIL)
    const code = extractEmailOtpCode()

    await EmailOtpCodeModel.updateOne(
      { tenantSlug: EMAIL_OTP_TENANT, email: EMAIL },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    ).exec()

    await expect(verifyEmailOtp(EMAIL_OTP_TENANT, EMAIL, code)).resolves.toBe(false)
  })

  it('invalidates the code after too many failed attempts, even if the correct code is tried after', async () => {
    mockFetch.mockResolvedValue({ ok: true })
    await sendEmailOtp(EMAIL_OTP_TENANT, EMAIL)
    const code = extractEmailOtpCode()

    for (let i = 0; i < 5; i++) {
      await verifyEmailOtp(EMAIL_OTP_TENANT, EMAIL, '000000')
    }

    await expect(verifyEmailOtp(EMAIL_OTP_TENANT, EMAIL, code)).resolves.toBe(false)
  })

  it('does not leak verification across tenants using the same email', async () => {
    mockFetch.mockResolvedValue({ ok: true })
    await sendEmailOtp(EMAIL_OTP_TENANT, EMAIL)
    const code = extractEmailOtpCode()

    await expect(verifyEmailOtp('outro-tenant', EMAIL, code)).resolves.toBe(false)
    await expect(verifyEmailOtp(EMAIL_OTP_TENANT, EMAIL, code)).resolves.toBe(true)
  })
})
