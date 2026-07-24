import { Schema, model, type Document } from 'mongoose'

/**
 * F2 — Ausência de profissional (férias, baixa médica, formações, etc.).
 * Intervalo de datas (inclusive) durante o qual o profissional não tem agenda disponível.
 * `dateFrom`/`dateTo` no formato YYYY-MM-DD — comparáveis lexicograficamente como strings,
 * na mesma convenção usada em `IAppointment.date`.
 */
export interface IProfessionalAbsence extends Document {
  tenantSlug: string
  professionalId: string
  dateFrom: string
  dateTo: string
  reason?: string
  createdBy: string
  createdAt: Date
}

const ProfessionalAbsenceSchema = new Schema<IProfessionalAbsence>(
  {
    tenantSlug: { type: String, required: true, index: true },
    professionalId: { type: String, required: true },
    dateFrom: { type: String, required: true },
    dateTo: { type: String, required: true },
    reason: { type: String },
    createdBy: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
)

ProfessionalAbsenceSchema.index({ tenantSlug: 1, professionalId: 1, dateFrom: 1, dateTo: 1 })

export const ProfessionalAbsenceModel = model<IProfessionalAbsence>(
  'ProfessionalAbsence',
  ProfessionalAbsenceSchema,
)
