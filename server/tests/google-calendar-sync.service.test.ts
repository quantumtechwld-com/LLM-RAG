import { beforeEach, describe, expect, it, vi } from 'vitest'

const { findConnection, refreshToken } = vi.hoisted(() => ({
  findConnection: vi.fn(),
  refreshToken: vi.fn(),
}))

vi.mock('../src/repositories/professional-calendar.repository', () => ({
  findProfessionalCalendarConnection: findConnection,
}))

vi.mock('../src/services/google-calendar.service', () => ({
  hasGoogleCalendarFreeBusyScope: (scopes: string[] | undefined) =>
    scopes?.includes('https://www.googleapis.com/auth/calendar.events.freebusy') === true,
  refreshProfessionalCalendarAccessToken: refreshToken,
  isGoogleCalendarServiceConfigured: () => true,
  revokeProfessionalCalendarTokenAtGoogle: vi.fn(),
}))

import { createCalendarEventSynchronously } from '../src/services/google-calendar-sync.service'

const connection = {
  tenantSlug: 'cmp',
  professionalId: 'prof-1',
  scopes: [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.events.freebusy',
  ],
  availabilityEnabled: true,
  status: 'connected' as const,
} as never

function appointment() {
  return {
    _id: { toString: () => '507f1f77bcf86cd799439011' },
    tenantSlug: 'cmp',
    professionalId: 'prof-1',
    paciente: 'Ana Teste',
    telefone: '+351900000000',
    specialtyName: ' Cardiologia\n  Adulto ',
    clinicName: 'Clínica Teste',
    serviceId: 'service-1',
    unitId: 'unit-1',
    date: '2026-07-06',
    time: '10:00',
    status: 'active' as const,
    calendarSync: { status: 'processing', attempts: 0 },
  }
}

describe('synchronous Google Calendar booking', () => {
  beforeEach(() => {
    findConnection.mockReset()
    refreshToken.mockReset()
    vi.restoreAllMocks()
    findConnection.mockResolvedValue(connection)
    refreshToken.mockResolvedValue('access-token')
  })

  it('creates an opaque event with a valid deterministic id and tenant timezone', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ id: 'demo507f1f77bcf86cd799439011' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    )

    const eventId = await createCalendarEventSynchronously({
      appointment: appointment(),
      timezone: 'Europe/Lisbon',
      durationMinutes: 30,
      includePatientDetailsInDescription: false,
      includeClinicNameInTitle: true,
      includeSpecialtyInTitle: true,
      includePatientNameInTitle: true,
    })

    expect(eventId).toBe('demo507f1f77bcf86cd799439011')
    const [url, init] = vi.mocked(fetch).mock.calls[0] ?? []
    expect(String(url)).toContain('/events?id=demo507f1f77bcf86cd799439011')
    expect((init as RequestInit).method).toBe('POST')
    const body = JSON.parse(String((init as RequestInit).body)) as {
      summary: string
      description?: string
      start: { timeZone: string }
    }
    expect(body.summary).toBe('Consulta — Clínica Teste — Cardiologia Adulto — Ana Teste')
    expect(body.description).toBeUndefined()
    expect(body.start.timeZone).toBe('Europe/Lisbon')
  })

  it('does not accept a 409 whose existing deterministic event is cancelled', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('', { status: 409 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'demo507f1f77bcf86cd799439011', status: 'cancelled' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    )

    await expect(
      createCalendarEventSynchronously({
        appointment: appointment(),
        timezone: 'Europe/Lisbon',
        durationMinutes: 30,
        includePatientDetailsInDescription: false,
        includeClinicNameInTitle: false,
        includeSpecialtyInTitle: false,
        includePatientNameInTitle: false,
      }),
    ).rejects.toThrow('Google Calendar event upsert failed')
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
