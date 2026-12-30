import { Schema, model, type Document } from 'mongoose'

export interface IPatientProfile extends Document {
  telefone: string // normalized digits only (e.g. "351919919919")
  tenantSlug: string
  nome: string
  birthDate?: string // canonical YYYY-MM-DD
  unidadeHabitual?: string
  totalConsultas: number
  ultimaConsulta?: string // YYYY-MM-DD
  ultimaUnidade?: string
  createdAt: Date
  updatedAt: Date
}

const PatientProfileSchema = new Schema<IPatientProfile>(
  {
    telefone: { type: String, required: true },
    tenantSlug: { type: String, required: true, index: true },
    nome: { type: String, required: true },
    birthDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
    unidadeHabitual: { type: String },
    totalConsultas: { type: Number, default: 0 },
    ultimaConsulta: { type: String },
    ultimaUnidade: { type: String },
  },
  { timestamps: true },
)

// Unique per patient phone + tenant
PatientProfileSchema.index({ telefone: 1, tenantSlug: 1 }, { unique: true })
// GDPR Art. 5.1e — perfis sem actividade há mais de 2 anos são eliminados automaticamente
PatientProfileSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 2 * 365 * 24 * 60 * 60 })

export const PatientProfileModel = model<IPatientProfile>('PatientProfile', PatientProfileSchema)
