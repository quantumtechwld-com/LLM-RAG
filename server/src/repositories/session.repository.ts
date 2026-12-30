import { SessionModel } from '@models/session.model'
import type { QueryFilter } from 'mongoose'
import type {
  HandoffStatus,
  ISession,
  ISessionHandoffSummary,
  ISessionJourney,
  SessionJourneyStage,
} from '@models/session.model'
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
      $setOnInsert: {
        sessionId,
        tenantSlug,
        actorKey,
        messages: [],
        channel: 'whatsapp',
        handoffStatus: 'bot',
      },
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
  patientName?: string
  pendingPatientName?: string
  birthDate?: string
  birthDateVerifiedAt?: Date
  birthDateAttempts?: number
  isPhoneVerified?: boolean
  specialty?: string
  startedAt: Date
  lastUpdatedAt: Date
  otpSentAt?: Date
  otpVerifiedAt?: Date
  appointmentReservedAt?: Date
  resolvedUnitId?: string | null
  resolvedSpecialtyId?: string | null
  resolvedProfessionalId?: string | null
  resolvedServiceId?: string | null
  pendingProfessionalId?: string | null
  pendingSpecialtyId?: string | null
  pendingUnitId?: string | null
  pendingServiceId?: string | null
  pendingCatalogIntentUpdatedAt?: Date | null
  resolvedDate?: string | null
  resolvedTime?: string | null
  pendingTime?: string | null
  pendingTimeDate?: string | null
  pendingTimeExpiresAt?: Date | null
  pendingTimeAttempts?: number | null
  pendingPaymentReplacementAppointmentId?: string | null
  pendingPaymentReplacementDate?: string | null
  pendingPaymentReplacementTime?: string | null
  pendingPaymentReplacementExpiresAt?: Date | null
  paymentStateNoticeKey?: string | null
  scheduleOfferId?: string | null
  bookingFailureCount?: number | null
  pendingCatalogOptions?: Array<{ tipo: 'unidade' | 'servico'; id: string; name: string }>
}

export interface UpdateSessionJourneyInput {
  currentStage?: SessionJourneyStage
  normalizedPhone?: string
  patientName?: string
  pendingPatientName?: string | null
  birthDate?: string | null
  birthDateVerifiedAt?: Date | null
  birthDateAttempts?: number | null
  isPhoneVerified?: boolean
  specialty?: string
  otpSentAt?: Date
  otpVerifiedAt?: Date
  appointmentReservedAt?: Date
  resolvedUnitId?: string | null
  resolvedSpecialtyId?: string | null
  resolvedProfessionalId?: string | null
  resolvedServiceId?: string | null
  pendingProfessionalId?: string | null
  pendingSpecialtyId?: string | null
  pendingUnitId?: string | null
  pendingServiceId?: string | null
  pendingCatalogIntentUpdatedAt?: Date | null
  resolvedDate?: string | null
  resolvedTime?: string | null
  pendingTime?: string | null
  pendingTimeDate?: string | null
  pendingTimeExpiresAt?: Date | null
  pendingTimeAttempts?: number | null
  pendingPaymentReplacementAppointmentId?: string | null
  pendingPaymentReplacementDate?: string | null
  pendingPaymentReplacementTime?: string | null
  pendingPaymentReplacementExpiresAt?: Date | null
  paymentStateNoticeKey?: string | null
  scheduleOfferId?: string | null
  bookingFailureCount?: number | null
  pendingCatalogOptions?: Array<{ tipo: 'unidade' | 'servico'; id: string; name: string }> | null
}

function toJourneyState(journey?: ISessionJourney | null): SessionJourneyState | null {
  if (!journey) return null

  return {
    currentStage: journey.currentStage,
    ...(journey.normalizedPhone ? { normalizedPhone: journey.normalizedPhone } : {}),
    ...(journey.patientName ? { patientName: journey.patientName } : {}),
    ...(journey.pendingPatientName ? { pendingPatientName: journey.pendingPatientName } : {}),
    ...(journey.birthDate ? { birthDate: journey.birthDate } : {}),
    ...(journey.birthDateVerifiedAt ? { birthDateVerifiedAt: journey.birthDateVerifiedAt } : {}),
    ...(journey.birthDateAttempts !== undefined
      ? { birthDateAttempts: journey.birthDateAttempts }
      : {}),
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
    ...(journey.pendingProfessionalId
      ? { pendingProfessionalId: journey.pendingProfessionalId }
      : {}),
    ...(journey.pendingSpecialtyId ? { pendingSpecialtyId: journey.pendingSpecialtyId } : {}),
    ...(journey.pendingUnitId ? { pendingUnitId: journey.pendingUnitId } : {}),
    ...(journey.pendingServiceId ? { pendingServiceId: journey.pendingServiceId } : {}),
    ...(journey.pendingCatalogIntentUpdatedAt
      ? { pendingCatalogIntentUpdatedAt: journey.pendingCatalogIntentUpdatedAt }
      : {}),
    ...(journey.resolvedDate ? { resolvedDate: journey.resolvedDate } : {}),
    ...(journey.resolvedTime ? { resolvedTime: journey.resolvedTime } : {}),
    ...(journey.pendingTime ? { pendingTime: journey.pendingTime } : {}),
    ...(journey.pendingTimeDate ? { pendingTimeDate: journey.pendingTimeDate } : {}),
    ...(journey.pendingTimeExpiresAt ? { pendingTimeExpiresAt: journey.pendingTimeExpiresAt } : {}),
    ...(journey.pendingTimeAttempts !== undefined
      ? { pendingTimeAttempts: journey.pendingTimeAttempts }
      : {}),
    ...(journey.bookingFailureCount !== undefined
      ? { bookingFailureCount: journey.bookingFailureCount }
      : {}),
    ...(journey.pendingCatalogOptions?.length
      ? { pendingCatalogOptions: journey.pendingCatalogOptions }
      : {}),
    ...(journey.pendingPaymentReplacementAppointmentId
      ? { pendingPaymentReplacementAppointmentId: journey.pendingPaymentReplacementAppointmentId }
      : {}),
    ...(journey.pendingPaymentReplacementDate
      ? { pendingPaymentReplacementDate: journey.pendingPaymentReplacementDate }
      : {}),
    ...(journey.pendingPaymentReplacementTime
      ? { pendingPaymentReplacementTime: journey.pendingPaymentReplacementTime }
      : {}),
    ...(journey.pendingPaymentReplacementExpiresAt
      ? { pendingPaymentReplacementExpiresAt: journey.pendingPaymentReplacementExpiresAt }
      : {}),
    ...(journey.paymentStateNoticeKey
      ? { paymentStateNoticeKey: journey.paymentStateNoticeKey }
      : {}),
    ...(journey.scheduleOfferId ? { scheduleOfferId: journey.scheduleOfferId } : {}),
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
  return session.messages.map(({ createdAt: _createdAt, ...message }) => message)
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
  if (input.patientName !== undefined) {
    updatePayload['journey.patientName'] = input.patientName.trim()
  }
  if (input.pendingPatientName !== undefined && input.pendingPatientName !== null) {
    updatePayload['journey.pendingPatientName'] = input.pendingPatientName.trim()
  }
  if (input.birthDate !== undefined) {
    updatePayload['journey.birthDate'] = input.birthDate === null ? null : input.birthDate.trim()
  }
  if (input.birthDateVerifiedAt !== undefined)
    updatePayload['journey.birthDateVerifiedAt'] = input.birthDateVerifiedAt
  if (input.birthDateAttempts !== undefined)
    updatePayload['journey.birthDateAttempts'] = input.birthDateAttempts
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
  const unsetPayload: Record<string, 1> = {}
  for (const field of [
    'resolvedUnitId',
    'pendingPatientName',
    'resolvedSpecialtyId',
    'resolvedProfessionalId',
    'resolvedServiceId',
    'pendingProfessionalId',
    'pendingSpecialtyId',
    'pendingUnitId',
    'pendingServiceId',
    'pendingCatalogIntentUpdatedAt',
    'resolvedDate',
    'resolvedTime',
    'pendingTime',
    'pendingTimeDate',
    'pendingTimeExpiresAt',
    'pendingTimeAttempts',
    'bookingFailureCount',
    'pendingCatalogOptions',
    'scheduleOfferId',
  ] as const) {
    const value = input[field]
    if (value === null) unsetPayload[`journey.${field}`] = 1
    else if (value !== undefined) updatePayload[`journey.${field}`] = value
  }

  await SessionModel.findOneAndUpdate(
    { sessionId, tenantSlug },
    {
      $set: updatePayload,
      ...(Object.keys(unsetPayload).length > 0 ? { $unset: unsetPayload } : {}),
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

/** Atomically claims a short-lived time selection so two rapid turns cannot reserve it twice. */
export async function claimPendingAppointmentTime(input: {
  sessionId: string
  tenantSlug: string
  actorKey?: string
  time: string
  date: string
  now?: Date
}): Promise<boolean> {
  const now = input.now ?? new Date()
  const filter: QueryFilter<ISession> = {
    sessionId: input.sessionId,
    tenantSlug: input.tenantSlug,
    'journey.pendingTime': input.time,
    'journey.pendingTimeDate': input.date,
    'journey.pendingTimeExpiresAt': { $gt: now },
  }
  if (input.actorKey) filter.actorKey = input.actorKey

  const result = await SessionModel.updateOne(filter, {
    $unset: {
      'journey.pendingTime': 1,
      'journey.pendingTimeDate': 1,
      'journey.pendingTimeExpiresAt': 1,
      'journey.pendingTimeAttempts': 1,
    },
    $set: { 'journey.lastUpdatedAt': now },
  }).exec()
  return result.modifiedCount === 1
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

export async function reserveWhatsAppHumanMessage(input: {
  sessionId: string
  tenantSlug: string
  actorKey: string
  clientMessageId: string
  body: string
  actor: string
  senderType?: 'human' | 'bot'
}): Promise<{ reserved: boolean; existing?: { deliveryStatus?: string; messageSid?: string } }> {
  await reconcileWhatsAppPendingMessages(input.sessionId, input.tenantSlug)
  const existing = await SessionModel.findOne({
    sessionId: input.sessionId,
    tenantSlug: input.tenantSlug,
    messages: { $elemMatch: { clientMessageId: input.clientMessageId } },
  })
    .lean()
    .exec()
  if (existing) {
    const message = existing.messages.find((item) => item.clientMessageId === input.clientMessageId)
    return message ? { reserved: false, existing: message } : { reserved: false }
  }
  const result = await SessionModel.updateOne(
    {
      sessionId: input.sessionId,
      tenantSlug: input.tenantSlug,
      actorKey: input.actorKey,
      messages: { $not: { $elemMatch: { clientMessageId: input.clientMessageId } } },
    },
    {
      $push: {
        messages: {
          role: 'assistant',
          content: input.body,
          senderType: input.senderType ?? 'human',
          actor: input.actor,
          clientMessageId: input.clientMessageId,
          deliveryStatus: 'pending',
          createdAt: new Date(),
        },
      },
    },
  ).exec()
  return { reserved: result.modifiedCount === 1 }
}

export async function prepareExistingWhatsAppBotMessage(input: {
  sessionId: string
  tenantSlug: string
  clientMessageId: string
  body: string
  actor?: string
}): Promise<boolean> {
  const result = await SessionModel.updateOne(
    {
      sessionId: input.sessionId,
      tenantSlug: input.tenantSlug,
      messages: {
        $elemMatch: {
          role: 'assistant',
          senderType: 'bot',
          content: input.body,
          deliveryStatus: { $exists: false },
        },
      },
    },
    {
      $set: {
        'messages.$.clientMessageId': input.clientMessageId,
        'messages.$.deliveryStatus': 'pending',
        ...(input.actor ? { 'messages.$.actor': input.actor } : {}),
      },
    },
  ).exec()
  return result.modifiedCount === 1
}

export async function getWhatsAppBotMessageByClientMessageId(input: {
  sessionId: string
  tenantSlug: string
  clientMessageId: string
}): Promise<{
  content: string
  deliveryStatus?: 'pending' | 'sent' | 'failed' | 'delivery_unknown'
} | null> {
  const session = await SessionModel.findOne({
    sessionId: input.sessionId,
    tenantSlug: input.tenantSlug,
    'messages.clientMessageId': input.clientMessageId,
  })
    .lean()
    .exec()
  const message = session?.messages.find((item) => item.clientMessageId === input.clientMessageId)
  if (!message || message.senderType !== 'bot' || message.role !== 'assistant') return null
  return {
    content: message.content,
    ...(message.deliveryStatus ? { deliveryStatus: message.deliveryStatus } : {}),
  }
}

export const WHATSAPP_PENDING_MESSAGE_TIMEOUT_MS = 120_000

export async function reconcileWhatsAppPendingMessages(
  sessionId: string,
  tenantSlug: string,
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - WHATSAPP_PENDING_MESSAGE_TIMEOUT_MS)
  const result = await SessionModel.updateOne(
    {
      sessionId,
      tenantSlug,
      messages: { $elemMatch: { deliveryStatus: 'pending', createdAt: { $lt: cutoff } } },
    },
    {
      $set: {
        'messages.$[message].deliveryStatus': 'delivery_unknown',
        'messages.$[message].deliveryErrorCode': 'WHATSAPP_DELIVERY_UNKNOWN',
      },
    },
    {
      arrayFilters: [{ 'message.deliveryStatus': 'pending', 'message.createdAt': { $lt: cutoff } }],
    },
  ).exec()
  return result.modifiedCount
}

export async function reconcileWhatsAppPendingMessagesForTenant(
  tenantSlug: string,
): Promise<number> {
  const cutoff = new Date(Date.now() - WHATSAPP_PENDING_MESSAGE_TIMEOUT_MS)
  const result = await SessionModel.updateMany(
    {
      tenantSlug,
      channel: 'whatsapp',
      messages: { $elemMatch: { deliveryStatus: 'pending', createdAt: { $lt: cutoff } } },
    },
    {
      $set: {
        'messages.$[message].deliveryStatus': 'delivery_unknown',
        'messages.$[message].deliveryErrorCode': 'WHATSAPP_DELIVERY_UNKNOWN',
      },
    },
    {
      arrayFilters: [{ 'message.deliveryStatus': 'pending', 'message.createdAt': { $lt: cutoff } }],
    },
  ).exec()
  return result.modifiedCount
}

export async function finishWhatsAppHumanMessage(input: {
  sessionId: string
  tenantSlug: string
  clientMessageId: string
  status: 'sent' | 'failed' | 'delivery_unknown'
  messageSid?: string
  errorCode?: string
}): Promise<void> {
  const set: Record<string, unknown> = { 'messages.$.deliveryStatus': input.status }
  if (input.messageSid) set['messages.$.messageSid'] = input.messageSid
  if (input.errorCode) set['messages.$.deliveryErrorCode'] = input.errorCode
  await SessionModel.updateOne(
    {
      sessionId: input.sessionId,
      tenantSlug: input.tenantSlug,
      'messages.clientMessageId': input.clientMessageId,
    },
    { $set: set },
  ).exec()
}

export async function appendPaymentConfirmationIfAbsent(input: {
  sessionId: string
  tenantSlug: string
  actorKey: string
  key: string
  content: string
}): Promise<boolean> {
  const result = await SessionModel.updateOne(
    {
      sessionId: input.sessionId,
      tenantSlug: input.tenantSlug,
      actorKey: input.actorKey,
      messages: { $not: { $elemMatch: { paymentConfirmationKey: input.key } } },
    },
    {
      $push: {
        messages: {
          role: 'assistant',
          content: input.content,
          senderType: 'bot',
          paymentConfirmationKey: input.key,
          createdAt: new Date(),
        },
      },
    },
  ).exec()
  return result.modifiedCount > 0
}

export interface WhatsAppConversationListItem {
  sessionId: string
  tenantSlug: string
  phone: string
  handoffStatus: HandoffStatus
  pausedUntil?: Date
  assignedTo?: string
  summary?: { intent?: string; collectedData?: Record<string, string>; transferReason?: string }
  handoffSummary?: {
    intent?: string
    collectedData?: Record<string, string>
    transferReason?: string
  }
  lastMessage?: Message
  updatedAt: Date
}

interface WhatsAppSessionRecord {
  sessionId: string
  tenantSlug: string
  actorKey: string
  messages: Message[]
  handoffStatus?: HandoffStatus
  handoffPausedUntil?: Date
  handoffAssignedTo?: string
  handoffSummary?: ISessionHandoffSummary
  updatedAt: Date
}

function effectiveHandoffStatus(
  status: HandoffStatus | undefined,
  pausedUntil: Date | undefined,
): HandoffStatus {
  if (
    (status === 'human_active' || status === 'waiting_human') &&
    pausedUntil &&
    pausedUntil.getTime() <= Date.now()
  )
    return 'bot'
  return status ?? 'bot'
}

function mapConversation(doc: WhatsAppSessionRecord): WhatsAppConversationListItem {
  const status = effectiveHandoffStatus(doc.handoffStatus, doc.handoffPausedUntil)
  const lastMessage = doc.messages?.[doc.messages.length - 1]
  return {
    sessionId: doc.sessionId,
    tenantSlug: doc.tenantSlug,
    phone: doc.actorKey.replace(/^whatsapp:/, ''),
    handoffStatus: status,
    ...(doc.handoffPausedUntil ? { pausedUntil: doc.handoffPausedUntil } : {}),
    ...(doc.handoffAssignedTo ? { assignedTo: doc.handoffAssignedTo } : {}),
    ...(doc.handoffSummary ? { handoffSummary: doc.handoffSummary } : {}),
    ...(doc.handoffSummary ? { summary: doc.handoffSummary } : {}),
    ...(lastMessage ? { lastMessage } : {}),
    updatedAt: doc.updatedAt,
  }
}

export async function listWhatsAppConversations(
  tenantSlug: string,
  status?: HandoffStatus,
  page = 1,
  limit = 20,
): Promise<{ conversations: WhatsAppConversationListItem[]; total: number }> {
  await reconcileWhatsAppPendingMessagesForTenant(tenantSlug)
  const filter: Record<string, unknown> = { tenantSlug, channel: 'whatsapp' }
  if (status === 'waiting_human') {
    filter.$or = [
      { handoffStatus: 'waiting_human', handoffPausedUntil: { $gt: new Date() } },
      { handoffStatus: 'human_active', handoffPausedUntil: { $gt: new Date() } },
    ]
  } else if (status) filter.handoffStatus = status
  const [docs, total] = await Promise.all([
    SessionModel.find(filter)
      .sort({ updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean<WhatsAppSessionRecord[]>()
      .exec(),
    SessionModel.countDocuments(filter),
  ])
  return { conversations: docs.map(mapConversation), total }
}

export async function getWhatsAppConversation(
  sessionId: string,
  tenantSlug: string,
): Promise<WhatsAppSessionRecord | null> {
  await reconcileWhatsAppPendingMessages(sessionId, tenantSlug)
  return SessionModel.findOne({ sessionId, tenantSlug, channel: 'whatsapp' })
    .lean<WhatsAppSessionRecord>()
    .exec()
}

export async function setWhatsAppHandoff(
  sessionId: string,
  tenantSlug: string,
  nextStatus: HandoffStatus,
  actor: string,
  summary?: { intent?: string; collectedData?: Record<string, string>; transferReason?: string },
  slaMinutes = 8 * 60,
): Promise<WhatsAppSessionRecord | null> {
  const update: Record<string, unknown> = {
    handoffStatus: nextStatus,
    handoffLastTransitionReason:
      nextStatus === 'human_active' ? 'Assumido pela recepção' : 'Encerrado pela recepção',
    handoffAssignedTo: nextStatus === 'human_active' ? actor : undefined,
    handoffPausedUntil:
      nextStatus === 'human_active' ? new Date(Date.now() + slaMinutes * 60 * 1000) : undefined,
  }
  if (summary) update.handoffSummary = summary
  const eligibleFilter: QueryFilter<ISession> =
    nextStatus === 'human_active'
      ? {
          $or: [
            { handoffStatus: { $in: ['bot', 'waiting_human'] } },
            { handoffStatus: 'human_active', handoffPausedUntil: { $lte: new Date() } },
            { handoffStatus: { $exists: false } },
          ],
        }
      : {}
  return SessionModel.findOneAndUpdate(
    { sessionId, tenantSlug, channel: 'whatsapp', ...eligibleFilter },
    {
      $set: update,
      ...(nextStatus !== 'human_active'
        ? { $unset: { handoffAssignedTo: 1, handoffPausedUntil: 1, handoffNotificationSentAt: 1 } }
        : {}),
    },
    { new: true },
  )
    .lean<WhatsAppSessionRecord>()
    .exec()
}

export async function requestWhatsAppHumanHandoff(
  sessionId: string,
  tenantSlug: string,
  reasonCode: 'patient_request' | 'low_confidence' | 'manual' | 'outside_hours' | 'sla_expired',
  transitionReason: string,
  summary?: { intent?: string; collectedData?: Record<string, string>; transferReason?: string },
  slaDeadline?: Date,
): Promise<{ transitioned: boolean; session: WhatsAppSessionRecord | null }> {
  const now = new Date()
  const update: Record<string, unknown> = {
    handoffStatus: 'waiting_human',
    handoffReason: reasonCode,
    handoffLastTransitionReason: transitionReason,
    handoffRequestedAt: now,
    ...(slaDeadline ? { handoffPausedUntil: slaDeadline } : {}),
  }
  if (summary) update.handoffSummary = summary
  const session = await SessionModel.findOneAndUpdate(
    {
      sessionId,
      tenantSlug,
      channel: 'whatsapp',
      $or: [{ handoffStatus: 'bot' }, { handoffStatus: { $exists: false } }],
    },
    { $set: update, $unset: { handoffNotificationSentAt: 1 } },
    { new: true },
  )
    .lean<WhatsAppSessionRecord>()
    .exec()
  if (session) return { transitioned: true, session }
  return { transitioned: false, session: await getWhatsAppConversation(sessionId, tenantSlug) }
}

export async function claimWhatsAppHandoffNotification(
  sessionId: string,
  tenantSlug: string,
): Promise<boolean> {
  const result = await SessionModel.updateOne(
    { sessionId, tenantSlug, channel: 'whatsapp', handoffNotificationSentAt: { $exists: false } },
    { $set: { handoffNotificationSentAt: new Date() } },
  ).exec()
  return result.modifiedCount === 1
}

export async function claimWhatsAppLowConfidenceAlert(
  sessionId: string,
  tenantSlug: string,
): Promise<boolean> {
  const result = await SessionModel.updateOne(
    {
      sessionId,
      tenantSlug,
      channel: 'whatsapp',
      handoffLowConfidenceAlertedAt: { $exists: false },
    },
    { $set: { handoffLowConfidenceAlertedAt: new Date() } },
  ).exec()
  return result.modifiedCount === 1
}

export async function getWhatsAppHandoff(
  sessionId: string,
  tenantSlug: string,
): Promise<{ status: HandoffStatus; pausedUntil?: Date; expired?: boolean } | null> {
  const expired = await SessionModel.findOneAndUpdate(
    {
      sessionId,
      tenantSlug,
      channel: 'whatsapp',
      handoffStatus: { $in: ['waiting_human', 'human_active'] },
      handoffPausedUntil: { $lte: new Date() },
    },
    {
      $set: {
        handoffStatus: 'bot',
        handoffReason: 'sla_expired',
        handoffLastTransitionReason: 'SLA de atendimento expirado',
      },
      $unset: { handoffAssignedTo: 1, handoffPausedUntil: 1, handoffNotificationSentAt: 1 },
    },
    { new: false },
  )
    .lean()
    .exec()
  if (expired) return { status: 'bot', expired: true }
  const session = await SessionModel.findOne({ sessionId, tenantSlug, channel: 'whatsapp' })
    .select({ handoffStatus: 1, handoffPausedUntil: 1, _id: 0 })
    .lean()
    .exec()
  if (!session) return null
  return {
    status: effectiveHandoffStatus(session.handoffStatus, session.handoffPausedUntil),
    ...(session.handoffPausedUntil ? { pausedUntil: session.handoffPausedUntil } : {}),
  }
}
