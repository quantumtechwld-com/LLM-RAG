import { z } from 'zod'
import { findProfessionalCalendarConnection } from '@repositories/professional-calendar.repository'
import {
  GOOGLE_FREEBUSY_SCOPE,
  hasGoogleCalendarFreeBusyScope,
  refreshProfessionalCalendarAccessToken,
} from './google-calendar.service'
import { localDateBounds, localDateTimeToEpoch } from '@utils/tenant-datetime'
import { isValidIanaTimezone } from '@utils/iana-timezone'
import type { IProfessionalCalendarConnection } from '@models/professional-calendar.model'

const FREEBUSY_URL = 'https://www.googleapis.com/calendar/v3/freeBusy'
const FREEBUSY_TIMEOUT_MS = 5_000
const CACHE_TTL_MS = 20_000

const BusyIntervalSchema = z.object({ start: z.string().datetime(), end: z.string().datetime() })
const FreeBusyResponseSchema = z.object({
  calendars: z.record(
    z.string(),
    z.object({
      errors: z.array(z.object({ reason: z.string().optional() })).optional(),
      busy: z.array(BusyIntervalSchema).default([]),
    }),
  ),
})

export class CalendarAvailabilityError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'MISSING_FREEBUSY_SCOPE'
      | 'CALENDAR_RECONNECTION_REQUIRED'
      | 'CALENDAR_UNAVAILABLE'
      | 'SLOT_UNAVAILABLE',
    public readonly technicalReason?: string,
  ) {
    super(message)
    this.name = 'CalendarAvailabilityError'
  }
}

function classifyAvailabilityError(error: unknown): string {
  const text = String((error as { message?: unknown })?.message ?? '')
  if (/invalid_grant/i.test(text)) return 'invalid_grant'
  if (/timeout|abort|timedout|etimedout/i.test(text)) return 'timeout'
  if (/econnreset|socket|network|fetch failed/i.test(text)) return 'timeout'
  return 'calendar_unavailable'
}

export interface BusyInterval {
  start: Date
  end: Date
}

interface AvailabilityCacheEntry {
  expiresAt: number
  busy: BusyInterval[]
}

const availabilityCache = new Map<string, AvailabilityCacheEntry>()

function cacheKey(tenantSlug: string, professionalId: string, date: string): string {
  return `${tenantSlug}:${professionalId}:${date}`
}

function assertAvailabilityConnection(
  connection: IProfessionalCalendarConnection | null,
): asserts connection is IProfessionalCalendarConnection {
  if (!connection || connection.status === undefined || connection.status === 'connected') {
    if (!connection || !hasGoogleCalendarFreeBusyScope(connection.scopes)) {
      throw new CalendarAvailabilityError(
        'Reconecte o Google Calendar para ativar a disponibilidade.',
        'MISSING_FREEBUSY_SCOPE',
      )
    }
    return
  }
  throw new CalendarAvailabilityError(
    'A ligação ao Google Calendar precisa de ser reconectada.',
    'CALENDAR_RECONNECTION_REQUIRED',
  )
}

async function queryGoogleFreeBusy(
  connection: IProfessionalCalendarConnection,
  date: string,
  timezone: string,
): Promise<BusyInterval[]> {
  const { start, end } = localDateBounds(date, timezone)
  const accessToken = await refreshProfessionalCalendarAccessToken(connection)
  const response = await fetch(FREEBUSY_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      timeMin: start.toISOString(),
      timeMax: end.toISOString(),
      timeZone: timezone,
      items: [{ id: 'primary' }],
    }),
    signal: AbortSignal.timeout(FREEBUSY_TIMEOUT_MS),
  })
  if (!response.ok) {
    const reasonCode =
      response.status === 401 || response.status === 403
        ? `http_${response.status}`
        : response.status === 429
          ? 'http_429'
          : response.status >= 500
            ? 'http_5xx'
            : 'http_error'
    throw new CalendarAvailabilityError(
      'Google Calendar está temporariamente indisponível.',
      'CALENDAR_UNAVAILABLE',
      reasonCode,
    )
  }
  const parsed = FreeBusyResponseSchema.safeParse(await response.json())
  if (!parsed.success) {
    throw new CalendarAvailabilityError(
      'Google Calendar devolveu uma resposta inválida.',
      'CALENDAR_UNAVAILABLE',
      'invalid_response',
    )
  }
  const calendar = parsed.data.calendars['primary']
  if (!calendar || calendar.errors?.length) {
    throw new CalendarAvailabilityError(
      'Google Calendar não devolveu a disponibilidade do profissional.',
      'CALENDAR_UNAVAILABLE',
      'google_calendar_error',
    )
  }
  return calendar.busy.map((interval) => ({
    start: new Date(interval.start),
    end: new Date(interval.end),
  }))
}

export async function getBusyIntervalsForDate(input: {
  tenantSlug: string
  professionalId: string
  date: string
  timezone: string
  useCache: boolean
}): Promise<BusyInterval[] | null> {
  if (!input.timezone || !isValidIanaTimezone(input.timezone)) {
    throw new CalendarAvailabilityError(
      'O timezone IANA da clínica é inválido ou está ausente.',
      'CALENDAR_UNAVAILABLE',
    )
  }
  const connection = await findProfessionalCalendarConnection(
    input.tenantSlug,
    input.professionalId,
  )
  if (!connection || connection.availabilityEnabled !== true) return null
  assertAvailabilityConnection(connection)

  const key = cacheKey(input.tenantSlug, input.professionalId, input.date)
  if (input.useCache) {
    const cached = availabilityCache.get(key)
    if (cached && cached.expiresAt > Date.now()) return cached.busy
    availabilityCache.delete(key)
  }

  try {
    const busy = await queryGoogleFreeBusy(connection, input.date, input.timezone)
    if (input.useCache) {
      availabilityCache.set(key, { busy, expiresAt: Date.now() + CACHE_TTL_MS })
    }
    return busy
  } catch (error) {
    availabilityCache.delete(key)
    if (error instanceof CalendarAvailabilityError) throw error
    throw new CalendarAvailabilityError(
      'Google Calendar está temporariamente indisponível.',
      'CALENDAR_UNAVAILABLE',
      classifyAvailabilityError(error),
    )
  }
}

export function intervalOverlapsBusy(
  start: Date,
  end: Date,
  busy: readonly BusyInterval[],
): boolean {
  return busy.some((interval) => start < interval.end && end > interval.start)
}

/**
 * Revalidates one concrete slot without using the listing cache.  This is the
 * last external-availability gate before creating a proposal/appointment.
 * `null` deliberately means that this professional has not opted into Google
 * availability; callers must preserve the existing local-only flow in that
 * case.
 */
export async function assertCalendarSlotAvailable(input: {
  tenantSlug: string
  professionalId: string
  date: string
  time: string
  durationMinutes: number
  timezone: string
}): Promise<void> {
  const busy = await getBusyIntervalsForDate({ ...input, useCache: false })
  if (!busy) return

  const start = new Date(localDateTimeToEpoch(input.date, input.time, input.timezone))
  const end = new Date(start.getTime() + input.durationMinutes * 60_000)
  if (intervalOverlapsBusy(start, end, busy)) {
    throw new CalendarAvailabilityError(
      'O horário escolhido já não está disponível. Escolha outro horário.',
      'SLOT_UNAVAILABLE',
    )
  }
}

export function invalidateCalendarAvailabilityCache(input?: {
  tenantSlug: string
  professionalId: string
  date?: string
}): void {
  if (!input) {
    availabilityCache.clear()
    return
  }
  const prefix = `${input.tenantSlug}:${input.professionalId}:`
  for (const key of availabilityCache.keys()) {
    if (key === `${prefix}${input.date}` || (input.date === undefined && key.startsWith(prefix))) {
      availabilityCache.delete(key)
    }
  }
}

export function hasFreeBusyScope(scopes: string[] | undefined): boolean {
  return scopes?.includes(GOOGLE_FREEBUSY_SCOPE) === true
}

export function resetCalendarAvailabilityCacheForTests(): void {
  availabilityCache.clear()
}
