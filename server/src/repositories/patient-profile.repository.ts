import { PatientProfileModel } from '@models/patient-profile.model'
import { paginationSkip, type PaginationParams } from '@core/pagination'

export interface PatientProfileSummary {
  nome: string
  birthDate?: string
  unidadeHabitual?: string
  totalConsultas: number
  ultimaConsulta?: string
  ultimaUnidade?: string
}

export interface UpsertProfileData {
  telefone: string
  tenantSlug: string
  nome: string
  unidade?: string
  birthDate?: string
}

/** Normalize a phone to digits only for consistent keying */
function normalizePhone(telefone: string): string {
  return telefone.replace(/\D/g, '')
}

export async function getPatientProfile(
  telefone: string,
  tenantSlug: string,
): Promise<PatientProfileSummary | null> {
  const normalized = normalizePhone(telefone)
  const doc = await PatientProfileModel.findOne({ telefone: normalized, tenantSlug })
    .select('-_id -__v -createdAt -updatedAt -tenantSlug -telefone')
    .lean()
    .exec()

  if (!doc) return null
  return {
    nome: doc.nome,
    totalConsultas: doc.totalConsultas,
    ...(doc.birthDate ? { birthDate: doc.birthDate } : {}),
    ...(doc.unidadeHabitual ? { unidadeHabitual: doc.unidadeHabitual } : {}),
    ...(doc.ultimaConsulta ? { ultimaConsulta: doc.ultimaConsulta } : {}),
    ...(doc.ultimaUnidade ? { ultimaUnidade: doc.ultimaUnidade } : {}),
  }
}

export async function upsertPatientProfile(data: UpsertProfileData): Promise<void> {
  const normalized = normalizePhone(data.telefone)
  const today = new Date().toISOString().slice(0, 10)

  const setFields: Record<string, unknown> = {
    ultimaConsulta: today,
  }
  if (data.unidade) {
    setFields['unidadeHabitual'] = data.unidade
    setFields['ultimaUnidade'] = data.unidade
  }
  if (data.birthDate) setFields['birthDate'] = data.birthDate

  const update: Record<string, unknown> = {
    $set: setFields,
    // Never replace a name already bound to this phone+tenant. Identity conflicts are
    // handled before booking; this is the final database-level protection against a
    // late side effect silently overwriting the existing profile.
    $setOnInsert: { nome: data.nome },
    $inc: { totalConsultas: 1 },
  }

  await PatientProfileModel.findOneAndUpdate(
    { telefone: normalized, tenantSlug: data.tenantSlug },
    update,
    { upsert: true, new: true },
  ).exec()
}

/** Persists identity data without incrementing consultation counters. */
export async function savePatientBirthDate(data: {
  telefone: string
  tenantSlug: string
  nome: string
  birthDate: string
}): Promise<void> {
  const normalized = normalizePhone(data.telefone)
  await PatientProfileModel.findOneAndUpdate(
    { telefone: normalized, tenantSlug: data.tenantSlug },
    {
      $set: { birthDate: data.birthDate },
      $setOnInsert: { nome: data.nome, totalConsultas: 0 },
    },
    { upsert: true, new: true },
  ).exec()
}

/**
 * Deletes the patient profile for a given phone + tenant.
 * Returns 1 if deleted, 0 if not found (for GDPR audit).
 */
export async function deletePatientProfile(telefone: string, tenantSlug: string): Promise<number> {
  const normalized = normalizePhone(telefone)
  const result = await PatientProfileModel.deleteOne({ telefone: normalized, tenantSlug }).exec()
  return result.deletedCount
}

export interface PatientProfileListItem extends PatientProfileSummary {
  telefone: string // masked: last 4 digits visible, e.g. +351 *** *** 1919
  tenantSlug: string
  createdAt: string
  updatedAt: string
}

export interface PatientProfilesPage {
  profiles: PatientProfileListItem[]
  total: number
}

/** List patient profiles for a tenant, ordered by most recently updated, paginated. */
export async function listPatientProfiles(
  tenantSlug: string,
  pagination: PaginationParams,
): Promise<PatientProfilesPage> {
  const query = { tenantSlug }
  const skip = paginationSkip(pagination)
  const [docs, total] = await Promise.all([
    PatientProfileModel.find(query)
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(pagination.limit)
      .lean()
      .exec(),
    PatientProfileModel.countDocuments(query),
  ])

  const profiles = docs.map((d) => ({
    // Mask phone: show only last 4 digits
    telefone: d.telefone.length >= 4 ? `+*** *** *** ${d.telefone.slice(-4)}` : '****',
    tenantSlug: d.tenantSlug,
    nome: d.nome,
    totalConsultas: d.totalConsultas,
    createdAt: d.createdAt.toISOString().slice(0, 10),
    updatedAt: d.updatedAt.toISOString().slice(0, 10),
    ...(d.unidadeHabitual ? { unidadeHabitual: d.unidadeHabitual } : {}),
    ...(d.ultimaConsulta ? { ultimaConsulta: d.ultimaConsulta } : {}),
    ...(d.ultimaUnidade ? { ultimaUnidade: d.ultimaUnidade } : {}),
  }))

  return { profiles, total }
}
