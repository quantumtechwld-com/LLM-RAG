import { randomUUID } from 'node:crypto'
import { logger } from '../logger'
import { getOperationalCatalog } from '@repositories/operational-catalog.repository'
import {
  acquireProfessionalCalendarSyncLease,
  claimCalendarRevocationJob,
  claimCalendarSyncAppointment,
  completeExpiredRequestedProfessionalCalendarRevocations,
  findProfessionalCalendarConnection,
  failCalendarRevocationJob,
  failExhaustedCalendarRevocationLeases,
  initializeActiveCalendarAppointments,
  listProfessionalCalendarConnections,
  markCalendarSyncFailed,
  markCalendarSyncDisconnected,
  markCalendarSyncMoved,
  markCalendarSyncSucceeded,
  disconnectProfessionalAppointments,
  finishCalendarRevocationJob,
  requeueCalendarSyncClaim,
  releaseProfessionalCalendarSyncLease,
  renewProfessionalCalendarSyncLease,
  persistCalendarEventId,
  rotateCalendarEventIdForRetry,
  type CalendarSyncJob,
} from '@repositories/professional-calendar.repository'
import { loadAllTenantConfigs } from './tenant.service'
import {
  isGoogleCalendarServiceConfigured,
  hasGoogleCalendarFreeBusyScope,
  refreshProfessionalCalendarAccessToken,
  revokeProfessionalCalendarTokenAtGoogle,
} from './google-calendar.service'
import { isValidIanaTimezone } from '@utils/iana-timezone'
import type { IProfessionalCalendarConnection } from '@models/professional-calendar.model'
import { invalidateCalendarAvailabilityCache } from './google-calendar-availability.service'

const MAX_ATTEMPTS = 5
const MAX_JOBS_PER_CONNECTION = 25
const MAX_REVOCATION_JOBS_PER_BATCH = 100
const INITIAL_RETRY_DELAY_MS = 30_000
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000
const PROCESSING_LEASE_MS = 2 * 60 * 1000
const CALENDAR_SYNC_LEASE_MS = 30_000
const MAX_CALENDAR_TITLE_PART_LENGTH = 80

class CancelledCalendarEventConflictError extends Error {
  readonly eventId: string

  constructor(eventId: string) {
    super('Google Calendar event id was previously cancelled')
    this.name = 'CancelledCalendarEventConflictError'
    this.eventId = eventId
  }
}

const GOOGLE_CALENDAR_EVENTS_URL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'

type CalendarDeleteDisposition = 'already_deleted' | 'needs_delete'

function isCalendarDeleteTerminal(status: number, eventStatus?: string): boolean {
  return status === 404 || status === 410 || eventStatus === 'cancelled'
}

/** Provider-side idempotency check for Calendar deletion. */
export async function inspectCalendarEventForDeletion(input: {
  accessToken: string
  eventId: string
  timeoutMs: number
}): Promise<CalendarDeleteDisposition> {
  const response = await fetch(
    `${GOOGLE_CALENDAR_EVENTS_URL}/${encodeURIComponent(input.eventId)}`,
    {
      headers: { authorization: `Bearer ${input.accessToken}` },
      signal: AbortSignal.timeout(input.timeoutMs),
    },
  )
  if (isCalendarDeleteTerminal(response.status)) return 'already_deleted'
  if (!response.ok) throw new Error('Google Calendar event inspection failed')
  const body = (await response.json()) as { status?: string }
  return isCalendarDeleteTerminal(response.status, body.status) ? 'already_deleted' : 'needs_delete'
}

/** Deletes an event while preserving real provider errors for retry/alerting. */
export async function deleteGoogleCalendarEvent(input: {
  accessToken: string
  eventId: string
  timeoutMs: number
}): Promise<void> {
  const response = await fetch(
    `${GOOGLE_CALENDAR_EVENTS_URL}/${encodeURIComponent(input.eventId)}`,
    {
      method: 'DELETE',
      headers: { authorization: `Bearer ${input.accessToken}` },
      signal: AbortSignal.timeout(input.timeoutMs),
    },
  )
  if (!response.ok && !isCalendarDeleteTerminal(response.status)) {
    throw new Error('Google Calendar event deletion failed')
  }
}

let batchRunning = false

function getLocalParts(
  epochMilliseconds: number,
  timezone: string,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(epochMilliseconds))
  const values = new Map(parts.map((part) => [part.type, Number(part.value)]))
  return {
    year: values.get('year') ?? 0,
    month: values.get('month') ?? 0,
    day: values.get('day') ?? 0,
    hour: values.get('hour') ?? 0,
    minute: values.get('minute') ?? 0,
    second: values.get('second') ?? 0,
  }
}

function localDateTimeToEpoch(date: string, time: string, timezone: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    throw new Error('Invalid local appointment date or time')
  }
  const [year, month, day] = date.split('-').map(Number)
  const [hour, minute] = time.split(':').map(Number)
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59
  ) {
    throw new Error('Invalid local appointment date or time')
  }
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute)
  const checkDate = new Date(targetUtc)
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    throw new Error('Invalid appointment calendar date')
  }
  let epoch = targetUtc
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const local = getLocalParts(epoch, timezone)
    const representedUtc = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second,
    )
    epoch = targetUtc - (representedUtc - epoch)
  }
  const resolved = getLocalParts(epoch, timezone)
  if (
    resolved.year !== year ||
    resolved.month !== month ||
    resolved.day !== day ||
    resolved.hour !== hour ||
    resolved.minute !== minute
  ) {
    throw new Error('Appointment time does not exist in configured timezone')
  }
  return epoch
}

function buildEventDateTime(epochMilliseconds: number): string {
  return new Date(epochMilliseconds).toISOString()
}

function sanitizeCalendarTitlePart(value: string | undefined): string | undefined {
  if (!value) return undefined
  const normalized = value.trim().replace(/\s+/gu, ' ')
  if (!normalized) return undefined
  return Array.from(normalized).slice(0, MAX_CALENDAR_TITLE_PART_LENGTH).join('')
}

export interface CalendarEventBodyInput {
  appointment: Pick<CalendarSyncJob, 'paciente' | 'telefone'> & {
    _id: CalendarSyncJob['_id']
    tenantSlug: string
    calendarEventKind?: 'hold' | 'appointment'
    clinicName?: string
    specialtyName?: string
  }
  startDateTime: string
  endDateTime: string
  timezone: string
  includePatientDetailsInDescription: boolean
  includeClinicNameInTitle: boolean
  includeSpecialtyInTitle: boolean
  includePatientNameInTitle: boolean
}

export interface CalendarEventBody {
  summary: string
  description?: string
  start: { dateTime: string; timeZone: string }
  end: { dateTime: string; timeZone: string }
  extendedProperties: {
    private: {
      appointmentId: string
      tenantSlug: string
      calendarEventKind: 'hold' | 'appointment'
    }
  }
}

export function buildCalendarEventBody(input: CalendarEventBodyInput): CalendarEventBody {
  const sanitizedSpecialty = sanitizeCalendarTitlePart(input.appointment.specialtyName)
  const clinic = input.includeClinicNameInTitle
    ? sanitizeCalendarTitlePart(input.appointment.clinicName)
    : undefined
  const specialty = input.includeSpecialtyInTitle ? sanitizedSpecialty : undefined
  const patientName = input.includePatientNameInTitle
    ? sanitizeCalendarTitlePart(input.appointment.paciente)
    : undefined
  const titleParts = ['Consulta', clinic, specialty, patientName].filter((part): part is string =>
    Boolean(part),
  )
  const descriptionDetails = input.includePatientDetailsInDescription
    ? [
        sanitizedSpecialty ? `Especialidade: ${sanitizedSpecialty}` : undefined,
        input.appointment.paciente ? `Paciente: ${input.appointment.paciente}` : undefined,
        input.appointment.telefone ? `Telefone: ${input.appointment.telefone}` : undefined,
      ].filter((detail): detail is string => Boolean(detail))
    : []

  return {
    summary: titleParts.join(' — '),
    ...(descriptionDetails.length > 0 ? { description: descriptionDetails.join('\n') } : {}),
    start: { dateTime: input.startDateTime, timeZone: input.timezone },
    end: { dateTime: input.endDateTime, timeZone: input.timezone },
    extendedProperties: {
      private: {
        appointmentId: input.appointment._id.toString(),
        tenantSlug: input.appointment.tenantSlug,
        calendarEventKind: input.appointment.calendarEventKind ?? 'appointment',
      },
    },
  }
}

function getRetryTime(attempts: number, now: Date): Date | undefined {
  if (attempts >= MAX_ATTEMPTS) return undefined
  const delay = Math.min(INITIAL_RETRY_DELAY_MS * 2 ** (attempts - 1), MAX_RETRY_DELAY_MS)
  return new Date(now.getTime() + delay)
}

export async function sendCalendarEvent(input: {
  accessToken: string
  appointment: CalendarSyncJob
  timezone: string
  durationMinutes: number
  includePatientDetailsInDescription: boolean
  includeClinicNameInTitle: boolean
  includeSpecialtyInTitle: boolean
  includePatientNameInTitle: boolean
  forceCreate?: boolean
  timeoutMs?: number
}): Promise<string | undefined> {
  const isCancellation =
    input.appointment.status === 'cancelled' ||
    input.appointment.calendarSync?.operation === 'delete' ||
    input.appointment.calendarSync?.operation === 'move'
  const eventId = input.appointment.calendarSync?.eventId
  const baseUrl = GOOGLE_CALENDAR_EVENTS_URL
  if (isCancellation) {
    if (!eventId) return undefined
    await deleteGoogleCalendarEvent({
      accessToken: input.accessToken,
      eventId,
      timeoutMs: input.timeoutMs ?? 10_000,
    })
    return undefined
  }

  if (!isValidIanaTimezone(input.timezone)) {
    throw new Error('Invalid appointment timezone')
  }
  const startEpoch = localDateTimeToEpoch(
    input.appointment.date,
    input.appointment.time,
    input.timezone,
  )
  const endEpoch = startEpoch + input.durationMinutes * 60_000
  const body = buildCalendarEventBody({
    appointment: input.appointment,
    startDateTime: buildEventDateTime(startEpoch),
    endDateTime: buildEventDateTime(endEpoch),
    timezone: input.timezone,
    includePatientDetailsInDescription: input.includePatientDetailsInDescription,
    includeClinicNameInTitle: input.includeClinicNameInTitle,
    includeSpecialtyInTitle: input.includeSpecialtyInTitle,
    includePatientNameInTitle: input.includePatientNameInTitle,
  })
  const forceCreate = input.forceCreate === true
  const response = await fetch(
    forceCreate
      ? `${baseUrl}?id=${encodeURIComponent(eventId ?? '')}`
      : eventId
        ? `${baseUrl}/${encodeURIComponent(eventId)}`
        : baseUrl,
    {
      method: forceCreate ? 'POST' : eventId ? 'PUT' : 'POST',
      headers: {
        authorization: `Bearer ${input.accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs ?? 10_000),
    },
  )
  if (!response.ok) {
    if (forceCreate && response.status === 409 && eventId) {
      const existing = await fetch(`${baseUrl}/${encodeURIComponent(eventId)}`, {
        headers: { authorization: `Bearer ${input.accessToken}` },
        signal: AbortSignal.timeout(input.timeoutMs ?? 10_000),
      })
      if (existing.ok) {
        const existingBody = (await existing.json()) as {
          id?: string
          status?: string
          transparency?: string
          start?: { dateTime?: string }
          end?: { dateTime?: string }
          extendedProperties?: { private?: Record<string, string> }
        }
        if (existingBody.status === 'cancelled')
          throw new CancelledCalendarEventConflictError(eventId)
        const privateProperties = existingBody.extendedProperties?.private
        const expectedKind = input.appointment.calendarEventKind ?? 'appointment'
        if (
          existingBody.id === eventId &&
          existingBody.status !== 'cancelled' &&
          existingBody.transparency !== 'transparent' &&
          existingBody.start?.dateTime === body.start.dateTime &&
          existingBody.end?.dateTime === body.end.dateTime &&
          privateProperties?.appointmentId === input.appointment._id.toString() &&
          privateProperties.tenantSlug === input.appointment.tenantSlug &&
          privateProperties.calendarEventKind === expectedKind
        )
          return eventId
        throw new Error('Google Calendar event idempotency conflict')
      }
    }
    throw new Error('Google Calendar event upsert failed')
  }
  const responseBody: unknown = await response.json()
  if (!responseBody || typeof responseBody !== 'object' || !('id' in responseBody)) {
    throw new Error('Google Calendar returned an invalid event')
  }
  const returnedId = responseBody.id
  if (typeof returnedId !== 'string' || !returnedId) {
    throw new Error('Google Calendar returned an invalid event')
  }
  return returnedId
}

/**
 * Creates the appointment event before the booking flow emits side effects.
 * The caller creates `calendarSync: processing` first, so the background
 * worker cannot claim the same appointment while this request is in flight.
 */
export async function createCalendarEventSynchronously(input: {
  appointment: CalendarSyncJob
  timezone: string
  durationMinutes: number
  includePatientDetailsInDescription: boolean
  includeClinicNameInTitle: boolean
  includeSpecialtyInTitle: boolean
  includePatientNameInTitle: boolean
}): Promise<string | undefined> {
  const connection = await findProfessionalCalendarConnection(
    input.appointment.tenantSlug,
    input.appointment.professionalId,
  )
  if (!connection || connection.availabilityEnabled !== true) return undefined
  if (connection.status !== undefined && connection.status !== 'connected') {
    throw new Error('Google Calendar connection requires reconnection')
  }
  if (!hasGoogleCalendarFreeBusyScope(connection.scopes)) {
    throw new Error('Google Calendar freeBusy scope is missing')
  }

  const eventId = `demo${input.appointment._id.toString()}`
  await persistCalendarEventId({
    tenantSlug: input.appointment.tenantSlug,
    appointmentId: input.appointment._id,
    eventId,
  })
  const accessToken = await refreshProfessionalCalendarAccessToken(connection)
  const send = (currentEventId: string): Promise<string | undefined> =>
    sendCalendarEvent({
      ...input,
      accessToken,
      appointment: {
        ...input.appointment,
        calendarSync: {
          ...(input.appointment.calendarSync ?? { status: 'processing', attempts: 0 }),
          eventId: currentEventId,
        },
      },
      forceCreate: true,
      timeoutMs: 5_000,
    })
  try {
    return await send(eventId)
  } catch (error) {
    if (!(error instanceof CancelledCalendarEventConflictError)) throw error
    const replacementId = await rotateCalendarEventIdForRetry({
      tenantSlug: input.appointment.tenantSlug,
      appointmentId: input.appointment._id,
      currentEventId: eventId,
    })
    return send(replacementId)
  }
}

export async function deleteCalendarEventSynchronously(input: {
  tenantSlug: string
  professionalId: string
  eventId: string
  date?: string
}): Promise<void> {
  invalidateCalendarAvailabilityCache({
    tenantSlug: input.tenantSlug,
    professionalId: input.professionalId,
    ...(input.date ? { date: input.date } : {}),
  })
  const connection = await findProfessionalCalendarConnection(
    input.tenantSlug,
    input.professionalId,
  )
  if (!connection) return
  const accessToken = await refreshProfessionalCalendarAccessToken(connection)
  await deleteGoogleCalendarEvent({
    accessToken,
    eventId: input.eventId,
    timeoutMs: 5_000,
  })
  invalidateCalendarAvailabilityCache({
    tenantSlug: input.tenantSlug,
    professionalId: input.professionalId,
    ...(input.date ? { date: input.date } : {}),
  })
}

export async function updateCalendarEventSynchronously(input: {
  tenantSlug: string
  professionalId: string
  eventId: string
  appointment: CalendarSyncJob
  timezone: string
  durationMinutes: number
  includePatientDetailsInDescription: boolean
  includeClinicNameInTitle: boolean
  includeSpecialtyInTitle: boolean
  includePatientNameInTitle: boolean
}): Promise<void> {
  const connection = await findProfessionalCalendarConnection(
    input.tenantSlug,
    input.professionalId,
  )
  if (!connection || connection.availabilityEnabled !== true) return
  if (connection.status !== undefined && connection.status !== 'connected') {
    throw new Error('Google Calendar connection requires reconnection')
  }
  const accessToken = await refreshProfessionalCalendarAccessToken(connection)
  await sendCalendarEvent({
    accessToken,
    appointment: {
      ...input.appointment,
      calendarSync: {
        status: 'processing',
        attempts: 0,
        operation: 'upsert',
        eventId: input.eventId,
      },
    },
    timezone: input.timezone,
    durationMinutes: input.durationMinutes,
    includePatientDetailsInDescription: input.includePatientDetailsInDescription,
    includeClinicNameInTitle: input.includeClinicNameInTitle,
    includeSpecialtyInTitle: input.includeSpecialtyInTitle,
    includePatientNameInTitle: input.includePatientNameInTitle,
    timeoutMs: 5_000,
  })
  invalidateCalendarAvailabilityCache({
    tenantSlug: input.tenantSlug,
    professionalId: input.professionalId,
    date: input.appointment.date,
  })
}

/**
 * Finalizes a paid hold without consulting freeBusy for the same interval.
 * freeBusy cannot identify which busy interval belongs to this appointment;
 * the persisted eventId plus private metadata are the authoritative proof.
 */
export async function finalizeCalendarHoldAfterPayment(input: {
  tenantSlug: string
  professionalId: string
  eventId: string
  appointment: CalendarSyncJob
  timezone: string
  durationMinutes: number
  includePatientDetailsInDescription: boolean
  includeClinicNameInTitle: boolean
  includeSpecialtyInTitle: boolean
  includePatientNameInTitle: boolean
}): Promise<void> {
  const connection = await findProfessionalCalendarConnection(
    input.tenantSlug,
    input.professionalId,
  )
  if (!connection || connection.availabilityEnabled !== true) {
    throw new Error('Google Calendar hold connection is unavailable')
  }
  if (connection.status !== undefined && connection.status !== 'connected') {
    throw new Error('Google Calendar hold connection requires reconnection')
  }
  const accessToken = await refreshProfessionalCalendarAccessToken(connection)
  const baseUrl = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
  const response = await fetch(
    `${baseUrl}/${encodeURIComponent(input.eventId)}?fields=id,status,start,end,transparency,extendedProperties`,
    { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(5_000) },
  )
  if (!response.ok) throw new Error('Google Calendar hold is missing')
  const event = (await response.json()) as {
    id?: string
    status?: string
    transparency?: string
    start?: { dateTime?: string }
    end?: { dateTime?: string }
    extendedProperties?: { private?: Record<string, string> }
  }
  const expectedStart = buildEventDateTime(
    localDateTimeToEpoch(input.appointment.date, input.appointment.time, input.timezone),
  )
  const expectedEnd = buildEventDateTime(
    new Date(expectedStart).getTime() + input.durationMinutes * 60_000,
  )
  const privateProperties = event.extendedProperties?.private
  if (
    event.id !== input.eventId ||
    event.status === 'cancelled' ||
    privateProperties?.appointmentId !== input.appointment._id.toString() ||
    privateProperties.tenantSlug !== input.tenantSlug ||
    privateProperties.calendarEventKind !== 'hold' ||
    event.transparency === 'transparent' ||
    event.start?.dateTime !== expectedStart ||
    event.end?.dateTime !== expectedEnd
  ) {
    throw new Error('Google Calendar hold is incompatible')
  }

  await sendCalendarEvent({
    accessToken,
    appointment: {
      ...input.appointment,
      calendarEventKind: 'appointment',
      calendarSync: {
        ...(input.appointment.calendarSync ?? { status: 'processing', attempts: 0 }),
        eventId: input.eventId,
        eventKind: 'appointment',
      },
    },
    timezone: input.timezone,
    durationMinutes: input.durationMinutes,
    includePatientDetailsInDescription: input.includePatientDetailsInDescription,
    includeClinicNameInTitle: input.includeClinicNameInTitle,
    includeSpecialtyInTitle: input.includeSpecialtyInTitle,
    includePatientNameInTitle: input.includePatientNameInTitle,
    timeoutMs: 5_000,
  })
  invalidateCalendarAvailabilityCache({
    tenantSlug: input.tenantSlug,
    professionalId: input.professionalId,
    date: input.appointment.date,
  })
}

function isConnectedCalendar(
  connection: IProfessionalCalendarConnection | null,
): connection is IProfessionalCalendarConnection {
  return (
    connection !== null &&
    (connection.status === undefined || connection.status === 'connected') &&
    connection.revocationRequestedAt === undefined
  )
}

async function processConnection(
  connection: IProfessionalCalendarConnection,
  tenantTimezone: string,
  includePatientDetailsInDescription: boolean,
  includeClinicNameInTitle: boolean,
  includeSpecialtyInTitle: boolean,
  includePatientNameInTitle: boolean,
): Promise<void> {
  const activeConnection = await findProfessionalCalendarConnection(
    connection.tenantSlug,
    connection.professionalId,
  )
  if (!isConnectedCalendar(activeConnection)) return

  if (!isValidIanaTimezone(tenantTimezone)) {
    logger.warn(
      {
        event: 'calendar.sync.invalid_tenant_timezone',
        tenantSlug: connection.tenantSlug,
        professionalId: connection.professionalId,
      },
      'Google Calendar sync skipped because tenant timezone is invalid',
    )
    return
  }
  const catalog = await getOperationalCatalog(connection.tenantSlug)
  await initializeActiveCalendarAppointments({
    tenantSlug: connection.tenantSlug,
    professionalId: connection.professionalId,
    limit: 100,
    tenantTimezone,
  })
  const connectionAfterInitialization = await findProfessionalCalendarConnection(
    connection.tenantSlug,
    connection.professionalId,
  )
  if (!isConnectedCalendar(connectionAfterInitialization)) {
    await disconnectProfessionalAppointments(connection.tenantSlug, connection.professionalId)
    return
  }

  let batchAccessToken: string | undefined
  for (let processed = 0; processed < MAX_JOBS_PER_CONNECTION; processed += 1) {
    const connectionBeforeClaim = await findProfessionalCalendarConnection(
      connection.tenantSlug,
      connection.professionalId,
    )
    if (!isConnectedCalendar(connectionBeforeClaim)) return

    const now = new Date()
    const appointment = await claimCalendarSyncAppointment({
      tenantSlug: connection.tenantSlug,
      professionalId: connection.professionalId,
      now,
      staleBefore: new Date(now.getTime() - PROCESSING_LEASE_MS),
      maxAttempts: MAX_ATTEMPTS,
      includePatientDetails: includePatientDetailsInDescription || includePatientNameInTitle,
      includeSpecialty: includeSpecialtyInTitle || includePatientDetailsInDescription,
      includeClinic: includeClinicNameInTitle,
    })
    if (!appointment) return
    const connectionBeforeRequest = await findProfessionalCalendarConnection(
      connection.tenantSlug,
      connection.professionalId,
    )
    if (!isConnectedCalendar(connectionBeforeRequest)) {
      await markCalendarSyncDisconnected(connection.tenantSlug, appointment._id)
      return
    }

    const leaseId = randomUUID()
    const leaseStartedAt = new Date()
    const leaseAcquired = await acquireProfessionalCalendarSyncLease({
      tenantSlug: connection.tenantSlug,
      professionalId: connection.professionalId,
      leaseId,
      now: leaseStartedAt,
      leaseUntil: new Date(leaseStartedAt.getTime() + CALENDAR_SYNC_LEASE_MS),
    })
    if (!leaseAcquired) {
      const currentConnection = await findProfessionalCalendarConnection(
        connection.tenantSlug,
        connection.professionalId,
      )
      if (isConnectedCalendar(currentConnection)) {
        await requeueCalendarSyncClaim({
          tenantSlug: connection.tenantSlug,
          appointmentId: appointment._id,
          attempts: appointment.calendarSync?.attempts ?? 1,
          now: new Date(),
        })
      } else {
        await markCalendarSyncDisconnected(connection.tenantSlug, appointment._id)
      }
      return
    }

    try {
      try {
        const timezone = appointment.calendarSync?.timezone ?? tenantTimezone
        const service = catalog?.services.find((item) => item.id === appointment.serviceId)
        const specialtyName =
          appointment.offerSnapshot?.specialtyName ??
          catalog?.specialties.find((item) => item.id === appointment.specialtyId)?.name
        const clinicName =
          appointment.offerSnapshot?.unitName ??
          catalog?.units.find((item) => item.id === appointment.unitId)?.name
        batchAccessToken ??= await refreshProfessionalCalendarAccessToken(connectionBeforeRequest)
        const connectionBeforeEvent = await findProfessionalCalendarConnection(
          connection.tenantSlug,
          connection.professionalId,
        )
        if (!isConnectedCalendar(connectionBeforeEvent)) {
          await markCalendarSyncDisconnected(connection.tenantSlug, appointment._id)
          return
        }
        const leaseRenewedAt = new Date()
        const leaseRenewed = await renewProfessionalCalendarSyncLease({
          tenantSlug: connection.tenantSlug,
          professionalId: connection.professionalId,
          leaseId,
          now: leaseRenewedAt,
          leaseUntil: new Date(leaseRenewedAt.getTime() + CALENDAR_SYNC_LEASE_MS),
        })
        if (!leaseRenewed) {
          const currentConnection = await findProfessionalCalendarConnection(
            connection.tenantSlug,
            connection.professionalId,
          )
          if (isConnectedCalendar(currentConnection)) {
            await requeueCalendarSyncClaim({
              tenantSlug: connection.tenantSlug,
              appointmentId: appointment._id,
              attempts: appointment.calendarSync?.attempts ?? 1,
              now: new Date(),
            })
          } else {
            await markCalendarSyncDisconnected(connection.tenantSlug, appointment._id)
          }
          return
        }
        const eventId = await sendCalendarEvent({
          accessToken: batchAccessToken,
          appointment: {
            ...appointment,
            ...(clinicName ? { clinicName } : {}),
            ...(specialtyName ? { specialtyName } : {}),
            calendarEventKind: appointment.calendarSync?.eventKind ?? 'appointment',
          },
          timezone,
          durationMinutes: service?.durationMinutes ?? 30,
          includePatientDetailsInDescription,
          includeClinicNameInTitle,
          includeSpecialtyInTitle,
          includePatientNameInTitle,
        })
        if (
          appointment.calendarSync?.operation === 'move' &&
          appointment.calendarSync.previousProfessionalId === connection.professionalId
        ) {
          await markCalendarSyncMoved(
            connection.tenantSlug,
            appointment._id,
            connection.professionalId,
          )
        } else {
          await markCalendarSyncSucceeded(connection.tenantSlug, appointment._id, eventId)
          invalidateCalendarAvailabilityCache({
            tenantSlug: connection.tenantSlug,
            professionalId: connection.professionalId,
            date: appointment.date,
          })
        }
      } catch (error) {
        invalidateCalendarAvailabilityCache({
          tenantSlug: connection.tenantSlug,
          professionalId: connection.professionalId,
          date: appointment.date,
        })
        const nextAttemptAt = getRetryTime(appointment.calendarSync?.attempts ?? 1, now)
        await markCalendarSyncFailed({
          tenantSlug: connection.tenantSlug,
          appointmentId: appointment._id,
          attempts: appointment.calendarSync?.attempts ?? 1,
          ...(nextAttemptAt ? { nextAttemptAt } : {}),
        })
        logger.warn(
          {
            event: 'calendar.sync.attempt_failed',
            tenantSlug: connection.tenantSlug,
            professionalId: connection.professionalId,
            attempt: appointment.calendarSync?.attempts ?? 1,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          },
          'Google Calendar event synchronization attempt failed',
        )
        if (!batchAccessToken) return
      }
    } finally {
      await releaseProfessionalCalendarSyncLease({
        tenantSlug: connection.tenantSlug,
        professionalId: connection.professionalId,
        leaseId,
        now: new Date(),
      })
    }
  }
}

async function processRevocations(tenantSlugs: string[]): Promise<void> {
  const now = new Date()
  await completeExpiredRequestedProfessionalCalendarRevocations(tenantSlugs, now)
  await failExhaustedCalendarRevocationLeases({
    tenantSlugs,
    staleBefore: new Date(now.getTime() - PROCESSING_LEASE_MS),
    maxAttempts: MAX_ATTEMPTS,
  })

  for (let processed = 0; processed < MAX_REVOCATION_JOBS_PER_BATCH; processed += 1) {
    const attemptTime = new Date()
    const job = await claimCalendarRevocationJob({
      tenantSlugs,
      now: attemptTime,
      staleBefore: new Date(attemptTime.getTime() - PROCESSING_LEASE_MS),
      maxAttempts: MAX_ATTEMPTS,
    })
    if (!job) return

    try {
      await revokeProfessionalCalendarTokenAtGoogle(job)
      await finishCalendarRevocationJob(job.tenantSlug, job.professionalId)
      logger.info(
        {
          event: 'calendar.professional.revoked',
          tenantSlug: job.tenantSlug,
          professionalId: job.professionalId,
        },
        'Google Calendar access revoked',
      )
    } catch {
      const nextAttemptAt =
        job.revocationAttempts >= MAX_ATTEMPTS
          ? undefined
          : new Date(
              Date.now() +
                Math.min(
                  INITIAL_RETRY_DELAY_MS * 2 ** (job.revocationAttempts - 1),
                  MAX_RETRY_DELAY_MS,
                ),
            )
      await failCalendarRevocationJob({
        tenantSlug: job.tenantSlug,
        professionalId: job.professionalId,
        attempts: job.revocationAttempts,
        ...(nextAttemptAt ? { nextAttemptAt } : {}),
      })
      logger.warn(
        {
          event: 'calendar.professional.revocation_failed',
          tenantSlug: job.tenantSlug,
          professionalId: job.professionalId,
          attempt: job.revocationAttempts,
        },
        'Google Calendar revocation attempt failed',
      )
    }
  }
}

export async function runCalendarSyncBatch(): Promise<void> {
  if (batchRunning || !isGoogleCalendarServiceConfigured()) return
  batchRunning = true
  try {
    const tenants = await loadAllTenantConfigs()
    const configsBySlug = new Map(tenants.map((tenant) => [tenant.slug, tenant]))
    await processRevocations([...configsBySlug.keys()])
    const connections: IProfessionalCalendarConnection[] = []
    let afterId: string | undefined
    let hasMore = true
    while (hasMore) {
      const page = await listProfessionalCalendarConnections(
        [...configsBySlug.keys()],
        afterId,
        100,
      )
      connections.push(...page)
      hasMore = page.length === 100
      if (hasMore) {
        afterId = page[page.length - 1]?._id.toString()
        if (!afterId) hasMore = false
      }
    }
    for (const connection of connections) {
      const tenantConfig = configsBySlug.get(connection.tenantSlug)
      if (!tenantConfig?.timezone) continue
      try {
        await processConnection(
          connection,
          tenantConfig.timezone,
          tenantConfig.googleCalendar?.includePatientDetailsInDescription === true,
          tenantConfig.googleCalendar?.includeClinicNameInTitle === true,
          tenantConfig.googleCalendar?.includeSpecialtyInTitle === true,
          tenantConfig.googleCalendar?.includePatientNameInTitle === true,
        )
      } catch (error) {
        logger.warn(
          {
            event: 'calendar.sync.connection_failed',
            tenantSlug: connection.tenantSlug,
            professionalId: connection.professionalId,
            error: error instanceof Error ? error.message : String(error),
          },
          'Google Calendar connection sync failed; continuing with remaining connections',
        )
      }
    }
  } catch (error) {
    logger.warn(
      {
        event: 'calendar.sync.batch_failed',
        error: error instanceof Error ? error.message : String(error),
      },
      'Google Calendar sync batch failed',
    )
  } finally {
    batchRunning = false
  }
}

export function startCalendarSyncWorker(intervalMs = 15_000): NodeJS.Timeout {
  const timer = setInterval(() => {
    void runCalendarSyncBatch()
  }, intervalMs)
  timer.unref()
  return timer
}

export function resetCalendarSyncWorkerForTests(): void {
  batchRunning = false
}

export { type IProfessionalCalendarConnection }
