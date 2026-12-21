import { beforeEach, describe, expect, it, vi } from 'vitest'

const { findConnection, refreshToken } = vi.hoisted(() => ({
  findConnection: vi.fn(),
  refreshToken: vi.fn(),
}))

vi.mock('../src/repositories/professional-calendar.repository', () => ({
  findProfessionalCalendarConnection: findConnection,
}))

vi.mock('../src/services/google-calendar.service', () => ({
  GOOGLE_FREEBUSY_SCOPE: 'https://www.googleapis.com/auth/calendar.events.freebusy',
  hasGoogleCalendarFreeBusyScope: (scopes: string[] | undefined) =>
    scopes?.includes('https://www.googleapis.com/auth/calendar.events.freebusy') === true,
  refreshProfessionalCalendarAccessToken: refreshToken,
}))

import {
  getBusyIntervalsForDate,
  assertCalendarSlotAvailable,
  intervalOverlapsBusy,
  invalidateCalendarAvailabilityCache,
  resetCalendarAvailabilityCacheForTests,
} from '../src/services/google-calendar-availability.service'

const connection = {
  tenantSlug: 'cmp',
  professionalId: 'prof-1',
  email: 'doctor@example.test',
  emailVerified: true,
  scopes: [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.events.freebusy',
  ],
  availabilityEnabled: true,
  status: 'connected' as const,
  encryptedRefreshToken: {
    version: 'v1' as const,
    keyId: 'key',
    nonce: 'nonce',
    tag: 'tag',
    ciphertext: 'ciphertext',
  },
  connectedAt: new Date(),
} as never

describe('Google Calendar availability', () => {
  beforeEach(() => {
    findConnection.mockReset()
    refreshToken.mockReset()
    vi.restoreAllMocks()
    resetCalendarAvailabilityCacheForTests()
    findConnection.mockResolvedValue(connection)
    refreshToken.mockResolvedValue('access-token')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              calendars: {
                primary: {
                  busy: [
                    {
                      start: '2026-07-06T09:00:00.000Z',
                      end: '2026-07-06T10:00:00.000Z',
                    },
                  ],
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        ),
      ),
    )
  })

  it('mantém o fluxo local quando a disponibilidade Google não está habilitada', async () => {
    findConnection.mockResolvedValue({ ...connection, availabilityEnabled: false })
    await expect(
      getBusyIntervalsForDate({
        tenantSlug: 'cmp',
        professionalId: 'prof-1',
        date: '2026-07-06',
        timezone: 'Europe/Lisbon',
        useCache: true,
      }),
    ).resolves.toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('consulta freeBusy no timezone do tenant e devolve apenas intervalos ocupados', async () => {
    const result = await getBusyIntervalsForDate({
      tenantSlug: 'cmp',
      professionalId: 'prof-1',
      date: '2026-07-06',
      timezone: 'Europe/Lisbon',
      useCache: false,
    })
    expect(result).toHaveLength(1)
    expect(result?.[0]?.start.toISOString()).toBe('2026-07-06T09:00:00.000Z')
    const [, init] = vi.mocked(fetch).mock.calls[0] ?? []
    const body = JSON.parse(String((init as RequestInit).body)) as {
      timeZone: string
      items: { id: string }[]
    }
    expect(body.timeZone).toBe('Europe/Lisbon')
    expect(body.items).toEqual([{ id: 'primary' }])
  })

  it('falha fechado quando falta o escopo freebusy', async () => {
    findConnection.mockResolvedValue({ ...connection, scopes: [connection.scopes[0]] })
    await expect(
      getBusyIntervalsForDate({
        tenantSlug: 'cmp',
        professionalId: 'prof-1',
        date: '2026-07-06',
        timezone: 'Europe/Lisbon',
        useCache: true,
      }),
    ).rejects.toMatchObject({ code: 'MISSING_FREEBUSY_SCOPE' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('usa cache curto apenas quando solicitado e permite invalidação', async () => {
    const input = {
      tenantSlug: 'cmp',
      professionalId: 'prof-1',
      date: '2026-07-06',
      timezone: 'Europe/Lisbon',
      useCache: true,
    }
    await getBusyIntervalsForDate(input)
    await getBusyIntervalsForDate(input)
    expect(fetch).toHaveBeenCalledTimes(1)
    invalidateCalendarAvailabilityCache(input)
    await getBusyIntervalsForDate(input)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('usa intervalo meio-aberto para sobreposição', () => {
    const busy = [{ start: new Date('2026-07-06T09:00:00Z'), end: new Date('2026-07-06T10:00:00Z') }]
    expect(
      intervalOverlapsBusy(new Date('2026-07-06T10:00:00Z'), new Date('2026-07-06T10:30:00Z'), busy),
    ).toBe(false)
    expect(
      intervalOverlapsBusy(new Date('2026-07-06T09:30:00Z'), new Date('2026-07-06T10:30:00Z'), busy),
    ).toBe(true)
  })

  it('revalida o slot sem cache e recusa um evento pessoal ocupado', async () => {
    await expect(
      assertCalendarSlotAvailable({
        tenantSlug: 'cmp',
        professionalId: 'prof-1',
        date: '2026-07-06',
        time: '10:00',
        durationMinutes: 30,
        timezone: 'Europe/Lisbon',
      }),
    ).rejects.toMatchObject({ code: 'SLOT_UNAVAILABLE' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
