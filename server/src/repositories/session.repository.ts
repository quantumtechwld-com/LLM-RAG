import { SessionModel } from '@models/session.model'
import type { ISessionJourney, SessionJourneyStage } from '@models/session.model'
import type { Message } from '@shared/types'

export async function findOrCreateWhatsAppSession(
  tenantSlug: string,
  normalizedPhone: string,
): Promise<{ sessionId: string; actorKey: string }> {
  const sessionId = `whatsapp:${tenantSlug}:${normalizedPhone}`
  const actorKey = `whatsapp:${normalizedPhone}`
  await SessionModel.findOneAndUpdate(
    { sessionId, tenantSlug },
    {
      $setOnInsert: { sessionId, tenantSlug, actorKey, messages: [], channel: 'whatsapp' },
    },
    { upsert: true, setDefaultsOnInsert: true },
  ).exec()
  return { sessionId, actorKey }
}

// Returns null when session does not exist yet
export async function getSessionChannel(
  sessionId: string,
  tenantSlug: string,
): Promise<'web' | 'whatsapp' | null> {
  const session = await SessionModel.findOne({ sessionId, tenantSlug })
    .select({ channel: 1, _id: 0 })
    .lean()
    .exec()
  if (!session) return null
  return (session.channel as 'web' | 'whatsapp') ?? null
}

export interface SessionActorBinding {
  actorKey: string
}

export async function getSessionConsent(
  sessionId: string,
  tenantSlug: string,
  actorKey: string,
): Promise<boolean> {
  const session = await SessionModel.findOne({ sessionId, tenantSlug, actorKey })
    .select({ consentGiven: 1, _id: 0 })
    .lean()
    .exec()
  return session?.consentGiven === true
}

export async function recordSessionConsent(input: {
  sessionId: string
  tenantSlug: string
  actorKey: string
  channel: 'web' | 'whatsapp'
}): Promise<'created' | 'updated' | 'conflict'> {
  const existing = await SessionModel.findOne({
    sessionId: input.sessionId,
    tenantSlug: input.tenantSlug,
  })
    .select({ actorKey: 1, consentGiven: 1, _id: 0 })
    .lean()
    .exec()
  if (existing && existing.actorKey !== input.actorKey) return 'conflict'
  if (existing?.consentGiven === true) return 'updated'

  try {
    await SessionModel.findOneAndUpdate(
      { sessionId: input.sessionId, tenantSlug: input.tenantSlug, actorKey: input.actorKey },
      {
        $set: { consentGiven: true, consentAt: new Date(), channel: input.channel },
        $setOnInsert: {
          sessionId: input.sessionId,
          tenantSlug: input.tenantSlug,
          actorKey: input.actorKey,
          messages: [],
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    )
      .select({ _id: 1 })
      .exec()
  } catch (error) {
    if (error && typeof error === 'object' && (error as { code?: number }).code === 11000) {
      return 'conflict'
    }
    throw error
  }
  return existing ? 'updated' : 'created'
}

export interface SessionJourneyState {
  currentStage: SessionJourneyStage
  normalizedPhone?: string
  isPhoneVerified?: boolean
  specialty?: string
  startedAt: Date
  lastUpdatedAt: Date
  otpSentAt?: Date
  otpVerifiedAt?: Date
  appointmentReservedAt?: Date
  resolvedUnitId?: string
  resolvedSpecialtyId?: string
  resolvedProfessionalId?: string
  resolvedServiceId?: string
}

export interface UpdateSessionJourneyInput {
  currentStage?: SessionJourneyStage
  normalizedPhone?: string
  isPhoneVerified?: boolean
  specialty?: string
  otpSentAt?: Date
  otpVerifiedAt?: Date
  appointmentReservedAt?: Date
  resolvedUnitId?: string
  resolvedSpecialtyId?: string
  resolvedProfessionalId?: string
  resolvedServiceId?: string
}

function toJourneyState(journey?: ISessionJourney | null): SessionJourneyState | null {
  if (!journey) return null

  return {
    currentStage: journey.currentStage,
    ...(journey.normalizedPhone ? { normalizedPhone: journey.normalizedPhone } : {}),
    ...(journey.isPhoneVerified !== undefined ? { isPhoneVerified: journey.isPhoneVerified } : {}),
    ...(journey.specialty ? { specialty: journey.specialty } : {}),
    startedAt: journey.startedAt,
    lastUpdatedAt: journey.lastUpdatedAt,
    ...(journey.otpSentAt ? { otpSentAt: journey.otpSentAt } : {}),
    ...(journey.otpVerifiedAt ? { otpVerifiedAt: journey.otpVerifiedAt } : {}),
    ...(journey.appointmentReservedAt
      ? { appointmentReservedAt: journey.appointmentReservedAt }
      : {}),
    ...(journey.resolvedUnitId ? { resolvedUnitId: journey.resolvedUnitId } : {}),
    ...(journey.resolvedSpecialtyId ? { resolvedSpecialtyId: journey.resolvedSpecialtyId } : {}),
    ...(journey.resolvedProfessionalId
      ? { resolvedProfessionalId: journey.resolvedProfessionalId }
      : {}),
    ...(journey.resolvedServiceId ? { resolvedServiceId: journey.resolvedServiceId } : {}),
  }
}

function normalizePhone(telefone: string): string {
  return telefone.replace(/\D/g, '')
}

export async function getSessionStats(tenantSlug: string): Promise<{
  total: number
  last7days: Array<{ date: string; count: number }>
}> {
  const total = await SessionModel.countDocuments({ tenantSlug })

  const since = new Date()
  since.setDate(since.getDate() - 6)
  since.setHours(0, 0, 0, 0)

  const daily = await SessionModel.aggregate([
    { $match: { tenantSlug, createdAt: { $gte: since } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
    { $project: { _id: 0, date: '$_id', count: 1 } },
  ])

  return { total, last7days: daily as Array<{ date: string; count: number }> }
}

export async function getHistory(
  sessionId: string,
  tenantSlug: string,
  actorKey?: string,
): Promise<Message[]> {
  const session = await SessionModel.findOne({ sessionId, tenantSlug }).lean().exec()
  if (!session) return []
  if (actorKey && session.actorKey !== actorKey) return []
  return session.messages
}

export async function getSessionActorBinding(
  sessionId: string,
  tenantSlug: string,
): Promise<SessionActorBinding | null> {
  const session = await SessionModel.findOne({ sessionId, tenantSlug })
    .select({ actorKey: 1, _id: 0 })
    .lean()
    .exec()
  if (!session) return null
  return { actorKey: session.actorKey }
}

export async function getSessionJourney(
  sessionId: string,
  tenantSlug: string,
  actorKey?: string,
): Promise<SessionJourneyState | null> {
  const session = await SessionModel.findOne({ sessionId, tenantSlug })
    .select({ actorKey: 1, journey: 1, _id: 0 })
    .lean()
    .exec()
  if (!session) return null
  if (actorKey && session.actorKey !== actorKey) return null
  return toJourneyState(session.journey ?? null)
}

export async function updateSessionJourney(
  sessionId: string,
  tenantSlug: string,
  actorKey: string | undefined,
  input: UpdateSessionJourneyInput,
): Promise<'created' | 'updated' | 'conflict'> {
  const existing = await SessionModel.findOne({ sessionId, tenantSlug })
    .select({ actorKey: 1, journey: 1 })
    .lean()
    .exec()
  if (existing && actorKey && existing.actorKey !== actorKey) {
    return 'conflict'
  }

  const now = new Date()
  const previousJourney = existing?.journey
  const updatePayload: Record<string, unknown> = {
    'journey.currentStage': input.currentStage ?? previousJourney?.currentStage ?? 'started',
    'journey.startedAt': previousJourney?.startedAt ?? now,
    'journey.lastUpdatedAt': now,
  }

  if (input.normalizedPhone !== undefined) {
    updatePayload['journey.normalizedPhone'] = normalizePhone(input.normalizedPhone)
  }
  if (input.isPhoneVerified !== undefined) {
    updatePayload['journey.isPhoneVerified'] = input.isPhoneVerified
  }
  if (input.specialty !== undefined) {
    updatePayload['journey.specialty'] = input.specialty
  }
  if (input.otpSentAt !== undefined) {
    updatePayload['journey.otpSentAt'] = input.otpSentAt
  }
  if (input.otpVerifiedAt !== undefined) {
    updatePayload['journey.otpVerifiedAt'] = input.otpVerifiedAt
  }
  if (input.appointmentReservedAt !== undefined) {
    updatePayload['journey.appointmentReservedAt'] = input.appointmentReservedAt
  }
  if (input.resolvedUnitId !== undefined) {
    updatePayload['journey.resolvedUnitId'] = input.resolvedUnitId
  }
  if (input.resolvedSpecialtyId !== undefined) {
    updatePayload['journey.resolvedSpecialtyId'] = input.resolvedSpecialtyId
  }
  if (input.resolvedProfessionalId !== undefined) {
    updatePayload['journey.resolvedProfessionalId'] = input.resolvedProfessionalId
  }
  if (input.resolvedServiceId !== undefined) {
    updatePayload['journey.resolvedServiceId'] = input.resolvedServiceId
  }

  await SessionModel.findOneAndUpdate(
    { sessionId, tenantSlug },
    {
      $set: updatePayload,
      $setOnInsert: {
        actorKey: actorKey ?? `session:${tenantSlug}:${sessionId}`,
        sessionId,
        tenantSlug,
        messages: [],
      },
    },
    { upsert: true, setDefaultsOnInsert: true },
  ).exec()

  return existing ? 'updated' : 'created'
}

export async function appendMessage(
  sessionId: string,
  tenantSlug: string,
  actorKey: string,
  message: Message,
): Promise<'created' | 'updated' | 'conflict'> {
  const existing = await SessionModel.findOne({ sessionId, tenantSlug })
    .select({ actorKey: 1 })
    .lean()
    .exec()
  if (existing && existing.actorKey !== actorKey) {
    return 'conflict'
  }

  await SessionModel.findOneAndUpdate(
    { sessionId, tenantSlug },
    {
      $push: { messages: message },
      $setOnInsert: { actorKey, sessionId, tenantSlug },
    },
    { upsert: true, setDefaultsOnInsert: true },
  ).exec()

  return existing ? 'updated' : 'created'
}
