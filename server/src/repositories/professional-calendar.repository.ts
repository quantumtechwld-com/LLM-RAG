import { createHash } from 'node:crypto'
import { Types, type QueryFilter } from 'mongoose'
import {
  ProfessionalCalendarConnectionModel,
  ProfessionalCalendarOAuthStateModel,
  type IProfessionalCalendarConnection,
  type IEncryptedCalendarSecret,
} from '@models/professional-calendar.model'
import { AppointmentModel, type IAppointment } from '@models/appointment.model'

export interface NewCalendarOAuthState {
  state: string
  tenantSlug: string
  professionalId: string
  actorId: string
  encryptedCodeVerifier: IEncryptedCalendarSecret
  expiresAt: Date
}

export interface CalendarSyncJob {
  _id: Types.ObjectId
  tenantSlug: string
  professionalId: string
  paciente?: string
  telefone?: string
  specialtyId?: string
  specialtyName?: string
  clinicName?: string
  calendarEventKind?: 'hold' | 'appointment'
  serviceId?: string
  unitId?: string
  offerSnapshot?: { serviceName?: string; specialtyName?: string; unitName?: string }
  date: string
  time: string
  status: 'active' | 'cancelled'
  calendarSync?: {
    status: string
    eventId?: string
    timezone?: string
    attempts: number
    operation?: 'upsert' | 'delete' | 'move'
    previousProfessionalId?: string
    eventKind?: 'hold' | 'appointment'
    eventAttempt?: number
  }
}

export function deterministicCalendarEventId(
  appointmentId: Types.ObjectId,
  attempt: number,
): string {
  return `demo${appointmentId.toString()}${attempt > 0 ? `r${attempt}` : ''}`
}

export async function rotateCalendarEventIdForRetry(input: {
  tenantSlug: string
  appointmentId: Types.ObjectId
  currentEventId: string
}): Promise<string> {
  const updated = await AppointmentModel.findOneAndUpdate(
    {
      _id: input.appointmentId,
      tenantSlug: input.tenantSlug,
      'calendarSync.eventId': input.currentEventId,
    },
    [
      {
        $set: {
          'calendarSync.eventAttempt': {
            $add: [{ $ifNull: ['$calendarSync.eventAttempt', 0] }, 1],
          },
        },
      },
      {
        $set: {
          'calendarSync.eventId': {
            $concat: [
              'demo',
              { $toString: '$_id' },
              'r',
              { $toString: '$calendarSync.eventAttempt' },
            ],
          },
        },
      },
    ],
    { new: true },
  )
    .select('calendarSync.eventId')
    .lean()
    .exec()
  const eventId = updated?.calendarSync?.eventId
  if (!eventId || !/^[a-v0-9]{5,1024}$/.test(eventId)) {
    throw new Error('Unable to persist a valid replacement Google Calendar event id')
  }
  return eventId
}

export async function persistCalendarEventId(input: {
  tenantSlug: string
  appointmentId: Types.ObjectId
  eventId: string
}): Promise<void> {
  await AppointmentModel.updateOne(
    { _id: input.appointmentId, tenantSlug: input.tenantSlug },
    { $set: { 'calendarSync.eventId': input.eventId } },
  ).exec()
}

export interface CalendarRevocationJob {
  tenantSlug: string
  professionalId: string
  encryptedRefreshToken: IEncryptedCalendarSecret
  revocationAttempts: number
}

export async function saveCalendarOAuthState(input: NewCalendarOAuthState): Promise<void> {
  await ProfessionalCalendarOAuthStateModel.create({
    stateHash: createHash('sha256').update(input.state).digest('hex'),
    tenantSlug: input.tenantSlug,
    professionalId: input.professionalId,
    actorId: input.actorId,
    encryptedCodeVerifier: input.encryptedCodeVerifier,
    expiresAt: input.expiresAt,
  })
}

export async function consumeCalendarOAuthState(
  state: string,
  now: Date,
): Promise<{
  tenantSlug: string
  professionalId: string
  actorId: string
  encryptedCodeVerifier: IEncryptedCalendarSecret
} | null> {
  const stateHash = createHash('sha256').update(state).digest('hex')
  const consumed = await ProfessionalCalendarOAuthStateModel.findOneAndDelete({
    stateHash,
    expiresAt: { $gt: now },
  })
    .select('tenantSlug professionalId actorId encryptedCodeVerifier')
    .lean()
    .exec()
  return consumed
    ? {
        tenantSlug: consumed.tenantSlug,
        professionalId: consumed.professionalId,
        actorId: consumed.actorId,
        encryptedCodeVerifier:
          consumed.encryptedCodeVerifier as unknown as IEncryptedCalendarSecret,
      }
    : null
}

export async function upsertProfessionalCalendarConnection(input: {
  tenantSlug: string
  professionalId: string
  googleSub: string
  email: string
  scopes: string[]
  encryptedRefreshToken: IEncryptedCalendarSecret
}): Promise<boolean> {
  try {
    const result = await ProfessionalCalendarConnectionModel.updateOne(
      {
        tenantSlug: input.tenantSlug,
        professionalId: input.professionalId,
        $and: [
          { $or: [{ status: 'connected' }, { status: { $exists: false } }] },
          { revocationRequestedAt: { $exists: false } },
          { syncLeaseId: { $exists: false } },
        ],
      },
      {
        $set: {
          googleSub: input.googleSub,
          email: input.email,
          emailVerified: true,
          scopes: input.scopes,
          encryptedRefreshToken: input.encryptedRefreshToken,
          status: 'connected',
          revocationAttempts: 0,
          connectedAt: new Date(),
        },
      },
      { upsert: true },
    ).exec()
    return result.acknowledged
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
      return false
    }
    throw error
  }
}

export async function findProfessionalCalendarConnection(
  tenantSlug: string,
  professionalId: string,
): Promise<IProfessionalCalendarConnection | null> {
  return ProfessionalCalendarConnectionModel.findOne({ tenantSlug, professionalId }).exec()
}

/**
 * Cancels a stale remote-revocation workflow before accepting a new OAuth grant.
 * The status transition is atomic so a claimed old job cannot remove the newly
 * connected record after the callback saves the replacement credentials.
 */
export async function invalidateProfessionalCalendarRevocation(
  tenantSlug: string,
  professionalId: string,
): Promise<boolean> {
  const result = await ProfessionalCalendarConnectionModel.updateOne(
    {
      tenantSlug,
      professionalId,
      $or: [
        { status: { $in: ['revocation_pending', 'revocation_processing', 'revocation_failed'] } },
        { revocationRequestedAt: { $exists: true } },
      ],
    },
    {
      $set: { status: 'connected', revocationAttempts: 0 },
      $unset: {
        revocationNextAttemptAt: 1,
        revocationLastAttemptAt: 1,
        revocationRequestedAt: 1,
        syncLeaseId: 1,
        syncLeaseUntil: 1,
      },
    },
  ).exec()
  return result.modifiedCount === 1
}

export async function setProfessionalCalendarAvailability(
  tenantSlug: string,
  professionalId: string,
  enabled: boolean,
): Promise<boolean> {
  const result = await ProfessionalCalendarConnectionModel.updateOne(
    {
      tenantSlug,
      professionalId,
      $or: [{ status: 'connected' }, { status: { $exists: false } }],
    },
    { $set: { availabilityEnabled: enabled } },
  ).exec()
  return result.matchedCount > 0
}

export async function acquireProfessionalCalendarSyncLease(input: {
  tenantSlug: string
  professionalId: string
  leaseId: string
  now: Date
  leaseUntil: Date
}): Promise<boolean> {
  const result = await ProfessionalCalendarConnectionModel.updateOne(
    {
      tenantSlug: input.tenantSlug,
      professionalId: input.professionalId,
      $and: [
        { $or: [{ status: 'connected' }, { status: { $exists: false } }] },
        { revocationRequestedAt: { $exists: false } },
        {
          $or: [
            { syncLeaseId: { $exists: false } },
            { syncLeaseUntil: { $exists: false } },
            { syncLeaseUntil: { $lte: input.now } },
          ],
        },
      ],
    },
    {
      $set: {
        status: 'connected',
        syncLeaseId: input.leaseId,
        syncLeaseUntil: input.leaseUntil,
      },
    },
  ).exec()
  return result.modifiedCount === 1
}

export async function renewProfessionalCalendarSyncLease(input: {
  tenantSlug: string
  professionalId: string
  leaseId: string
  now: Date
  leaseUntil: Date
}): Promise<boolean> {
  const result = await ProfessionalCalendarConnectionModel.updateOne(
    {
      tenantSlug: input.tenantSlug,
      professionalId: input.professionalId,
      status: 'connected',
      syncLeaseId: input.leaseId,
      syncLeaseUntil: { $gt: input.now },
      revocationRequestedAt: { $exists: false },
    },
    { $set: { syncLeaseUntil: input.leaseUntil } },
  ).exec()
  return result.modifiedCount === 1
}

export async function releaseProfessionalCalendarSyncLease(input: {
  tenantSlug: string
  professionalId: string
  leaseId: string
  now: Date
}): Promise<void> {
  await ProfessionalCalendarConnectionModel.updateOne(
    {
      tenantSlug: input.tenantSlug,
      professionalId: input.professionalId,
      syncLeaseId: input.leaseId,
    },
    { $unset: { syncLeaseId: 1, syncLeaseUntil: 1 } },
  ).exec()
  await completeRequestedProfessionalCalendarRevocation(
    input.tenantSlug,
    input.professionalId,
    input.now,
  )
}

export async function completeRequestedProfessionalCalendarRevocation(
  tenantSlug: string,
  professionalId: string,
  now: Date,
): Promise<boolean> {
  const result = await ProfessionalCalendarConnectionModel.updateOne(
    {
      tenantSlug,
      professionalId,
      status: 'connected',
      revocationRequestedAt: { $exists: true },
      $or: [
        { syncLeaseId: { $exists: false } },
        { syncLeaseUntil: { $exists: false } },
        { syncLeaseUntil: { $lte: now } },
      ],
    },
    {
      $set: {
        status: 'revocation_pending',
        revocationAttempts: 0,
        revocationNextAttemptAt: now,
      },
      $unset: {
        revocationLastAttemptAt: 1,
        revocationRequestedAt: 1,
        syncLeaseId: 1,
        syncLeaseUntil: 1,
      },
    },
  ).exec()
  return result.modifiedCount === 1
}

export async function completeExpiredRequestedProfessionalCalendarRevocations(
  tenantSlugs: string[],
  now: Date,
): Promise<void> {
  if (tenantSlugs.length === 0) return
  await ProfessionalCalendarConnectionModel.updateMany(
    {
      tenantSlug: { $in: tenantSlugs },
      status: 'connected',
      revocationRequestedAt: { $exists: true },
      $or: [
        { syncLeaseId: { $exists: false } },
        { syncLeaseUntil: { $exists: false } },
        { syncLeaseUntil: { $lte: now } },
      ],
    },
    {
      $set: {
        status: 'revocation_pending',
        revocationAttempts: 0,
        revocationNextAttemptAt: now,
      },
      $unset: {
        revocationLastAttemptAt: 1,
        revocationRequestedAt: 1,
        syncLeaseId: 1,
        syncLeaseUntil: 1,
      },
    },
  ).exec()
}

export async function findProfessionalCalendarConnectionSummary(
  tenantSlug: string,
  professionalId: string,
): Promise<{
  email: string
  emailVerified: boolean
  connectedAt: Date
  status?: IProfessionalCalendarConnection['status']
  scopes?: string[]
  availabilityEnabled: boolean
} | null> {
  const connection = await ProfessionalCalendarConnectionModel.findOne({
    tenantSlug,
    professionalId,
  })
    .select('email emailVerified connectedAt status scopes availabilityEnabled')
    .lean()
    .exec()
  return connection
    ? {
        email: connection.email,
        emailVerified: connection.emailVerified,
        connectedAt: connection.connectedAt,
        ...(connection.status ? { status: connection.status } : {}),
        ...(connection.scopes ? { scopes: connection.scopes } : {}),
        availabilityEnabled: connection.availabilityEnabled === true,
      }
    : null
}

export async function listProfessionalCalendarConnectionSummaries(tenantSlug: string): Promise<
  Array<{
    professionalId: string
    email: string
    emailVerified: boolean
    connectedAt: Date
    status?: IProfessionalCalendarConnection['status']
    scopes?: string[]
    availabilityEnabled: boolean
  }>
> {
  const connections = await ProfessionalCalendarConnectionModel.find({ tenantSlug })
    .select('professionalId email emailVerified connectedAt status scopes availabilityEnabled')
    .lean()
    .exec()
  return connections.map((connection) => ({
    professionalId: connection.professionalId,
    email: connection.email,
    emailVerified: connection.emailVerified,
    connectedAt: connection.connectedAt,
    ...(connection.status ? { status: connection.status } : {}),
    ...(connection.scopes ? { scopes: connection.scopes } : {}),
    availabilityEnabled: connection.availabilityEnabled === true,
  }))
}

export async function listProfessionalCalendarConnections(
  tenantSlugs: string[],
  afterId: string | undefined,
  limit: number,
): Promise<IProfessionalCalendarConnection[]> {
  if (tenantSlugs.length === 0) return []
  return ProfessionalCalendarConnectionModel.find({
    tenantSlug: { $in: tenantSlugs },
    $and: [
      { $or: [{ status: 'connected' }, { status: { $exists: false } }] },
      ...(afterId ? [{ _id: { $gt: afterId } }] : []),
    ],
  })
    .select(
      'tenantSlug professionalId email googleSub scopes encryptedRefreshToken connectedAt status',
    )
    .sort({ _id: 1 })
    .limit(limit)
    .exec()
}

export async function beginProfessionalCalendarRevocation(
  tenantSlug: string,
  professionalId: string,
  now: Date,
): Promise<IProfessionalCalendarConnection | null> {
  const requested = await ProfessionalCalendarConnectionModel.findOneAndUpdate(
    {
      tenantSlug,
      professionalId,
      status: 'connected',
      syncLeaseId: { $exists: true },
      syncLeaseUntil: { $gt: now },
      revocationRequestedAt: { $exists: false },
    },
    { $set: { revocationRequestedAt: now } },
    { new: true },
  )
    .select(
      'tenantSlug professionalId encryptedRefreshToken status revocationAttempts revocationRequestedAt syncLeaseId syncLeaseUntil',
    )
    .exec()
  if (requested) return requested

  const updated = await ProfessionalCalendarConnectionModel.findOneAndUpdate(
    {
      tenantSlug,
      professionalId,
      $and: [
        {
          $or: [
            { status: 'connected' },
            { status: 'revocation_failed' },
            { status: { $exists: false } },
          ],
        },
        {
          $or: [
            { syncLeaseId: { $exists: false } },
            { syncLeaseUntil: { $exists: false } },
            { syncLeaseUntil: { $lte: now } },
          ],
        },
      ],
    },
    {
      $set: {
        status: 'revocation_pending',
        revocationAttempts: 0,
        revocationNextAttemptAt: now,
      },
      $unset: {
        revocationLastAttemptAt: 1,
        revocationRequestedAt: 1,
        syncLeaseId: 1,
        syncLeaseUntil: 1,
      },
    },
    { new: true },
  )
    .select(
      'tenantSlug professionalId encryptedRefreshToken status revocationAttempts revocationRequestedAt syncLeaseId syncLeaseUntil',
    )
    .exec()
  if (updated) return updated
  return ProfessionalCalendarConnectionModel.findOne({ tenantSlug, professionalId })
    .select(
      'tenantSlug professionalId encryptedRefreshToken status revocationAttempts revocationRequestedAt syncLeaseId syncLeaseUntil',
    )
    .exec()
}

export async function claimCalendarRevocationJob(input: {
  tenantSlugs: string[]
  now: Date
  staleBefore: Date
  maxAttempts: number
}): Promise<CalendarRevocationJob | null> {
  if (input.tenantSlugs.length === 0) return null
  const claimed = await ProfessionalCalendarConnectionModel.findOneAndUpdate(
    {
      tenantSlug: { $in: input.tenantSlugs },
      revocationAttempts: { $lt: input.maxAttempts },
      $and: [
        {
          $or: [
            {
              status: 'revocation_pending',
              revocationNextAttemptAt: { $lte: input.now },
            },
            {
              status: 'revocation_processing',
              revocationLastAttemptAt: { $lte: input.staleBefore },
            },
          ],
        },
        {
          $or: [{ syncLeaseId: { $exists: false } }, { syncLeaseUntil: { $lte: input.now } }],
        },
      ],
    },
    {
      $set: { status: 'revocation_processing', revocationLastAttemptAt: input.now },
      $inc: { revocationAttempts: 1 },
    },
    { new: true, sort: { revocationNextAttemptAt: 1, _id: 1 } },
  )
    .select('tenantSlug professionalId encryptedRefreshToken revocationAttempts')
    .lean()
    .exec()
  return claimed
    ? {
        tenantSlug: claimed.tenantSlug,
        professionalId: claimed.professionalId,
        encryptedRefreshToken: claimed.encryptedRefreshToken as unknown as IEncryptedCalendarSecret,
        revocationAttempts: claimed.revocationAttempts ?? 1,
      }
    : null
}

export async function failCalendarRevocationJob(input: {
  tenantSlug: string
  professionalId: string
  attempts: number
  nextAttemptAt?: Date
}): Promise<void> {
  await ProfessionalCalendarConnectionModel.updateOne(
    {
      tenantSlug: input.tenantSlug,
      professionalId: input.professionalId,
      status: 'revocation_processing',
    },
    {
      $set: {
        status: input.nextAttemptAt ? 'revocation_pending' : 'revocation_failed',
        ...(input.nextAttemptAt ? { revocationNextAttemptAt: input.nextAttemptAt } : {}),
        revocationAttempts: input.attempts,
      },
    },
  ).exec()
}

export async function finishCalendarRevocationJob(
  tenantSlug: string,
  professionalId: string,
): Promise<void> {
  await ProfessionalCalendarConnectionModel.deleteOne({
    tenantSlug,
    professionalId,
    status: 'revocation_processing',
  }).exec()
}

export async function failExhaustedCalendarRevocationLeases(input: {
  tenantSlugs: string[]
  staleBefore: Date
  maxAttempts: number
}): Promise<void> {
  if (input.tenantSlugs.length === 0) return
  await ProfessionalCalendarConnectionModel.updateMany(
    {
      tenantSlug: { $in: input.tenantSlugs },
      status: 'revocation_processing',
      revocationAttempts: { $gte: input.maxAttempts },
      revocationLastAttemptAt: { $lte: input.staleBefore },
    },
    { $set: { status: 'revocation_failed' } },
  ).exec()
}

export async function disconnectProfessionalAppointments(
  tenantSlug: string,
  professionalId: string,
): Promise<void> {
  await AppointmentModel.updateMany(
    { tenantSlug, professionalId, 'calendarSync.status': { $exists: true } },
    {
      $set: { 'calendarSync.status': 'disconnected' },
      $unset: {
        'calendarSync.eventId': 1,
        'calendarSync.nextAttemptAt': 1,
        'calendarSync.operation': 1,
      },
    },
  ).exec()
}

export async function markCalendarSyncDisconnected(
  tenantSlug: string,
  appointmentId: Types.ObjectId,
): Promise<void> {
  await AppointmentModel.updateOne(
    { _id: appointmentId, tenantSlug, 'calendarSync.status': 'processing' },
    {
      $set: { 'calendarSync.status': 'disconnected' },
      $unset: {
        'calendarSync.nextAttemptAt': 1,
        'calendarSync.operation': 1,
        'calendarSync.previousProfessionalId': 1,
      },
    },
  ).exec()
}

export async function requeueCalendarSyncClaim(input: {
  tenantSlug: string
  appointmentId: Types.ObjectId
  attempts: number
  now: Date
}): Promise<void> {
  await AppointmentModel.updateOne(
    {
      _id: input.appointmentId,
      tenantSlug: input.tenantSlug,
      'calendarSync.status': 'processing',
    },
    {
      $set: {
        'calendarSync.status': 'pending',
        'calendarSync.attempts': Math.max(0, input.attempts - 1),
        'calendarSync.nextAttemptAt': input.now,
      },
    },
  ).exec()
}

export async function initializeActiveCalendarAppointments(input: {
  tenantSlug: string
  professionalId: string
  limit: number
  tenantTimezone: string
}): Promise<void> {
  const candidates = await AppointmentModel.find({
    tenantSlug: input.tenantSlug,
    professionalId: input.professionalId,
    status: 'active',
    $or: [
      { calendarSync: { $exists: false } },
      { 'calendarSync.status': { $in: ['not_required', 'disconnected'] } },
      {
        'calendarSync.status': { $ne: 'disconnected' },
        'calendarSync.timezone': { $exists: false },
      },
    ],
  })
    .select('_id calendarSync')
    .limit(input.limit)
    .lean()
    .exec()
  if (candidates.length === 0) return

  await Promise.all(
    candidates.map((candidate) => {
      const timezone = candidate.calendarSync?.timezone ?? input.tenantTimezone
      const alreadyQueued =
        candidate.calendarSync &&
        candidate.calendarSync.status !== 'not_required' &&
        candidate.calendarSync.status !== 'disconnected'
      const update = alreadyQueued
        ? { $set: { 'calendarSync.timezone': timezone } }
        : {
            $set: {
              calendarSync: {
                status: 'pending',
                attempts: 0,
                operation: 'upsert',
                timezone,
              },
            },
          }
      return AppointmentModel.updateOne(
        {
          _id: candidate._id,
          tenantSlug: input.tenantSlug,
          professionalId: input.professionalId,
          status: 'active',
          $or: [
            { calendarSync: { $exists: false } },
            { 'calendarSync.status': { $in: ['not_required', 'disconnected'] } },
            {
              'calendarSync.status': { $ne: 'disconnected' },
              'calendarSync.timezone': { $exists: false },
            },
          ],
        },
        update,
      ).exec()
    }),
  )
}

export async function claimCalendarSyncAppointment(input: {
  tenantSlug: string
  professionalId: string
  now: Date
  staleBefore: Date
  maxAttempts: number
  includePatientDetails: boolean
  includeSpecialty: boolean
  includeClinic: boolean
}): Promise<CalendarSyncJob | null> {
  const candidateFilter: QueryFilter<IAppointment> = {
    tenantSlug: input.tenantSlug,
    'calendarSync.attempts': { $lt: input.maxAttempts },
    $or: [
      {
        professionalId: input.professionalId,
        status: 'active',
        'calendarSync.status': 'pending',
        'calendarSync.operation': { $ne: 'move' },
      },
      {
        professionalId: input.professionalId,
        status: 'active',
        'calendarSync.status': 'retry',
        'calendarSync.operation': { $ne: 'move' },
        'calendarSync.nextAttemptAt': { $lte: input.now },
      },
      {
        'calendarSync.previousProfessionalId': input.professionalId,
        status: 'active',
        'calendarSync.operation': 'move',
        'calendarSync.status': 'pending',
      },
      {
        'calendarSync.previousProfessionalId': input.professionalId,
        status: 'active',
        'calendarSync.operation': 'move',
        'calendarSync.status': 'retry',
        'calendarSync.nextAttemptAt': { $lte: input.now },
      },
      {
        'calendarSync.previousProfessionalId': input.professionalId,
        status: 'cancelled',
        'calendarSync.operation': 'delete',
        'calendarSync.status': 'pending',
      },
      {
        'calendarSync.previousProfessionalId': input.professionalId,
        status: 'cancelled',
        'calendarSync.operation': 'delete',
        'calendarSync.status': 'retry',
        'calendarSync.nextAttemptAt': { $lte: input.now },
      },
      {
        professionalId: input.professionalId,
        status: 'cancelled',
        'calendarSync.status': 'retry',
        'calendarSync.operation': 'delete',
        'calendarSync.previousProfessionalId': { $exists: false },
        'calendarSync.nextAttemptAt': { $lte: input.now },
      },
      {
        $or: [
          {
            professionalId: input.professionalId,
            status: 'active',
            'calendarSync.operation': { $ne: 'move' },
          },
          {
            professionalId: input.professionalId,
            status: 'cancelled',
            'calendarSync.previousProfessionalId': { $exists: false },
          },
          { 'calendarSync.previousProfessionalId': input.professionalId },
        ],
        'calendarSync.status': 'processing',
        'calendarSync.lastAttemptAt': { $lte: input.staleBefore },
      },
      {
        professionalId: input.professionalId,
        status: 'cancelled',
        'calendarSync.status': 'pending',
        'calendarSync.operation': 'delete',
        'calendarSync.previousProfessionalId': { $exists: false },
      },
    ],
  }
  const claimed = await AppointmentModel.findOneAndUpdate(
    candidateFilter,
    {
      $set: {
        'calendarSync.status': 'processing',
        'calendarSync.lastAttemptAt': input.now,
      },
      $inc: { 'calendarSync.attempts': 1 },
    },
    { new: true, sort: { date: 1, time: 1 } },
  )
    .select(
      [
        'tenantSlug professionalId serviceId unitId date time status calendarSync',
        ...(input.includeClinic ? ['unitId offerSnapshot.unitName'] : []),
        ...(input.includeSpecialty ? ['specialtyId offerSnapshot.specialtyName'] : []),
        ...(input.includePatientDetails ? ['paciente telefone'] : []),
      ].join(' '),
    )
    .lean()
    .exec()
  return claimed as unknown as CalendarSyncJob | null
}

export async function failExhaustedCalendarSyncLeases(input: {
  tenantSlug: string
  professionalId: string
  staleBefore: Date
  maxAttempts: number
}): Promise<void> {
  await AppointmentModel.updateMany(
    {
      tenantSlug: input.tenantSlug,
      $or: [
        { professionalId: input.professionalId },
        { 'calendarSync.previousProfessionalId': input.professionalId },
      ],
      'calendarSync.status': 'processing',
      'calendarSync.attempts': { $gte: input.maxAttempts },
      'calendarSync.lastAttemptAt': { $lte: input.staleBefore },
    },
    {
      $set: { 'calendarSync.status': 'failed' },
      $unset: { 'calendarSync.nextAttemptAt': 1 },
    },
  ).exec()
}

export async function markCalendarSyncSucceeded(
  tenantSlug: string,
  appointmentId: Types.ObjectId,
  eventId?: string,
): Promise<void> {
  const updated = await AppointmentModel.updateOne(
    { _id: appointmentId, tenantSlug, 'calendarSync.status': 'processing' },
    {
      $set: {
        'calendarSync.status': eventId ? 'synced' : 'not_required',
        ...(eventId ? { 'calendarSync.eventId': eventId } : {}),
      },
      $unset: {
        ...(!eventId ? { 'calendarSync.eventId': 1 } : {}),
        'calendarSync.nextAttemptAt': 1,
        'calendarSync.operation': 1,
      },
    },
  ).exec()
  if (updated.modifiedCount === 0 && eventId) {
    // A cancellation may race the provider create/update request. Persist the returned ID
    // onto its queued delete so the worker can remove the just-created Google event.
    await AppointmentModel.updateOne(
      {
        _id: appointmentId,
        tenantSlug,
        'calendarSync.status': 'pending',
        $or: [
          { status: 'cancelled', 'calendarSync.operation': 'delete' },
          { status: 'active', 'calendarSync.operation': 'move' },
        ],
      },
      { $set: { 'calendarSync.eventId': eventId } },
    ).exec()
  }
}

/** Marks the event created by the synchronous booking path and releases its appointment lock. */
export async function markCalendarSyncCreated(
  tenantSlug: string,
  appointmentId: string | Types.ObjectId,
  eventId: string,
  timezone: string,
): Promise<void> {
  const id = typeof appointmentId === 'string' ? new Types.ObjectId(appointmentId) : appointmentId
  await AppointmentModel.updateOne(
    { _id: id, tenantSlug, 'calendarSync.status': 'processing' },
    {
      $set: {
        'calendarSync.status': 'synced',
        'calendarSync.eventId': eventId,
        'calendarSync.timezone': timezone,
        'calendarSync.operation': 'upsert',
        'calendarSync.lastAttemptAt': new Date(),
      },
    },
  ).exec()
}

export async function markCalendarSyncMoved(
  tenantSlug: string,
  appointmentId: Types.ObjectId,
  previousProfessionalId: string,
): Promise<void> {
  await AppointmentModel.updateOne(
    {
      _id: appointmentId,
      tenantSlug,
      status: 'active',
      'calendarSync.status': 'processing',
      'calendarSync.operation': 'move',
      'calendarSync.previousProfessionalId': previousProfessionalId,
    },
    {
      $set: {
        'calendarSync.status': 'pending',
        'calendarSync.operation': 'upsert',
        'calendarSync.attempts': 0,
      },
      $unset: {
        'calendarSync.eventId': 1,
        'calendarSync.previousProfessionalId': 1,
        'calendarSync.nextAttemptAt': 1,
      },
    },
  ).exec()
}

export async function markCalendarSyncFailed(input: {
  tenantSlug: string
  appointmentId: Types.ObjectId
  attempts: number
  nextAttemptAt?: Date
}): Promise<void> {
  await AppointmentModel.updateOne(
    { _id: input.appointmentId, tenantSlug: input.tenantSlug, 'calendarSync.status': 'processing' },
    {
      $set: {
        'calendarSync.status': input.nextAttemptAt ? 'retry' : 'failed',
        ...(input.nextAttemptAt ? { 'calendarSync.nextAttemptAt': input.nextAttemptAt } : {}),
        'calendarSync.attempts': input.attempts,
      },
    },
  ).exec()
}
