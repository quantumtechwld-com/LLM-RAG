import { describe, expect, it, vi } from 'vitest'
import {
  assertAppointmentMatchesSelection,
  assertLocalSmokeEnvironmentIdentity,
  assertNoConflictingPatientData,
  cleanupChatBookingLocalSmoke,
  parseChatSseResponse,
  parseSseEvents,
  pollUntil,
  resolveStableSessionId,
  validateChatBookingLocalSmokeEnvironment,
} from '../src/services/chat-booking-local-smoke.service'

const validEnvironment = {
  NODE_ENV: 'development',
  RUN_CHAT_BOOKING_LOCAL_SMOKE: 'true',
  NOTIFICATIONS_ENABLED: 'false',
  OTP_ENABLED: 'true',
  SMOKE_CHAT_BOOKING_BASE_URL: 'http://127.0.0.1:3001',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/demo-engine',
  SMOKE_CHAT_BOOKING_TENANT: 'local-smoke',
  LOCAL_SMOKE_ENV_TOKEN: 'test-local-smoke-token',
}

describe('validateChatBookingLocalSmokeEnvironment', () => {
  it.each([
    ['production', { NODE_ENV: 'production' }],
    ['external API', { SMOKE_CHAT_BOOKING_BASE_URL: 'https://example.com' }],
    ['external MongoDB', { MONGODB_URI: 'mongodb://db.example.com/demo-engine' }],
    ['notifications enabled', { NOTIFICATIONS_ENABLED: 'true' }],
    ['OTP bypass', { OTP_ENABLED: 'false' }],
    ['missing smoke env token', { LOCAL_SMOKE_ENV_TOKEN: undefined }],
  ])('rejects %s before dependencies can be started', (_name, override) => {
    expect(() => validateChatBookingLocalSmokeEnvironment({ ...validEnvironment, ...override })).toThrow()
  })

  it('accepts explicit local configuration', () => {
    expect(validateChatBookingLocalSmokeEnvironment(validEnvironment)).toMatchObject({ tenantSlug: 'local-smoke' })
  })
})

describe('SSE parsing', () => {
  it('handles CRLF, comments, multiple data lines and an unterminated final event', () => {
    expect(parseSseEvents(': ignored\r\ndata: first\r\ndata: second\r\n\r\ndata: final')).toEqual([
      { data: 'first\nsecond' },
      { data: 'final' },
    ])
  })

  it('keeps the session ID and concatenates streamed content', () => {
    expect(parseChatSseResponse('stable-session', 'data: {"delta":"ola","done":false}\n\ndata: {"delta":"!","done":true}\n\n')).toEqual({
      sessionId: 'stable-session',
      assistantContent: 'ola!',
    })
  })

  it('rejects a changed session ID between turns', () => {
    expect(() => resolveStableSessionId('original-session', 'other-session')).toThrow('alterou')
    expect(resolveStableSessionId('original-session', 'original-session')).toBe('original-session')
  })
})

describe('cleanupChatBookingLocalSmoke', () => {
  it('executes every scoped cleanup operation', async () => {
    const operations = {
      deleteAppointments: vi.fn().mockResolvedValue(1),
      deleteSession: vi.fn().mockResolvedValue(1),
      deleteOtpVerifications: vi.fn().mockResolvedValue(1),
      deleteProfile: vi.fn().mockResolvedValue(1),
    }
    await cleanupChatBookingLocalSmoke(operations)
    expect(operations.deleteAppointments).toHaveBeenCalledOnce()
    expect(operations.deleteSession).toHaveBeenCalledOnce()
    expect(operations.deleteOtpVerifications).toHaveBeenCalledOnce()
    expect(operations.deleteProfile).toHaveBeenCalledOnce()
  })

  it('fails cleanup after attempting all scoped operations', async () => {
    const operations = {
      deleteAppointments: vi.fn().mockRejectedValue(new Error('appointment cleanup failed')),
      deleteSession: vi.fn().mockResolvedValue(1),
      deleteOtpVerifications: vi.fn().mockResolvedValue(1),
      deleteProfile: vi.fn().mockResolvedValue(1),
    }
    await expect(cleanupChatBookingLocalSmoke(operations)).rejects.toThrow('appointment cleanup failed')
    expect(operations.deleteSession).toHaveBeenCalledOnce()
  })
})

describe('assertNoConflictingPatientData', () => {
  it('does not throw when there is no conflict', () => {
    expect(() => assertNoConflictingPatientData({ hasExistingProfile: false, hasActiveAppointment: false })).not.toThrow()
  })

  it('aborts before starting when a profile already exists for the phone', () => {
    expect(() => assertNoConflictingPatientData({ hasExistingProfile: true, hasActiveAppointment: false })).toThrow(
      'perfil de paciente',
    )
  })

  it('aborts before starting when an active appointment already exists for the phone', () => {
    expect(() => assertNoConflictingPatientData({ hasExistingProfile: false, hasActiveAppointment: true })).toThrow(
      'consulta ativa',
    )
  })
})

describe('pollUntil', () => {
  it('returns the first non-null result without sleeping', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined)
    const poll = vi.fn().mockResolvedValue('found')
    const result = await pollUntil(poll, { timeoutMs: 5000, intervalMs: 100 }, { sleep, now: () => 0 })
    expect(result).toBe('found')
    expect(poll).toHaveBeenCalledOnce()
    expect(sleep).not.toHaveBeenCalled()
  })

  it('retries until a non-null result appears within the timeout', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined)
    const now = 0
    const poll = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('found-on-third-try')
    const result = await pollUntil(poll, { timeoutMs: 5000, intervalMs: 100 }, { sleep, now: () => now })
    expect(result).toBe('found-on-third-try')
    expect(poll).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  it('gives up and returns null once the timeout elapses', async () => {
    let now = 0
    const sleep = vi.fn().mockImplementation(async (ms: number) => {
      now += ms
    })
    const poll = vi.fn().mockResolvedValue(null)
    const result = await pollUntil(poll, { timeoutMs: 250, intervalMs: 100 }, { sleep, now: () => now })
    expect(result).toBeNull()
    expect(poll.mock.calls.length).toBeGreaterThan(1)
  })
})

describe('assertLocalSmokeEnvironmentIdentity', () => {
  const expectedToken = 'test-local-smoke-token'
  const validHealth = { localSmoke: { token: expectedToken, bootId: 'boot-1' } }
  const validMarker = { token: expectedToken, bootId: 'boot-1' }

  it('throws when the API does not expose the local smoke marker on /health', () => {
    expect(() => assertLocalSmokeEnvironmentIdentity(expectedToken, {}, validMarker)).toThrow('nao expos o marcador')
  })

  it('throws when the token reported by the API does not match the local token', () => {
    expect(() =>
      assertLocalSmokeEnvironmentIdentity(expectedToken, { localSmoke: { token: 'other-token', bootId: 'boot-1' } }, validMarker),
    ).toThrow('nao corresponde ao LOCAL_SMOKE_ENV_TOKEN')
  })

  it('throws when no marker document is found in MongoDB', () => {
    expect(() => assertLocalSmokeEnvironmentIdentity(expectedToken, validHealth, null)).toThrow('Nao foi encontrado marcador')
  })

  it('throws when the marker found in MongoDB does not match the API boot id', () => {
    expect(() =>
      assertLocalSmokeEnvironmentIdentity(expectedToken, validHealth, { token: expectedToken, bootId: 'other-boot' }),
    ).toThrow('nao corresponde ao boot atual')
  })

  it('throws when the marker found in MongoDB has a different token', () => {
    expect(() =>
      assertLocalSmokeEnvironmentIdentity(expectedToken, validHealth, { token: 'other-token', bootId: 'boot-1' }),
    ).toThrow('nao corresponde ao boot atual')
  })

  it('does not throw when the API and MongoDB marker agree on token and boot id', () => {
    expect(() => assertLocalSmokeEnvironmentIdentity(expectedToken, validHealth, validMarker)).not.toThrow()
  })
})

describe('assertAppointmentMatchesSelection', () => {
  const expected = {
    slotId: 'slot-2026-07-20-0800',
    date: '2026-07-20',
    time: '08:00',
    offerId: 'offer-1',
    unitId: 'unit-1',
    specialtyId: 'specialty-1',
    professionalId: 'professional-1',
    serviceId: 'service-1',
  }

  it('does not throw when every field matches', () => {
    expect(() => assertAppointmentMatchesSelection(expected, { ...expected })).not.toThrow()
  })

  it('fails with the mismatched field names when the created appointment diverges', () => {
    expect(() =>
      assertAppointmentMatchesSelection(expected, { ...expected, slotId: 'slot-2026-07-21-0900', professionalId: 'professional-2' }),
    ).toThrow(/slotId, professionalId/)
  })
})