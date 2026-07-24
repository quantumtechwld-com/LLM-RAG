import { Types } from 'mongoose'
import { WaitlistModel } from '@models/waitlist.model'
import { paginationSkip, type PaginationParams } from '@core/pagination'

function normalizePhone(telefone: string): string {
  return telefone.replace(/\D/g, '')
}

export interface WaitlistEntry {
  id: string
  paciente: string
  telefone: string
  dataPref?: string
  specialtyId?: string
  status: 'waiting' | 'notified' | 'booked' | 'cancelled'
  createdAt: Date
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
    { status: 'cancelled', humanFollowUpRequired: true },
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

  const result = await WaitlistModel.updateOne(filter, { status: 'cancelled' }).exec()
  return result.modifiedCount > 0
}

export async function getWaitlistEntryById(
  tenantSlug: string,
  id: string,
): Promise<WaitlistEntry | null> {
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
  }))

  return { entries, total }
}
