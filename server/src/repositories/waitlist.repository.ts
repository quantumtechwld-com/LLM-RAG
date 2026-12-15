import { Types } from 'mongoose'
import { WaitlistModel } from '@models/waitlist.model'
import { paginationSkip, type PaginationParams } from '@core/pagination'
import type { WaitlistEntryResponse } from '@shared/types'

function normalizePhone(telefone: string): string {
  return telefone.replace(/\D/g, '')
}

export type WaitlistEntry = Omit<WaitlistEntryResponse, 'createdAt'> & { createdAt: Date }

export interface WaitlistOfferCandidate extends WaitlistEntry {
  tenantSlug: string
  telefone: string
  offerClaimId?: string
  offeredSlotId: string
  offeredDate: string
  offeredTime: string
  offeredOfferId: string
  offerExpiresAt?: Date
  offerClaimExpiresAt?: Date
  unitId?: string
  specialtyId?: string
  professionalId?: string
  serviceId?: string
  promotionSourceId?: string
}

function mapWaitlistDoc(doc: {
  _id: { toString(): string }
  paciente: string
  telefone: string
  status: WaitlistEntry['status']
  createdAt: Date
  dataPref?: string
  specialtyId?: string
  unitId?: string
  humanFollowUpRequired?: boolean
}): WaitlistEntry {
  return {
    id: doc._id.toString(),
    paciente: doc.paciente,
    telefone: doc.telefone,
    status: doc.status,
    createdAt: doc.createdAt,
    ...(doc.dataPref ? { dataPref: doc.dataPref } : {}),
    ...(doc.specialtyId ? { specialtyId: doc.specialtyId } : {}),
    ...(doc.unitId ? { unitId: doc.unitId } : {}),
    ...(doc.humanFollowUpRequired ? { humanFollowUpRequired: true } : {}),
  }
}

export interface WaitlistOfferAssignment {
  tenantSlug: string
  offer: WaitlistOfferSelection
  date: string
  time: string
  slotId: string
  codeHash: string
  expiresAt: Date
  excludedEntryIds?: string[]
  promotionSourceId?: string
}

export async function assignWaitlistEntryOffer(input: {
  tenantSlug: string
  entryId: string
  offer: WaitlistOfferSelection
  date: string
  time: string
  slotId: string
  codeHash: string
  expiresAt: Date
  promotionSourceId?: string
}): Promise<WaitlistOfferCandidate | null> {
  let id: Types.ObjectId
  try {
    id = new Types.ObjectId(input.entryId)
  } catch {
    return null
  }
  const doc = await WaitlistModel.findOneAndUpdate(
    {
      _id: id,
      tenantSlug: input.tenantSlug,
      status: 'waiting',
      offerId: input.offer.offerId,
      unitId: input.offer.unitId,
      specialtyId: input.offer.specialtyId,
      professionalId: input.offer.professionalId,
      serviceId: input.offer.serviceId,
    },
    {
      $set: {
        status: 'notified',
        offerCodeHash: input.codeHash,
        offerExpiresAt: input.expiresAt,
        offeredSlotId: input.slotId,
        offeredDate: input.date,
        offeredTime: input.time,
        offeredOfferId: input.offer.offerId,
        ...(input.promotionSourceId ? { promotionSourceId: input.promotionSourceId } : {}),
      },
    },
    { new: true },
  )
    .lean()
    .exec()
  if (!doc?.offerId) return null
  return {
    ...mapWaitlistDoc(doc),
    tenantSlug: input.tenantSlug,
    offeredSlotId: input.slotId,
    offeredDate: input.date,
    offeredTime: input.time,
    offeredOfferId: input.offer.offerId,
    ...(input.promotionSourceId ? { promotionSourceId: input.promotionSourceId } : {}),
    ...(doc.unitId ? { unitId: doc.unitId } : {}),
    ...(doc.specialtyId ? { specialtyId: doc.specialtyId } : {}),
    ...(doc.professionalId ? { professionalId: doc.professionalId } : {}),
    ...(doc.serviceId ? { serviceId: doc.serviceId } : {}),
  }
}

/**
 * Atomically assigns one queue entry to the free slot. This is an offer record only:
 * it does not reserve the appointment slot (the appointment's unique index remains the
 * final concurrency guard at acceptance time).
 */
export async function assignNextWaitlistOffer(
  assignment: WaitlistOfferAssignment,
): Promise<WaitlistOfferCandidate | null> {
  const {
    tenantSlug,
    offer,
    date,
    time,
    slotId,
    codeHash,
    expiresAt,
    excludedEntryIds = [],
    promotionSourceId,
  } = assignment
  const query: Record<string, unknown> = {
    tenantSlug,
    status: 'waiting',
    specialtyId: offer.specialtyId,
    professionalId: offer.professionalId,
    serviceId: offer.serviceId,
    $or: [{ unitId: offer.unitId }, { acceptAnyEligibleUnit: true }],
  }
  if (date) {
    query['$and'] = [
      { $or: [{ dataPref: date }, { dataPref: { $exists: false } }] },
    ]
  }
  const excludedObjectIds = excludedEntryIds.flatMap((entryId) => {
    if (!Types.ObjectId.isValid(entryId)) return []
    return [new Types.ObjectId(entryId)]
  })
  if (excludedObjectIds.length > 0) query['_id'] = { $nin: excludedObjectIds }
  if (promotionSourceId) query['promotionAttempts.sourceId'] = { $ne: promotionSourceId }

  const doc = await WaitlistModel.findOneAndUpdate(
    query,
    {
      $set: {
        status: 'notified',
        offerCodeHash: codeHash,
        offerExpiresAt: expiresAt,
        offeredSlotId: slotId,
        offeredDate: date,
        offeredTime: time,
        offeredOfferId: offer.offerId,
        ...(promotionSourceId ? { promotionSourceId } : {}),
      },
    },
    { new: true, sort: { createdAt: 1 } },
  )
    .lean()
    .exec()
  if (!doc) return null
  return {
    ...mapWaitlistDoc(doc),
    tenantSlug,
    offeredSlotId: slotId,
    offeredDate: date,
    offeredTime: time,
    offeredOfferId: offer.offerId,
    ...(promotionSourceId ? { promotionSourceId } : {}),
    ...(doc.unitId ? { unitId: doc.unitId } : {}),
    ...(doc.specialtyId ? { specialtyId: doc.specialtyId } : {}),
    ...(doc.professionalId ? { professionalId: doc.professionalId } : {}),
    ...(doc.serviceId ? { serviceId: doc.serviceId } : {}),
  }
}

/** Claims a valid SMS code once. The raw code is never persisted. */
export async function claimWaitlistOfferByCode(input: {
  tenantSlug: string
  codeHash: string
  claimId: string
  now: Date
  claimExpiresAt: Date
}): Promise<WaitlistOfferCandidate | null> {
  const doc = await WaitlistModel.findOneAndUpdate(
    {
      tenantSlug: input.tenantSlug,
      status: 'notified',
      offerCodeHash: input.codeHash,
      offerExpiresAt: { $gt: input.now },
      $or: [
        { offerClaimId: { $exists: false } },
        { offerClaimExpiresAt: { $lte: input.now } },
      ],
    },
    {
      $set: {
        offerClaimId: input.claimId,
        offerClaimExpiresAt: input.claimExpiresAt,
      },
    },
    { new: true },
  )
    .select('+offerCodeHash +offerClaimId +promotionSourceId')
    .lean()
    .exec()
  if (
    !doc ||
    !doc.offeredSlotId ||
    !doc.offeredDate ||
    !doc.offeredTime ||
    !doc.offeredOfferId
  ) return null

  return {
    ...mapWaitlistDoc(doc),
    tenantSlug: input.tenantSlug,
    offerClaimId: input.claimId,
    offeredSlotId: doc.offeredSlotId,
    offeredDate: doc.offeredDate,
    offeredTime: doc.offeredTime,
    offeredOfferId: doc.offeredOfferId,
    ...(doc.promotionSourceId ? { promotionSourceId: doc.promotionSourceId } : {}),
    ...(doc.offerExpiresAt ? { offerExpiresAt: doc.offerExpiresAt } : {}),
    ...(doc.offerClaimExpiresAt ? { offerClaimExpiresAt: doc.offerClaimExpiresAt } : {}),
    ...(doc.unitId ? { unitId: doc.unitId } : {}),
    ...(doc.specialtyId ? { specialtyId: doc.specialtyId } : {}),
    ...(doc.professionalId ? { professionalId: doc.professionalId } : {}),
    ...(doc.serviceId ? { serviceId: doc.serviceId } : {}),
  }
}

export async function finishWaitlistOffer(
  tenantSlug: string,
  entryId: string,
  claimId: string,
  outcome: 'booked' | 'waiting',
  requireFollowUp = false,
): Promise<boolean> {
  let id: Types.ObjectId
  try {
    id = new Types.ObjectId(entryId)
  } catch {
    return false
  }
  const $set: Record<string, unknown> = {
    status: outcome,
    ...(requireFollowUp ? { humanFollowUpRequired: true } : {}),
  }
  const result = await WaitlistModel.updateOne(
    { _id: id, tenantSlug, status: 'notified', offerClaimId: claimId },
    {
      $set,
      $unset: {
        offerCodeHash: 1,
        offerExpiresAt: 1,
        offeredSlotId: 1,
        offeredDate: 1,
        offeredTime: 1,
        offeredOfferId: 1,
        promotionSourceId: 1,
        offerClaimId: 1,
        offerClaimExpiresAt: 1,
      },
    },
  ).exec()
  return result.modifiedCount > 0
}

export async function retireWaitlistOfferWithAttempt(input: {
  tenantSlug: string
  entryId: string
  claimId: string
  sourceId: string
  reason: 'declined' | 'expired' | 'sms_failed' | 'unavailable'
  requireFollowUp?: boolean
}): Promise<boolean> {
  let id: Types.ObjectId
  try {
    id = new Types.ObjectId(input.entryId)
  } catch {
    return false
  }
  const result = await WaitlistModel.updateOne(
    {
      _id: id,
      tenantSlug: input.tenantSlug,
      status: 'notified',
      offerClaimId: input.claimId,
      promotionSourceId: input.sourceId,
    },
    {
      $set: {
        status: 'waiting',
        ...(input.requireFollowUp ? { humanFollowUpRequired: true } : {}),
      },
      $addToSet: {
        promotionAttempts: { sourceId: input.sourceId, reason: input.reason },
      },
      $unset: {
        offerCodeHash: 1,
        offerExpiresAt: 1,
        offeredSlotId: 1,
        offeredDate: 1,
        offeredTime: 1,
        offeredOfferId: 1,
        promotionSourceId: 1,
        offerClaimId: 1,
        offerClaimExpiresAt: 1,
      },
    },
  ).exec()
  return result.modifiedCount > 0
}

export async function releaseWaitlistOfferClaim(
  tenantSlug: string,
  entryId: string,
  claimId: string,
): Promise<boolean> {
  const result = await WaitlistModel.updateOne(
    { _id: new Types.ObjectId(entryId), tenantSlug, status: 'notified', offerClaimId: claimId },
    { $unset: { offerClaimId: 1, offerClaimExpiresAt: 1 } },
  ).exec()
  return result.modifiedCount > 0
}

export async function resetWaitlistOfferAfterDeliveryFailure(
  tenantSlug: string,
  entryId: string,
  codeHash: string,
  promotionSourceId?: string,
  reason: 'sms_failed' | 'unavailable' = 'sms_failed',
): Promise<boolean> {
  const update: Record<string, unknown> = {
    $set: { status: 'waiting' },
    $unset: {
      offerCodeHash: 1,
      offerExpiresAt: 1,
      offeredSlotId: 1,
      offeredDate: 1,
      offeredTime: 1,
      offeredOfferId: 1,
      promotionSourceId: 1,
      offerClaimId: 1,
      offerClaimExpiresAt: 1,
    },
  }
  if (promotionSourceId) {
    update['$addToSet'] = {
      promotionAttempts: { sourceId: promotionSourceId, reason },
    }
  }
  const result = await WaitlistModel.updateOne(
    {
      _id: new Types.ObjectId(entryId),
      tenantSlug,
      status: 'notified',
      offerCodeHash: codeHash,
      ...(promotionSourceId ? { promotionSourceId } : {}),
    },
    update,
  ).exec()
  return result.modifiedCount > 0
}

export async function getExpiredWaitlistOffers(now: Date): Promise<WaitlistOfferCandidate[]> {
  const docs = await WaitlistModel.find({
    status: 'notified',
    offerExpiresAt: { $lte: now },
    offeredSlotId: { $exists: true },
  })
    .select('+offerCodeHash +offerClaimId +promotionSourceId')
    .sort({ offerExpiresAt: 1 })
    .limit(200)
    .lean()
    .exec()
  return docs.flatMap((doc) => {
    if (!doc.offeredSlotId || !doc.offeredDate || !doc.offeredTime || !doc.offeredOfferId) return []
    return [{
      ...mapWaitlistDoc(doc),
      tenantSlug: doc.tenantSlug,
      offeredSlotId: doc.offeredSlotId,
      offeredDate: doc.offeredDate,
      offeredTime: doc.offeredTime,
      offeredOfferId: doc.offeredOfferId,
      ...(doc.promotionSourceId ? { promotionSourceId: doc.promotionSourceId } : {}),
      ...(doc.offerExpiresAt ? { offerExpiresAt: doc.offerExpiresAt } : {}),
      ...(doc.offerClaimExpiresAt ? { offerClaimExpiresAt: doc.offerClaimExpiresAt } : {}),
      ...(doc.unitId ? { unitId: doc.unitId } : {}),
      ...(doc.specialtyId ? { specialtyId: doc.specialtyId } : {}),
      ...(doc.professionalId ? { professionalId: doc.professionalId } : {}),
      ...(doc.serviceId ? { serviceId: doc.serviceId } : {}),
    }]
  })
}

export async function getActiveWaitlistOfferForPromotion(
  tenantSlug: string,
  sourceId: string,
): Promise<WaitlistOfferCandidate | null> {
  const doc = await WaitlistModel.findOne({
    tenantSlug,
    status: 'notified',
    promotionSourceId: sourceId,
  })
    .select('+offerCodeHash +offerClaimId +promotionSourceId')
    .lean()
    .exec()
  if (!doc?.offeredSlotId || !doc.offeredDate || !doc.offeredTime || !doc.offeredOfferId) return null
  return {
    ...mapWaitlistDoc(doc),
    tenantSlug,
    offeredSlotId: doc.offeredSlotId,
    offeredDate: doc.offeredDate,
    offeredTime: doc.offeredTime,
    offeredOfferId: doc.offeredOfferId,
    ...(doc.promotionSourceId ? { promotionSourceId: doc.promotionSourceId } : {}),
    ...(doc.offerExpiresAt ? { offerExpiresAt: doc.offerExpiresAt } : {}),
    ...(doc.offerClaimId ? { offerClaimId: doc.offerClaimId } : {}),
    ...(doc.offerClaimExpiresAt ? { offerClaimExpiresAt: doc.offerClaimExpiresAt } : {}),
    ...(doc.unitId ? { unitId: doc.unitId } : {}),
    ...(doc.specialtyId ? { specialtyId: doc.specialtyId } : {}),
    ...(doc.professionalId ? { professionalId: doc.professionalId } : {}),
    ...(doc.serviceId ? { serviceId: doc.serviceId } : {}),
  }
}

export async function expireWaitlistOffer(
  tenantSlug: string,
  entryId: string,
  now: Date,
  promotionSourceId?: string,
): Promise<boolean> {
  let id: Types.ObjectId
  try {
    id = new Types.ObjectId(entryId)
  } catch {
    return false
  }
  const result = await WaitlistModel.updateOne(
    {
      _id: id,
      tenantSlug,
      status: 'notified',
      offerExpiresAt: { $lte: now },
      ...(promotionSourceId ? { promotionSourceId } : {}),
      $or: [
        { offerClaimId: { $exists: false } },
        { offerClaimExpiresAt: { $lte: now } },
      ],
    },
    {
      $set: { status: 'waiting' },
      ...(promotionSourceId
        ? { $addToSet: { promotionAttempts: { sourceId: promotionSourceId, reason: 'expired' } } }
        : {}),
      $unset: {
        offerCodeHash: 1,
        offerExpiresAt: 1,
        offeredSlotId: 1,
        offeredDate: 1,
        offeredTime: 1,
        offeredOfferId: 1,
        promotionSourceId: 1,
        offerClaimId: 1,
        offerClaimExpiresAt: 1,
      },
    },
  ).exec()
  return result.modifiedCount > 0
}

export interface WaitlistOfferSelection {
  offerId: string
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
}

export async function addToWaitlist(data: {
  tenantSlug: string
  paciente: string
  telefone: string
  dataPref?: string
  offer?: WaitlistOfferSelection
  acceptAnyEligibleUnit?: boolean
}): Promise<string> {
  const { offer, ...entry } = data
  const doc = await WaitlistModel.create({
    ...entry,
    ...offer,
    normalizedPhone: normalizePhone(data.telefone),
  })
  return doc._id.toString()
}

export async function getNextInQueue(
  tenantSlug: string,
  date?: string,
): Promise<WaitlistEntry | null> {
  const query: Record<string, unknown> = { tenantSlug, status: 'waiting' }
  if (date) query['$or'] = [{ dataPref: date }, { dataPref: { $exists: false } }]

  const doc = await WaitlistModel.findOne(query).sort({ createdAt: 1 }).lean().exec()
  if (!doc) return null

  return {
    id: doc._id.toString(),
    paciente: doc.paciente,
    telefone: doc.telefone,
    status: doc.status,
    createdAt: doc.createdAt,
    ...(doc.dataPref ? { dataPref: doc.dataPref } : {}),
  }
}

export async function getNextEligibleInQueue(
  tenantSlug: string,
  offer: WaitlistOfferSelection,
  date?: string,
): Promise<WaitlistEntry | null> {
  const query: Record<string, unknown> = {
    tenantSlug,
    status: 'waiting',
    specialtyId: offer.specialtyId,
    professionalId: offer.professionalId,
    serviceId: offer.serviceId,
    $or: [{ unitId: offer.unitId }, { acceptAnyEligibleUnit: true }],
  }
  if (date) query['$and'] = [{ $or: [{ dataPref: date }, { dataPref: { $exists: false } }] }]

  const doc = await WaitlistModel.findOne(query).sort({ createdAt: 1 }).lean().exec()
  if (!doc) return null

  return {
    id: doc._id.toString(),
    paciente: doc.paciente,
    telefone: doc.telefone,
    status: doc.status,
    createdAt: doc.createdAt,
    ...(doc.dataPref ? { dataPref: doc.dataPref } : {}),
  }
}

export async function cancelWaitlistEntriesForOffer(
  tenantSlug: string,
  offerId: string,
): Promise<number> {
  const result = await WaitlistModel.updateMany(
    { tenantSlug, offerId, status: { $in: ['waiting', 'notified'] } },
    {
      $set: { status: 'cancelled', humanFollowUpRequired: true },
      $unset: {
        offerCodeHash: 1,
        offerExpiresAt: 1,
        offeredSlotId: 1,
        offeredDate: 1,
        offeredTime: 1,
        offeredOfferId: 1,
        offerClaimId: 1,
        offerClaimExpiresAt: 1,
      },
    },
  ).exec()
  return result.modifiedCount
}

/**
 * Returns active (waiting/notified) waitlist entries for the exact same offer combination AND
 * the same phone — used to detect duplicates before creating a new entry. Filters by
 * `normalizedPhone` directly in the query (SEC-002) instead of loading every entry for the offer
 * into memory. Legacy documents created before `normalizedPhone` existed (no production data
 * expected, but kept for safety/test fixtures) are matched via an exact `telefone` fallback.
 */
export async function findActiveWaitlistEntriesForOffer(
  tenantSlug: string,
  offer: WaitlistOfferSelection,
  telefone: string,
): Promise<WaitlistEntry[]> {
  const normalizedPhone = normalizePhone(telefone)
  const docs = await WaitlistModel.find({
    tenantSlug,
    offerId: offer.offerId,
    unitId: offer.unitId,
    specialtyId: offer.specialtyId,
    professionalId: offer.professionalId,
    serviceId: offer.serviceId,
    status: { $in: ['waiting', 'notified'] },
    $or: [{ normalizedPhone }, { normalizedPhone: { $exists: false }, telefone }],
  })
    .lean()
    .exec()

  return docs.map((d) => ({
    id: d._id.toString(),
    paciente: d.paciente,
    telefone: d.telefone,
    status: d.status,
    createdAt: d.createdAt,
    ...(d.dataPref ? { dataPref: d.dataPref } : {}),
  }))
}

export async function markNotified(entryId: string): Promise<void> {
  let id: Types.ObjectId
  try {
    id = new Types.ObjectId(entryId)
  } catch {
    return
  }
  await WaitlistModel.updateOne({ _id: id }, { status: 'notified' }).exec()
}

export interface WaitlistEntryWithDetails extends WaitlistEntry {
  specialtyId?: string
  unitId?: string
}

export async function getActiveWaitlistEntriesByPhone(
  tenantSlug: string,
  telefone: string,
): Promise<WaitlistEntryWithDetails[]> {
  const normalizedPhone = normalizePhone(telefone)
  const docs = await WaitlistModel.find({
    tenantSlug,
    status: { $in: ['waiting', 'notified'] },
    $or: [{ normalizedPhone }, { normalizedPhone: { $exists: false }, telefone }],
  })
    .sort({ createdAt: -1 })
    .lean()
    .exec()

  return docs.map((d) => ({
    id: d._id.toString(),
    paciente: d.paciente,
    telefone: d.telefone,
    status: d.status,
    createdAt: d.createdAt,
    ...(d.dataPref ? { dataPref: d.dataPref } : {}),
    ...(d.specialtyId ? { specialtyId: d.specialtyId } : {}),
    ...(d.unitId ? { unitId: d.unitId } : {}),
    ...(d.humanFollowUpRequired ? { humanFollowUpRequired: true } : {}),
  }))
}

// Conta apenas a fila ACTIVA (waiting + notified) — alinhado com getNextInQueue/
// getNextEligibleInQueue/findActiveWaitlistEntriesForOffer no mesmo ficheiro, que já usam este
// critério. Antes deste fix contava TODAS as entradas (incl. booked/cancelled), inflacionando o
// waitlistCount exibido no dashboard do Admin com o total histórico em vez da fila real.
export async function getWaitlistCount(tenantSlug: string): Promise<number> {
  return WaitlistModel.countDocuments({ tenantSlug, status: { $in: ['waiting', 'notified'] } })
}

export async function cancelWaitlistEntry(
  tenantSlug: string,
  filaId: string,
  // SEC-AUD-002: quando fornecido (chat do agente, sempre com telefone OTP-verificado),
  // o filtro é aplicado na própria query — só a entrada desse telefone pode ser cancelada,
  // fechando o IDOR sem afectar o CRUD do Admin (que nunca passa este parâmetro).
  telefone?: string,
): Promise<boolean> {
  let id: Types.ObjectId
  try {
    id = new Types.ObjectId(filaId)
  } catch {
    return false
  }
  const filter: Record<string, unknown> = {
    _id: id,
    tenantSlug,
    status: { $in: ['waiting', 'notified'] },
  }
  if (telefone) filter['normalizedPhone'] = normalizePhone(telefone)

  const result = await WaitlistModel.updateOne(
    filter,
    {
      $set: { status: 'cancelled' },
      $unset: {
        offerCodeHash: 1,
        offerExpiresAt: 1,
        offeredSlotId: 1,
        offeredDate: 1,
        offeredTime: 1,
        offeredOfferId: 1,
        offerClaimId: 1,
        offerClaimExpiresAt: 1,
      },
    },
  ).exec()
  return result.modifiedCount > 0
}

export async function getWaitlistEntryById(
  tenantSlug: string,
  id: string,
): Promise<(WaitlistEntry & { offer?: WaitlistOfferSelection }) | null> {
  let objectId: Types.ObjectId
  try {
    objectId = new Types.ObjectId(id)
  } catch {
    return null
  }
  const doc = await WaitlistModel.findOne({ _id: objectId, tenantSlug }).lean().exec()
  if (!doc) return null

  return {
    id: doc._id.toString(),
    paciente: doc.paciente,
    telefone: doc.telefone,
    status: doc.status,
    createdAt: doc.createdAt,
    ...(doc.dataPref ? { dataPref: doc.dataPref } : {}),
    ...(doc.offerId && doc.unitId && doc.specialtyId && doc.professionalId && doc.serviceId
      ? {
          offer: {
            offerId: doc.offerId,
            unitId: doc.unitId,
            specialtyId: doc.specialtyId,
            professionalId: doc.professionalId,
            serviceId: doc.serviceId,
          },
        }
      : {}),
    ...(doc.humanFollowUpRequired ? { humanFollowUpRequired: true } : {}),
  }
}

export interface WaitlistPage {
  entries: WaitlistEntry[]
  total: number
}

/**
 * Lists all waitlist entries for a tenant, oldest first, paginated.
 * `pagination` defaults to a generous single page (used by the legacy `/waitlist/:tenant`
 * chat-side route, which does not paginate); the Admin panel (`admin.route.ts`) always
 * passes explicit page/limit from the query string.
 */
export async function getWaitlist(
  tenantSlug: string,
  pagination: PaginationParams = { page: 1, limit: 1000 },
): Promise<WaitlistPage> {
  const query = { tenantSlug }
  const skip = paginationSkip(pagination)
  const [docs, total] = await Promise.all([
    WaitlistModel.find(query)
      .sort({ createdAt: 1 })
      .skip(skip)
      .limit(pagination.limit)
      .lean()
      .exec(),
    WaitlistModel.countDocuments(query),
  ])

  const entries = docs.map((d) => ({
    id: d._id.toString(),
    paciente: d.paciente,
    telefone: d.telefone,
    status: d.status,
    createdAt: d.createdAt,
    ...(d.dataPref ? { dataPref: d.dataPref } : {}),
    ...(d.specialtyId ? { specialtyId: d.specialtyId } : {}),
    ...(d.unitId ? { unitId: d.unitId } : {}),
    ...(d.humanFollowUpRequired ? { humanFollowUpRequired: true } : {}),
  }))

  return { entries, total }
}
