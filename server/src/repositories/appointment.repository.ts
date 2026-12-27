import mongoose, { Types, type PipelineStage } from 'mongoose'
import {
  AppointmentModel,
  type IAppointment,
  type IAppointmentCommercialSnapshot,
  type IAppointmentOfferSnapshot,
  type IAppointmentWaitlistPromotion,
  type NoShowRisk,
} from '@models/appointment.model'
import { paginationSkip, type PaginationParams } from '@core/pagination'
import { logger } from '../logger'
import { invalidateCalendarAvailabilityCache } from '@services/google-calendar-availability.service'

export class AppointmentSlotConflictError extends Error {
  constructor(
    public readonly tenantSlug: string,
    public readonly slotId: string,
  ) {
    super(`Active appointment already exists for tenant ${tenantSlug} and slot ${slotId}`)
    this.name = 'AppointmentSlotConflictError'
  }
}

export function isActiveSlotConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }

  const duplicateKeyError = error as Partial<
    InstanceType<typeof mongoose.mongo.MongoServerError>
  > & {
    keyPattern?: Record<string, unknown>
    code?: number
    message?: string
  }

  if (duplicateKeyError.code !== 11000) {
    return false
  }

  const keyPattern = duplicateKeyError.keyPattern
  if (keyPattern?.['tenantSlug'] === 1 && keyPattern?.['slotId'] === 1) {
    return true
  }

  const message = duplicateKeyError.message ?? ''
  return (
    message.includes('uniq_bookable_appointment_slot_per_tenant') ||
    message.includes('uniq_active_appointment_slot_per_tenant') || // old name — safe to keep for backward compat during transition
    message.includes('tenantSlug_1_slotId_1') ||
    message.includes('dup key')
  )
}

// Colisão de shortCode: extremamente rara (o hook pre('validate') do modelo já verifica
// existência antes de gravar), mas o índice único é a garantia definitiva contra corridas
// concorrentes — se acontecer, o hook gera um novo candidato numa nova tentativa de criação
// (o objecto `data` de entrada nunca inclui shortCode, por isso repetir `.create(data)` é
// suficiente para obter um código diferente).
export function isShortCodeConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }

  const duplicateKeyError = error as Partial<
    InstanceType<typeof mongoose.mongo.MongoServerError>
  > & {
    keyPattern?: Record<string, unknown>
    code?: number
    message?: string
  }

  if (duplicateKeyError.code !== 11000) {
    return false
  }

  const keyPattern = duplicateKeyError.keyPattern
  if (keyPattern?.['tenantSlug'] === 1 && keyPattern?.['shortCode'] === 1) {
    return true
  }

  const message = duplicateKeyError.message ?? ''
  return (
    message.includes('uniq_appointment_shortcode_per_tenant') ||
    message.includes('tenantSlug_1_shortCode_1')
  )
}

async function queueCalendarOperationForExistingAppointment(
  tenantSlug: string,
  appointmentId: Types.ObjectId,
  operation: 'upsert' | 'delete',
): Promise<void> {
  try {
    await AppointmentModel.updateOne(
      {
        _id: appointmentId,
        tenantSlug,
        calendarSync: { $exists: true },
        'calendarSync.status': { $ne: 'disconnected' },
      },
      {
        $set: {
          'calendarSync.status': 'pending',
          'calendarSync.operation': operation,
          'calendarSync.attempts': 0,
        },
        $unset: {
          'calendarSync.nextAttemptAt': 1,
          'calendarSync.lastAttemptAt': 1,
        },
      },
    ).exec()
  } catch (error) {
    logger.error(
      {
        event: 'appointment.calendar_queue.failed',
        tenantSlug,
        appointmentId: String(appointmentId),
        operation,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      },
      'Falha ao enfileirar sincronização do Google Calendar; a operação principal continuará',
    )
  }
}

function atomicCancellationUpdate(): PipelineStage[] {
  return [
    {
      $set: {
        status: 'cancelled',
        waitlistPromotion: {
          state: 'pending',
          sourceId: { $toString: '$_id' },
          slotId: '$slotId',
          date: '$date',
          time: '$time',
          offer: {
            offerId: { $ifNull: ['$offerId', null] },
            unitId: { $ifNull: ['$unitId', null] },
            specialtyId: { $ifNull: ['$specialtyId', null] },
            professionalId: { $ifNull: ['$professionalId', null] },
            serviceId: { $ifNull: ['$serviceId', null] },
          },
          attempts: 0,
        },
      },
    },
  ]
}

export async function claimWaitlistPromotion(
  tenantSlug: string,
  sourceId: string,
  leaseId: string,
  now: Date,
  leaseExpiresAt: Date,
): Promise<IAppointmentWaitlistPromotion | null> {
  if (!Types.ObjectId.isValid(sourceId)) return null
  const doc = await AppointmentModel.findOneAndUpdate(
    {
      _id: new Types.ObjectId(sourceId),
      tenantSlug,
      status: 'cancelled',
      $or: [
        { 'waitlistPromotion.state': 'pending' },
        {
          'waitlistPromotion.state': 'processing',
          'waitlistPromotion.leaseExpiresAt': { $lte: now },
        },
        {
          'waitlistPromotion.state': 'active',
          $or: [
            { 'waitlistPromotion.leaseId': { $exists: false } },
            { 'waitlistPromotion.leaseExpiresAt': { $lte: now } },
          ],
        },
      ],
    },
    {
      $set: {
        'waitlistPromotion.state': 'processing',
        'waitlistPromotion.leaseId': leaseId,
        'waitlistPromotion.leaseExpiresAt': leaseExpiresAt,
      },
      $inc: { 'waitlistPromotion.attempts': 1 },
    },
    { new: true },
  )
    .select('+waitlistPromotion.leaseId')
    .lean()
    .exec()
  return doc?.waitlistPromotion ?? null
}

export async function listRecoverableWaitlistPromotions(
  now: Date,
  limit = 200,
): Promise<Array<{ tenantSlug: string; promotion: IAppointmentWaitlistPromotion }>> {
  const docs = await AppointmentModel.find({
    status: 'cancelled',
    $or: [
      { 'waitlistPromotion.state': 'pending' },
      {
        'waitlistPromotion.state': 'processing',
        'waitlistPromotion.leaseExpiresAt': { $lte: now },
      },
      {
        'waitlistPromotion.state': 'active',
        $or: [
          { 'waitlistPromotion.leaseId': { $exists: false } },
          { 'waitlistPromotion.leaseExpiresAt': { $lte: now } },
        ],
      },
    ],
  })
    .select('tenantSlug waitlistPromotion')
    .sort({ updatedAt: 1 })
    .limit(limit)
    .lean()
    .exec()
  return docs.flatMap((doc) =>
    doc.waitlistPromotion ? [{ tenantSlug: doc.tenantSlug, promotion: doc.waitlistPromotion }] : [],
  )
}

export async function completeWaitlistPromotionSource(
  tenantSlug: string,
  sourceId: string,
  state: 'completed' | 'skipped',
): Promise<boolean> {
  if (!Types.ObjectId.isValid(sourceId)) return false
  const result = await AppointmentModel.updateOne(
    {
      _id: new Types.ObjectId(sourceId),
      tenantSlug,
      status: 'cancelled',
      'waitlistPromotion.state': { $in: ['pending', 'processing', 'active'] },
    },
    {
      $set: { 'waitlistPromotion.state': state },
      $unset: {
        'waitlistPromotion.leaseId': 1,
        'waitlistPromotion.leaseExpiresAt': 1,
        'waitlistPromotion.activeEntryId': 1,
        'waitlistPromotion.activeOfferExpiresAt': 1,
      },
    },
  ).exec()
  return result.modifiedCount > 0
}

export async function updateWaitlistPromotion(
  tenantSlug: string,
  sourceId: string,
  leaseId: string,
  state: IAppointmentWaitlistPromotion['state'],
  activeEntryId?: string,
  activeOfferExpiresAt?: Date,
): Promise<boolean> {
  if (!Types.ObjectId.isValid(sourceId)) return false
  const set: Record<string, unknown> = { 'waitlistPromotion.state': state }
  const unset: Record<string, 1> = {
    'waitlistPromotion.leaseId': 1,
    'waitlistPromotion.leaseExpiresAt': 1,
  }
  if (state === 'active' && activeEntryId && activeOfferExpiresAt) {
    set['waitlistPromotion.activeEntryId'] = activeEntryId
    set['waitlistPromotion.activeOfferExpiresAt'] = activeOfferExpiresAt
  } else {
    unset['waitlistPromotion.activeEntryId'] = 1
    unset['waitlistPromotion.activeOfferExpiresAt'] = 1
  }
  const result = await AppointmentModel.updateOne(
    {
      _id: new Types.ObjectId(sourceId),
      tenantSlug,
      status: 'cancelled',
      'waitlistPromotion.leaseId': leaseId,
    },
    { $set: set, $unset: unset },
  ).exec()
  return result.modifiedCount > 0
}

async function queueCalendarMoveForExistingAppointment(
  tenantSlug: string,
  appointmentId: Types.ObjectId,
  previousProfessionalId: string,
): Promise<void> {
  try {
    await AppointmentModel.updateOne(
      {
        _id: appointmentId,
        tenantSlug,
        calendarSync: { $exists: true },
        'calendarSync.status': { $ne: 'disconnected' },
      },
      {
        $set: {
          'calendarSync.status': 'pending',
          'calendarSync.operation': 'move',
          'calendarSync.previousProfessionalId': previousProfessionalId,
          'calendarSync.attempts': 0,
        },
        $unset: {
          'calendarSync.nextAttemptAt': 1,
          'calendarSync.lastAttemptAt': 1,
        },
      },
    ).exec()
  } catch (error) {
    logger.error(
      {
        event: 'appointment.calendar_queue.failed',
        tenantSlug,
        appointmentId: String(appointmentId),
        operation: 'move',
        errorName: error instanceof Error ? error.name : 'UnknownError',
      },
      'Falha ao enfileirar mudança do Google Calendar; a operação principal continuará',
    )
  }
}

const MAX_SHORT_CODE_CREATE_ATTEMPTS = 3

export async function createAppointment(data: {
  tenantSlug: string
  slotId: string
  proposalId?: string
  proposalSessionId?: string
  proposalActorKey?: string
  proposalChannel?: 'web' | 'whatsapp'
  paciente: string
  date: string
  time: string
  telefone?: string
  unidade?: string
  offerId?: string
  unitId?: string
  specialtyId?: string
  professionalId?: string
  serviceId?: string
  offerSnapshot?: IAppointmentOfferSnapshot
  commercialSnapshot?: IAppointmentCommercialSnapshot
  paymentRequiredAtBooking?: boolean
  noShowScore?: number
  noShowRisk?: NoShowRisk
  noShowFactors?: string[]
  calendarSync?: NonNullable<IAppointment['calendarSync']>
  // when payment is mandatory the appointment must be created directly in pending_payment
  initialStatus?: 'pending_payment' | 'active'
}): Promise<{ id: string; shortCode: string }> {
  await AppointmentModel.init()
  const { initialStatus, ...rest } = data
  const docData = initialStatus ? { ...rest, status: initialStatus } : rest
  for (let attempt = 1; attempt <= MAX_SHORT_CODE_CREATE_ATTEMPTS; attempt++) {
    try {
      const doc = await AppointmentModel.create(docData)
      if (doc.professionalId) {
        invalidateCalendarAvailabilityCache({
          tenantSlug: doc.tenantSlug,
          professionalId: doc.professionalId,
          date: doc.date,
        })
      }
      return { id: doc._id.toString(), shortCode: doc.shortCode }
    } catch (error) {
      if (isActiveSlotConflict(error)) {
        throw new AppointmentSlotConflictError(data.tenantSlug, data.slotId)
      }
      if (isShortCodeConflict(error) && attempt < MAX_SHORT_CODE_CREATE_ATTEMPTS) {
        continue
      }
      throw error
    }
  }
  throw new Error('createAppointment: número máximo de tentativas de geração de shortCode excedido')
}

export async function getAppointmentByProposalId(
  tenantSlug: string,
  proposalId: string,
  scope?: { sessionId: string; actorKey: string; channel: 'web' | 'whatsapp' },
): Promise<Pick<
  IAppointment,
  | '_id'
  | 'shortCode'
  | 'status'
  | 'commercialSnapshot'
  | 'paymentRequiredAtBooking'
  | 'calendarSync'
  | 'offerSnapshot'
  | 'noShowScore'
  | 'noShowRisk'
  | 'noShowFactors'
> | null> {
  return AppointmentModel.findOne({
    tenantSlug,
    proposalId,
    ...(scope
      ? {
          proposalSessionId: scope.sessionId,
          proposalActorKey: scope.actorKey,
          proposalChannel: scope.channel,
        }
      : {}),
  })
    .select(
      '_id shortCode status commercialSnapshot paymentRequiredAtBooking offerSnapshot noShowScore noShowRisk noShowFactors',
    )
    .lean()
    .exec()
}

export async function isSlotBooked(tenantSlug: string, slotId: string): Promise<boolean> {
  const count = await AppointmentModel.countDocuments({
    tenantSlug,
    slotId,
    status: { $in: ['active', 'pending_payment'] },
  })
  return count > 0
}

export async function getBookedSlotIds(tenantSlug: string, date: string): Promise<string[]> {
  const docs = await AppointmentModel.find({
    tenantSlug,
    date,
    status: { $in: ['active', 'pending_payment'] },
  })
    .select('slotId')
    .lean()
    .exec()
  return docs.map((d) => d.slotId)
}

export async function getPatientHistory(
  paciente: string,
  tenantSlug: string,
): Promise<{ total: number; noShows: number; cancellations: number; recentCancellations: number }> {
  const thirtyDaysAgo = new Date()
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30)
  const thirtyDaysAgoStr = thirtyDaysAgo.toISOString().slice(0, 10)

  const docs = await AppointmentModel.find({
    paciente,
    tenantSlug,
    status: { $in: ['attended', 'no_show', 'cancelled'] },
  })
    .select('status date')
    .lean()
    .exec()

  return {
    total: docs.length,
    noShows: docs.filter((d) => d.status === 'no_show').length,
    cancellations: docs.filter((d) => d.status === 'cancelled').length,
    recentCancellations: docs.filter((d) => d.status === 'cancelled' && d.date >= thirtyDaysAgoStr)
      .length,
  }
}

export async function getAppointmentsByPatient(
  paciente: string,
  tenantSlug: string,
  filters: { status?: string; dateFrom?: string } = {},
): Promise<
  Pick<IAppointment, '_id' | 'paciente' | 'date' | 'time' | 'status' | 'telefone' | 'shortCode'>[]
> {
  const query: Record<string, unknown> = { paciente, tenantSlug }
  if (filters.status) {
    query['status'] = filters.status
  } else {
    query['status'] = { $in: ['active', 'attended', 'no_show', 'cancelled', 'pending_payment'] }
  }
  if (filters.dateFrom) query['date'] = { $gte: filters.dateFrom }

  return AppointmentModel.find(query)
    .select('paciente date time status telefone shortCode')
    .sort({ date: 1, time: 1 })
    .lean()
    .exec()
}

/**
 * Variante de `getAppointmentsByPatient` que identifica o paciente pelo telefone verificado
 * (E.164 canónico, já resolvido pelo gate OTP) em vez do nome. O nome digitado pelo utilizador
 * varia entre marcações (apelidos, erros de digitação, nomes de familiares) e nunca deveria ser
 * a chave de identidade — usar `paciente` como filtro fazia com que um paciente recorrente com o
 * mesmo telefone mas nome ligeiramente diferente não fosse reconhecido como tendo consultas
 * existentes (falso negativo no aviso de duplicado) nem visse o seu histórico completo em
 * `consultar_minhas_consultas`. Segue o mesmo padrão de match exacto por `telefone` já usado em
 * `cancelAppointment` (SEC-AUD-001) — o telefone chega aqui sempre canonicalizado pelo gate OTP.
 */
export async function getAppointmentsByPhone(
  telefone: string,
  tenantSlug: string,
  filters: { status?: string; dateFrom?: string } = {},
): Promise<
  Pick<IAppointment, '_id' | 'paciente' | 'date' | 'time' | 'status' | 'telefone' | 'shortCode'>[]
> {
  const query: Record<string, unknown> = { telefone, tenantSlug }
  if (filters.status) {
    query['status'] = filters.status
  } else {
    query['status'] = { $in: ['active', 'attended', 'no_show', 'cancelled', 'pending_payment'] }
  }
  if (filters.dateFrom) query['date'] = { $gte: filters.dateFrom }

  return AppointmentModel.find(query)
    .select('paciente date time status telefone shortCode')
    .sort({ date: 1, time: 1 })
    .lean()
    .exec()
}

export type AppointmentListItem = Pick<
  IAppointment,
  | '_id'
  | 'paciente'
  | 'date'
  | 'time'
  | 'telefone'
  | 'unidade'
  | 'unitId'
  | 'specialtyId'
  | 'professionalId'
  | 'serviceId'
  | 'offerSnapshot'
  | 'status'
  | 'noShowScore'
  | 'noShowRisk'
  | 'noShowFactors'
  | 'createdAt'
>

export interface AppointmentsPage {
  appointments: AppointmentListItem[]
  total: number
}

export async function listAppointments(
  tenantSlug: string,
  filters: { dateFrom?: string; dateTo?: string; status?: string } = {},
  pagination: PaginationParams,
): Promise<AppointmentsPage> {
  const query: Record<string, unknown> = { tenantSlug }
  if (filters.dateFrom || filters.dateTo) {
    const dateRange: Record<string, string> = {}
    if (filters.dateFrom) dateRange['$gte'] = filters.dateFrom
    if (filters.dateTo) dateRange['$lte'] = filters.dateTo
    query['date'] = dateRange
  }
  if (filters.status) query['status'] = filters.status

  const skip = paginationSkip(pagination)
  const [appointments, total] = await Promise.all([
    AppointmentModel.find(query)
      .select(
        'paciente date time telefone shortCode unidade unitId specialtyId professionalId serviceId offerSnapshot status noShowScore noShowRisk noShowFactors createdAt',
      )
      .sort({ date: 1, time: 1 })
      .skip(skip)
      .limit(pagination.limit)
      .lean()
      .exec(),
    AppointmentModel.countDocuments(query),
  ])

  return { appointments, total }
}

export async function updateAppointmentStatus(
  appointmentId: string,
  tenantSlug: string,
  status: 'pending_payment' | 'active' | 'attended' | 'no_show' | 'cancelled',
): Promise<boolean> {
  let id: Types.ObjectId
  try {
    id = new Types.ObjectId(appointmentId)
  } catch {
    return false
  }
  const result = await AppointmentModel.updateOne(
    { _id: id, tenantSlug, status: { $ne: 'attended' } },
    { status },
  ).exec()
  if (result.modifiedCount > 0 && status === 'cancelled') {
    await queueCalendarOperationForExistingAppointment(tenantSlug, id, 'delete')
  }
  return result.modifiedCount > 0
}

/** Payment callbacks may only confirm a still-pending booking; never resurrect a cancelled slot. */
export async function activatePendingPaymentAppointment(
  appointmentId: string,
  tenantSlug: string,
): Promise<boolean> {
  let id: Types.ObjectId
  try {
    id = new Types.ObjectId(appointmentId)
  } catch {
    return false
  }
  const updated = await AppointmentModel.findOneAndUpdate(
    { _id: id, tenantSlug, status: 'pending_payment' },
    { $set: { status: 'active' } },
    { new: false, updatePipeline: true },
  )
    .select('_id calendarSync')
    .lean()
    .exec()
  if (!updated) return false
  if (updated.calendarSync) {
    await AppointmentModel.updateOne(
      { _id: id, tenantSlug },
      { $set: { 'calendarSync.eventKind': 'appointment' } },
    ).exec()
    await queueCalendarOperationForExistingAppointment(tenantSlug, id, 'upsert')
  }
  return true
}

export async function getAppointmentStats(tenantSlug: string): Promise<Record<string, number>> {
  const results = await AppointmentModel.aggregate([
    { $match: { tenantSlug } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ])
  const map: Record<string, number> = {}
  for (const r of results as Array<{ _id: string; count: number }>) {
    map[r._id] = r.count
  }
  return map
}

/** Read-only lookup used by cancelAppointment logic to check status BEFORE writing. */
export async function findAppointmentStatusForCancel(
  appointmentIdOrShortCode: string,
  tenantSlug: string,
  telefone?: string,
): Promise<{ id: string; status: IAppointment['status'] } | null> {
  let filter: Record<string, unknown>
  try {
    filter = { _id: new Types.ObjectId(appointmentIdOrShortCode), tenantSlug }
  } catch {
    filter = { shortCode: appointmentIdOrShortCode, tenantSlug }
  }
  if (telefone) filter['telefone'] = telefone
  const doc = await AppointmentModel.findOne(filter).select('_id status').lean().exec()
  if (!doc) return null
  return { id: (doc._id as { toString(): string }).toString(), status: doc.status }
}

export async function findAppointmentStatusByDetails(
  paciente: string,
  date: string,
  time: string,
  tenantSlug: string,
  telefone?: string,
): Promise<{ id: string; status: IAppointment['status'] } | null> {
  const filter: Record<string, unknown> = { paciente, date, time, tenantSlug }
  if (telefone) filter['telefone'] = telefone
  const doc = await AppointmentModel.findOne(filter).select('_id status').lean().exec()
  if (!doc) return null
  return { id: (doc._id as { toString(): string }).toString(), status: doc.status }
}

async function deleteCalendarEventImmediatelyOrQueue(input: {
  tenantSlug: string
  appointmentId: Types.ObjectId
  professionalId?: string
  eventId?: string
}): Promise<void> {
  if (!input.professionalId || !input.eventId) return
  try {
    const { deleteCalendarEventSynchronously } =
      await import('@services/google-calendar-sync.service')
    await deleteCalendarEventSynchronously({
      tenantSlug: input.tenantSlug,
      professionalId: input.professionalId,
      eventId: input.eventId,
    })
  } catch (error) {
    logger.warn(
      {
        event: 'calendar.sync.delete_immediate_failed',
        tenantSlug: input.tenantSlug,
        appointmentId: input.appointmentId.toString(),
        errorName: error instanceof Error ? error.name : 'UnknownError',
      },
      'Calendar deletion queued for retry after synchronous deletion failed',
    )
  }
}

export async function cancelAppointment(
  // Aceita o ObjectId de 24 caracteres (uso interno/Admin) OU o shortCode amigável mostrado ao
  // paciente (uso típico via chat, ver agenda.tool.ts::handleCancelarConsulta) — resolvido de
  // forma transparente, sem que os chamadores precisem de saber qual dos dois formatos receberam.
  appointmentIdOrShortCode: string,
  tenantSlug: string,
  // SEC-AUD-001: quando fornecido (chat do agente, sempre com telefone OTP-verificado),
  // o filtro é aplicado na própria query — só a consulta desse telefone pode ser cancelada,
  // fechando o IDOR sem afectar o CRUD do Admin (que nunca passa este parâmetro).
  telefone?: string,
): Promise<{
  id: string
  slotId: string
  shortCode: string
  paciente: string
  date: string
  time: string
  originalStatus: 'active' | 'pending_payment'
  telefone?: string
  offer?: {
    offerId: string
    unitId: string
    specialtyId: string
    professionalId: string
    serviceId: string
  }
} | null> {
  let filter: Record<string, unknown>
  try {
    filter = {
      _id: new Types.ObjectId(appointmentIdOrShortCode),
      tenantSlug,
      status: { $in: ['active', 'pending_payment'] },
    }
  } catch {
    filter = {
      shortCode: appointmentIdOrShortCode,
      tenantSlug,
      status: { $in: ['active', 'pending_payment'] },
    }
  }
  if (telefone) filter['telefone'] = telefone

  const doc = await AppointmentModel.findOneAndUpdate(filter, atomicCancellationUpdate(), {
    new: false,
    updatePipeline: true,
  })
    .lean()
    .exec()

  if (!doc) return null
  if (doc.calendarSync) {
    await queueCalendarOperationForExistingAppointment(tenantSlug, doc._id, 'delete')
    await deleteCalendarEventImmediatelyOrQueue({
      tenantSlug,
      appointmentId: doc._id,
      ...(doc.professionalId ? { professionalId: doc.professionalId } : {}),
      ...(doc.calendarSync.eventId ? { eventId: doc.calendarSync.eventId } : {}),
    })
  }
  if (doc.professionalId) {
    invalidateCalendarAvailabilityCache({
      tenantSlug,
      professionalId: doc.professionalId,
      date: doc.date,
    })
  }
  const offer =
    doc.offerId && doc.unitId && doc.specialtyId && doc.professionalId && doc.serviceId
      ? {
          offerId: doc.offerId,
          unitId: doc.unitId,
          specialtyId: doc.specialtyId,
          professionalId: doc.professionalId,
          serviceId: doc.serviceId,
        }
      : undefined
  return {
    id: (doc._id as { toString(): string }).toString(),
    slotId: doc.slotId,
    shortCode: doc.shortCode,
    paciente: doc.paciente,
    date: doc.date,
    time: doc.time,
    originalStatus: doc.status as 'active' | 'pending_payment',
    ...(doc.telefone ? { telefone: doc.telefone } : {}),
    ...(offer ? { offer } : {}),
  }
}

export async function cancelAppointmentByDetails(
  paciente: string,
  date: string,
  time: string,
  tenantSlug: string,
  // SEC-AUD-001: ver nota em cancelAppointment — mesmo racional de filtro atómico por telefone.
  telefone?: string,
): Promise<{
  id: string
  slotId: string
  paciente: string
  date: string
  time: string
  originalStatus: 'active' | 'pending_payment'
  offer?: {
    offerId: string
    unitId: string
    specialtyId: string
    professionalId: string
    serviceId: string
  }
} | null> {
  const filter: Record<string, unknown> = {
    paciente,
    date,
    time,
    tenantSlug,
    status: { $in: ['active', 'pending_payment'] },
  }
  if (telefone) filter['telefone'] = telefone

  const doc = await AppointmentModel.findOneAndUpdate(filter, atomicCancellationUpdate(), {
    new: false,
    updatePipeline: true,
  })
    .lean()
    .exec()

  if (!doc) return null
  if (doc.calendarSync) {
    await queueCalendarOperationForExistingAppointment(tenantSlug, doc._id, 'delete')
    await deleteCalendarEventImmediatelyOrQueue({
      tenantSlug,
      appointmentId: doc._id,
      ...(doc.professionalId ? { professionalId: doc.professionalId } : {}),
      ...(doc.calendarSync.eventId ? { eventId: doc.calendarSync.eventId } : {}),
    })
  }
  if (doc.professionalId) {
    invalidateCalendarAvailabilityCache({
      tenantSlug,
      professionalId: doc.professionalId,
      date: doc.date,
    })
  }
  const offer =
    doc.offerId && doc.unitId && doc.specialtyId && doc.professionalId && doc.serviceId
      ? {
          offerId: doc.offerId,
          unitId: doc.unitId,
          specialtyId: doc.specialtyId,
          professionalId: doc.professionalId,
          serviceId: doc.serviceId,
        }
      : undefined
  return {
    id: (doc._id as { toString(): string }).toString(),
    slotId: doc.slotId,
    paciente: doc.paciente,
    date: doc.date,
    time: doc.time,
    originalStatus: doc.status as 'active' | 'pending_payment',
    ...(offer ? { offer } : {}),
  }
}

/** DB-006/PAY-003: finds pending_payment appointments older than cutoff with no associated Payment (orphans). */
export async function findOrphanPendingPaymentAppointments(
  cutoff: Date,
): Promise<Array<{ id: string; tenantSlug: string }>> {
  const docs = await AppointmentModel.find({
    status: 'pending_payment',
    createdAt: { $lt: cutoff },
  })
    .select('_id tenantSlug')
    .lean()
    .exec()
  return docs.map((d) => ({
    id: (d._id as { toString(): string }).toString(),
    tenantSlug: d.tenantSlug,
  }))
}

/**
 * F2 — Ausência de profissional: cancela em bloco todas as consultas activas de um
 * profissional cujo `date` caia dentro de [dateFrom, dateTo] (inclusive). Retorna os dados
 * necessários para notificar cada paciente, capturados ANTES do update (updateMany não
 * devolve os documentos alterados).
 */
export async function cancelActiveAppointmentsForProfessionalInRange(
  tenantSlug: string,
  professionalId: string,
  dateFrom: string,
  dateTo: string,
): Promise<
  Array<{
    id: string
    shortCode: string
    paciente: string
    date: string
    time: string
    telefone?: string
    offer?: {
      offerId: string
      unitId: string
      specialtyId: string
      professionalId: string
      serviceId: string
    }
  }>
> {
  const docs = await AppointmentModel.find({
    tenantSlug,
    professionalId,
    status: 'active',
    date: { $gte: dateFrom, $lte: dateTo },
  })
    .select(
      'paciente date time telefone shortCode offerId unitId specialtyId professionalId serviceId calendarSync',
    )
    .lean()
    .exec()

  if (docs.length === 0) return []

  const ids = docs.map((d) => d._id)
  await AppointmentModel.updateMany(
    { tenantSlug, _id: { $in: ids } },
    { status: 'cancelled' },
  ).exec()
  await AppointmentModel.updateMany(
    {
      tenantSlug,
      _id: { $in: ids },
      calendarSync: { $exists: true },
      'calendarSync.status': { $ne: 'disconnected' },
    },
    {
      $set: {
        'calendarSync.status': 'pending',
        'calendarSync.operation': 'delete',
        'calendarSync.attempts': 0,
      },
      $unset: {
        'calendarSync.nextAttemptAt': 1,
        'calendarSync.lastAttemptAt': 1,
      },
    },
  ).exec()

  await Promise.all(
    docs.map(async (doc) => {
      await deleteCalendarEventImmediatelyOrQueue({
        tenantSlug,
        appointmentId: doc._id,
        ...(doc.professionalId ? { professionalId: doc.professionalId } : {}),
        ...(doc.calendarSync?.eventId ? { eventId: doc.calendarSync.eventId } : {}),
      })
      invalidateCalendarAvailabilityCache({
        tenantSlug,
        professionalId,
        date: doc.date,
      })
    }),
  )

  return docs.map((d) => {
    const offer =
      d.offerId && d.unitId && d.specialtyId && d.professionalId && d.serviceId
        ? {
            offerId: d.offerId,
            unitId: d.unitId,
            specialtyId: d.specialtyId,
            professionalId: d.professionalId,
            serviceId: d.serviceId,
          }
        : undefined
    return {
      id: (d._id as { toString(): string }).toString(),
      shortCode: d.shortCode,
      paciente: d.paciente,
      date: d.date,
      time: d.time,
      ...(d.telefone ? { telefone: d.telefone } : {}),
      ...(offer ? { offer } : {}),
    }
  })
}

export type ReschedulableAppointment = Pick<
  IAppointment,
  | 'tenantSlug'
  | 'proposalSessionId'
  | 'proposalActorKey'
  | 'proposalChannel'
  | 'slotId'
  | 'paciente'
  | 'date'
  | 'time'
  | 'telefone'
  | 'unitId'
  | 'specialtyId'
  | 'professionalId'
  | 'serviceId'
  | 'shortCode'
  | 'offerSnapshot'
  | 'commercialSnapshot'
  | 'calendarSync'
  | 'status'
>

/**
 * F3 — CRUD manual de consultas: obtém uma consulta pelo id, apenas com os campos
 * necessários para validar e reconstruir um reagendamento.
 */
export async function getAppointmentById(
  appointmentId: string,
  tenantSlug: string,
): Promise<ReschedulableAppointment | null> {
  let id: Types.ObjectId
  try {
    id = new Types.ObjectId(appointmentId)
  } catch {
    return null
  }
  return AppointmentModel.findOne({ _id: id, tenantSlug })
    .select(
      'tenantSlug proposalSessionId proposalActorKey proposalChannel slotId paciente date time telefone unitId specialtyId professionalId serviceId offerSnapshot commercialSnapshot paymentRequiredAtBooking calendarSync status shortCode',
    )
    .lean()
    .exec()
}

export type SessionLinkedAppointment = Pick<
  IAppointment,
  | '_id'
  | 'tenantSlug'
  | 'proposalSessionId'
  | 'proposalActorKey'
  | 'proposalChannel'
  | 'paciente'
  | 'date'
  | 'time'
  | 'shortCode'
  | 'paymentRequiredAtBooking'
  | 'status'
> & {
  createdAt?: Date
}

/** Finds every appointment linked to the authenticated conversation, including terminal records. */
export async function findAppointmentsBySessionScope(scope: {
  tenantSlug: string
  sessionId: string
  actorKey: string
  channel: 'web' | 'whatsapp'
}): Promise<SessionLinkedAppointment[]> {
  return AppointmentModel.find({
    tenantSlug: scope.tenantSlug,
    proposalSessionId: scope.sessionId,
    proposalActorKey: scope.actorKey,
    proposalChannel: scope.channel,
  })
    .select(
      '_id tenantSlug proposalSessionId proposalActorKey proposalChannel paciente date time shortCode paymentRequiredAtBooking status createdAt',
    )
    .sort({ createdAt: -1 })
    .lean()
    .exec() as Promise<SessionLinkedAppointment[]>
}

export async function findAppointmentByShortCode(
  tenantSlug: string,
  shortCode: string,
): Promise<(ReschedulableAppointment & { _id: { toString(): string } }) | null> {
  return AppointmentModel.findOne({ tenantSlug, shortCode })
    .select('_id tenantSlug paciente date time telefone status shortCode')
    .lean()
    .exec() as Promise<(ReschedulableAppointment & { _id: { toString(): string } }) | null>
}

/**
 * F3 — CRUD manual de consultas: reagenda uma consulta activa (data/hora/profissional),
 * actualizando o slotId e, se o profissional mudou, o offerSnapshot/commercialSnapshot.
 * Só actualiza consultas com status 'active' (não é possível reagendar uma consulta já
 * atendida, cancelada ou marcada como falta). Traduz conflitos do índice único de slot
 * para AppointmentSlotConflictError, tal como createAppointment.
 */
export async function rescheduleAppointment(
  appointmentId: string,
  tenantSlug: string,
  data: {
    slotId: string
    date: string
    time: string
    professionalId: string
    offerSnapshot?: IAppointmentOfferSnapshot
    commercialSnapshot?: IAppointmentCommercialSnapshot
  },
): Promise<boolean> {
  let id: Types.ObjectId
  try {
    id = new Types.ObjectId(appointmentId)
  } catch {
    return false
  }

  try {
    const previous = await AppointmentModel.findOneAndUpdate(
      { _id: id, tenantSlug, status: 'active' },
      { $set: data },
      { new: false },
    ).exec()
    if (previous) {
      if (previous.professionalId) {
        invalidateCalendarAvailabilityCache({
          tenantSlug,
          professionalId: previous.professionalId,
          date: previous.date,
        })
      }
      invalidateCalendarAvailabilityCache({
        tenantSlug,
        professionalId: data.professionalId,
        date: data.date,
      })
      if (previous.professionalId && previous.professionalId !== data.professionalId) {
        if (previous.calendarSync?.status === 'disconnected') {
          await AppointmentModel.updateOne(
            { _id: id, tenantSlug },
            {
              $set: { 'calendarSync.status': 'not_required' },
              $unset: {
                'calendarSync.eventId': 1,
                'calendarSync.operation': 1,
                'calendarSync.previousProfessionalId': 1,
              },
            },
          ).exec()
        } else if (previous.calendarSync) {
          await queueCalendarMoveForExistingAppointment(tenantSlug, id, previous.professionalId)
        }
      } else if (previous.calendarSync) {
        await queueCalendarOperationForExistingAppointment(tenantSlug, id, 'upsert')
      }
    }
    return Boolean(previous)
  } catch (error) {
    if (isActiveSlotConflict(error)) {
      throw new AppointmentSlotConflictError(tenantSlug, data.slotId)
    }
    throw error
  }
}
