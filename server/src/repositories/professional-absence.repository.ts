import {
  ProfessionalAbsenceModel,
  type IProfessionalAbsence,
} from '@models/professional-absence.model'
import { paginationSkip, type PaginationParams } from '@core/pagination'

export interface AbsenceInput {
  tenantSlug: string
  professionalId: string
  dateFrom: string
  dateTo: string
  reason?: string
  createdBy: string
}

export type AbsenceRecord = Pick<
  IProfessionalAbsence,
  'professionalId' | 'dateFrom' | 'dateTo' | 'reason' | 'createdBy' | 'createdAt'
> & { id: string }

function toAbsenceRecord(doc: {
  _id: unknown
  professionalId: string
  dateFrom: string
  dateTo: string
  reason?: string
  createdBy: string
  createdAt: Date
}): AbsenceRecord {
  return {
    id: (doc._id as { toString(): string }).toString(),
    professionalId: doc.professionalId,
    dateFrom: doc.dateFrom,
    dateTo: doc.dateTo,
    ...(doc.reason ? { reason: doc.reason } : {}),
    createdBy: doc.createdBy,
    createdAt: doc.createdAt,
  }
}

export interface AbsencesPage {
  absences: AbsenceRecord[]
  total: number
}

export async function listAbsences(
  tenantSlug: string,
  pagination: PaginationParams,
  professionalId?: string,
): Promise<AbsencesPage> {
  const query: Record<string, unknown> = { tenantSlug }
  if (professionalId) query['professionalId'] = professionalId

  const skip = paginationSkip(pagination)
  const [docs, total] = await Promise.all([
    ProfessionalAbsenceModel.find(query)
      .sort({ dateFrom: -1 })
      .skip(skip)
      .limit(pagination.limit)
      .lean()
      .exec(),
    ProfessionalAbsenceModel.countDocuments(query),
  ])
  return { absences: docs.map(toAbsenceRecord), total }
}

export async function createAbsence(input: AbsenceInput): Promise<AbsenceRecord> {
  const doc = await ProfessionalAbsenceModel.create(input)
  return toAbsenceRecord(doc)
}

export async function deleteAbsence(tenantSlug: string, id: string): Promise<boolean> {
  const result = await ProfessionalAbsenceModel.deleteOne({ _id: id, tenantSlug }).exec()
  return result.deletedCount > 0
}

/** Usado pela agenda (buscar_disponibilidade / ensureReservableSlot) para bloquear slots durante a ausência. */
export async function isProfessionalAbsentOnDate(
  tenantSlug: string,
  professionalId: string,
  date: string,
): Promise<boolean> {
  const count = await ProfessionalAbsenceModel.countDocuments({
    tenantSlug,
    professionalId,
    dateFrom: { $lte: date },
    dateTo: { $gte: date },
  }).exec()
  return count > 0
}
