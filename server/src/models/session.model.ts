import { Schema, model, type Document } from 'mongoose'

interface IMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
}

export type SessionJourneyStage =
  | 'started'
  | 'otp_pending'
  | 'otp_verified'
  | 'appointment_reserved'

export interface ISessionJourney {
  currentStage: SessionJourneyStage
  normalizedPhone?: string
  isPhoneVerified?: boolean
  specialty?: string
  startedAt: Date
  lastUpdatedAt: Date
  otpSentAt?: Date
  otpVerifiedAt?: Date
  appointmentReservedAt?: Date
  // F-DISAMBIG (2026-07-25): IDs canónicos do catálogo operacional já resolvidos nesta sessão
  // (unidade/especialidade/profissional/serviço) — permite a listar_opcoes_agenda não repetir
  // perguntas de desambiguação já respondidas em turnos anteriores. Só usados quando o tenant
  // tem agent.catalogDisambiguationMemory activo (ver shared/types.ts).
  resolvedUnitId?: string
  resolvedSpecialtyId?: string
  resolvedProfessionalId?: string
  resolvedServiceId?: string
}

export interface ISession extends Document {
  sessionId: string
  tenantSlug: string
  actorKey: string
  messages: IMessage[]
  journey?: ISessionJourney
  consentGiven?: boolean // GDPR Art. 7 — consentimento explícito do utilizador
  consentAt?: Date
  channel?: 'web' | 'whatsapp'
  createdAt: Date
  updatedAt: Date
}

const SessionJourneySchema = new Schema<ISessionJourney>(
  {
    currentStage: {
      type: String,
      required: true,
      enum: ['started', 'otp_pending', 'otp_verified', 'appointment_reserved'],
    },
    normalizedPhone: { type: String },
    isPhoneVerified: { type: Boolean },
    specialty: { type: String },
    startedAt: { type: Date, required: true },
    lastUpdatedAt: { type: Date, required: true },
    otpSentAt: { type: Date },
    otpVerifiedAt: { type: Date },
    appointmentReservedAt: { type: Date },
    resolvedUnitId: { type: String },
    resolvedSpecialtyId: { type: String },
    resolvedProfessionalId: { type: String },
    resolvedServiceId: { type: String },
  },
  { _id: false },
)

const SessionSchema = new Schema<ISession>(
  {
    sessionId: { type: String, required: true },
    tenantSlug: { type: String, required: true },
    actorKey: { type: String, required: true },
    messages: [
      {
        role: { type: String, required: true, enum: ['user', 'assistant', 'system'] },
        content: { type: String, required: true },
        _id: false,
      },
    ],
    journey: { type: SessionJourneySchema, required: false },
    consentGiven: { type: Boolean },
    consentAt: { type: Date },
    channel: { type: String, enum: ['web', 'whatsapp'] },
  },
  { timestamps: true },
)

SessionSchema.index({ sessionId: 1, tenantSlug: 1 }, { unique: true })
SessionSchema.index({ tenantSlug: 1, actorKey: 1 })
// GDPR Art. 5.1e — sessões expiram automaticamente após 90 dias
SessionSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 })

export const SessionModel = model<ISession>('Session', SessionSchema)
