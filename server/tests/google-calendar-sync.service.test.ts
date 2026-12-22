import { beforeEach, describe, expect, it, vi } from 'vitest'

const { findConnection, refreshToken, persistEventId, rotateEventId } = vi.hoisted(() => ({
  findConnection: vi.fn(),
  refreshToken: vi.fn(),
  persistEventId: vi.fn(),
  rotateEventId: vi.fn(),
}))

vi.mock('../src/repositories/professional-calendar.repository', () => ({
  findProfessionalCalendarConnection: findConnection,
  persistCalendarEventId: persistEventId,
  rotateCalendarEventIdForRetry: rotateEventId,
}))

vi.mock('../src/services/google-calendar.service', () => ({
  hasGoogleCalendarFreeBusyScope: (scopes: string[] | undefined) =>
    scopes?.includes('https://www.googleapis.com/auth/calendar.events.freebusy') === true,
  refreshProfessionalCalendarAccessToken: refreshToken,
  isGoogleCalendarServiceConfigured: () => true,
  revokeProfessionalCalendarTokenAtGoogle: vi.fn(),
}))

import {
  createCalendarEventSynchronously,
  finalizeCalendarHoldAfterPayment,
} from '../src/services/google-calendar-sync.service'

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
    persistEventId.mockReset()
    rotateEventId.mockReset()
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
    rotateEventId.mockResolvedValue('demo507f1f77bcf86cd799439011r1')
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
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'demo507f1f77bcf86cd799439011r1' }), {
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
        includeClinicNameInTitle: false,
        includeSpecialtyInTitle: false,
        includePatientNameInTitle: false,
      })
    expect(eventId).toBe('demo507f1f77bcf86cd799439011r1')
    expect(rotateEventId).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('finalizes its own paid hold by GET validation followed by PUT, without freeBusy', async () => {
    const eventId = 'demo507f1f77bcf86cd799439011'
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              id: eventId,
              status: 'confirmed',
              transparency: 'opaque',
              start: { dateTime: '2026-07-06T09:00:00.000Z' },
              end: { dateTime: '2026-07-06T09:30:00.000Z' },
              extendedProperties: {
                private: {
                  appointmentId: '507f1f77bcf86cd799439011',
                  tenantSlug: 'cmp',
                  calendarEventKind: 'hold',
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: eventId }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    )

    await finalizeCalendarHoldAfterPayment({
      tenantSlug: 'cmp',
      professionalId: 'prof-1',
      eventId,
      appointment: { ...appointment(), calendarSync: { status: 'pending', eventId } },
      timezone: 'Europe/Lisbon',
      durationMinutes: 30,
      includePatientDetailsInDescription: false,
      includeClinicNameInTitle: false,
      includeSpecialtyInTitle: false,
      includePatientNameInTitle: false,
    })

    expect(fetch).toHaveBeenCalledTimes(2)
    const [, init] = vi.mocked(fetch).mock.calls[1] ?? []
    expect((init as RequestInit).method).toBe('PUT')
    expect(JSON.parse(String((init as RequestInit).body)).extendedProperties.private.calendarEventKind).toBe(
      'appointment',
    )
  })
})
