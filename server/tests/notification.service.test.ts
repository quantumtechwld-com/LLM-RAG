import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { TenantNotificationTemplates } from '../../shared/types'

const mockInfo = vi.hoisted(() => vi.fn())
const mockError = vi.hoisted(() => vi.fn())

vi.mock('../src/logger', () => ({
  logger: {
    info: mockInfo,
    error: mockError,
  },
}))

// Mock Twilio before importing notification.service
vi.mock('twilio', () => ({
  default: vi.fn().mockReturnValue({
    messages: { create: vi.fn().mockResolvedValue({ sid: 'SM-test' }) },
  }),
}))

import {
  sendReminder,
  sendAlert,
  sendWaitlistNotification,
  type AppointmentDetails,
  type WaitlistNotification,
} from '../src/services/notification.service'

beforeEach(() => {
  mockInfo.mockReset()
  mockError.mockReset()
})

const APPOINTMENT: AppointmentDetails = {
  consultaId: 'c-001',
  paciente:   'Maria Silva',
  date:       '2026-07-10',
  time:       '14:30',
  tenantSlug: 'cmp',
  telefone:   '+351912000001',
}

const WAITLIST_NOTIF: WaitlistNotification = {
  paciente:   'João Costa',
  telefone:   '+351912000002',
  date:       '2026-07-11',
  time:       '10:00',
  tenantSlug: 'cmp',
}

// ── sendReminder ──────────────────────────────────────────────────────────────
// NOTIFICATIONS_ENABLED=false (test env default) → logs only, no Twilio call

describe('sendReminder', () => {
  it('resolves without throwing when NOTIFICATIONS_ENABLED=false', async () => {
    await expect(sendReminder(APPOINTMENT)).resolves.not.toThrow()
  })

  it('resolves when telefone is absent (no-op)', async () => {
    const noPhone = { ...APPOINTMENT, telefone: undefined }
    await expect(sendReminder(noPhone)).resolves.not.toThrow()
  })

  it('accepts custom appointment template', async () => {
    const templates: TenantNotificationTemplates = {
      appointmentConfirmed: 'Olá {name}, consulta às {time}.',
    }
    await expect(sendReminder(APPOINTMENT, templates)).resolves.not.toThrow()
  })
})

// ── sendAlert ─────────────────────────────────────────────────────────────────

describe('sendAlert', () => {
  it('resolves without throwing when NOTIFICATIONS_ENABLED=false', async () => {
    await expect(sendAlert('+351912000001', 'Test alert message')).resolves.not.toThrow()
  })
})

// ── sendWaitlistNotification ──────────────────────────────────────────────────

describe('sendWaitlistNotification', () => {
  it('resolves without throwing when NOTIFICATIONS_ENABLED=false', async () => {
    await expect(sendWaitlistNotification(WAITLIST_NOTIF)).resolves.not.toThrow()
  })

  it('accepts custom slot template', async () => {
    const templates: TenantNotificationTemplates = {
      slotAvailable: 'Vaga disponível para {name} em {date}.',
    }
    await expect(sendWaitlistNotification(WAITLIST_NOTIF, templates)).resolves.not.toThrow()
  })

  it('redacts obvious PII in dev logs', async () => {
    await sendWaitlistNotification(WAITLIST_NOTIF)

    const firstCall = mockInfo.mock.calls[0]
    expect(firstCall).toBeTruthy()
    const logObject = firstCall?.[0] as Record<string, string>
    expect(logObject['telefone']).not.toContain('912000002')
    expect(logObject['paciente']).toBe('J***')
    expect(logObject['message']).toBe('[redacted]')
  })
})
