import { Schema, model, type Document } from 'mongoose'
import type { PendingAppointmentTime } from '@shared/types'

interface IMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
  senderType?: 'patient' | 'bot' | 'human'
  actor?: string
  messageSid?: string
  audioTranscribed?: boolean
  paymentConfirmationKey?: string
  createdAt?: Date
  clientMessageId?: string
  deliveryStatus?: 'pending' | 'sent' | 'failed' | 'delivery_unknown'
  deliveryErrorCode?: string
}

export type HandoffStatus = 'bot' | 'waiting_human' | 'human_active'

export interface ISessionHandoffSummary {
  intent?: string
  collectedData?: Record<string, string>
  transferReason?: string
}

export type SessionJourneyStage =
  | 'started'
  | 'otp_pending'
  | 'otp_verified'
  | 'appointment_reserved'

export interface ISessionJourney extends PendingAppointmentTime {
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
  // F-DISAMBIG (2026-07-25): IDs canónicos do catálogo operacional já resolvidos nesta sessão
  // (unidade/especialidade/profissional/serviço) — permite a listar_opcoes_agenda não repetir
  // perguntas de desambiguação já respondidas em turnos anteriores. Só usados quando o tenant
  // tem agent.catalogDisambiguationMemory activo (ver shared/types.ts).
  resolvedUnitId?: string
  resolvedSpecialtyId?: string
  resolvedProfessionalId?: string
  resolvedServiceId?: string
  // Explicit scheduling intent captured from the user's own message. These fields survive
  // identity/OTP turns so a model-generated tool call cannot replace a selected professional
  // with stale context from an older turn.
  pendingProfessionalId?: string
  pendingSpecialtyId?: string
  pendingUnitId?: string
  pendingServiceId?: string
  pendingCatalogIntentUpdatedAt?: Date
  resolvedDate?: string
  resolvedTime?: string
  pendingPaymentReplacementAppointmentId?: string
  pendingPaymentReplacementDate?: string
  pendingPaymentReplacementTime?: string
  pendingPaymentReplacementExpiresAt?: Date
  paymentStateNoticeKey?: string
  scheduleOfferId?: string
  bookingFailureCount?: number
  pendingCatalogOptions?: Array<{
    tipo: 'unidade' | 'servico'
    id: string
    name: string
  }>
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
  handoffStatus?: HandoffStatus
  handoffPausedUntil?: Date
  handoffAssignedTo?: string
  handoffSummary?: ISessionHandoffSummary
  handoffReason?: 'patient_request' | 'low_confidence' | 'manual' | 'outside_hours' | 'sla_expired'
  handoffLastTransitionReason?: string
  handoffRequestedAt?: Date
  handoffNotificationSentAt?: Date
  handoffLowConfidenceAlertedAt?: Date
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
    patientName: { type: String },
    pendingPatientName: { type: String },
    birthDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
    birthDateVerifiedAt: { type: Date },
    birthDateAttempts: { type: Number, min: 0, max: 3 },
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
    pendingProfessionalId: { type: String },
    pendingSpecialtyId: { type: String },
    pendingUnitId: { type: String },
    pendingServiceId: { type: String },
    pendingCatalogIntentUpdatedAt: { type: Date },
    resolvedDate: { type: String },
    resolvedTime: { type: String },
    pendingTime: { type: String },
    pendingTimeDate: { type: String },
    pendingTimeExpiresAt: { type: Date },
    pendingTimeAttempts: { type: Number, min: 0, max: 3 },
    pendingPaymentReplacementAppointmentId: { type: String },
    pendingPaymentReplacementDate: { type: String },
    pendingPaymentReplacementTime: { type: String },
    pendingPaymentReplacementExpiresAt: { type: Date },
    paymentStateNoticeKey: { type: String },
    scheduleOfferId: { type: String },
    bookingFailureCount: { type: Number, min: 0, max: 2 },
    pendingCatalogOptions: [
      {
        tipo: { type: String, enum: ['unidade', 'servico'], required: true },
        id: { type: String, required: true },
        name: { type: String, required: true },
        _id: false,
      },
    ],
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
        senderType: { type: String, enum: ['patient', 'bot', 'human'] },
        actor: { type: String },
        messageSid: { type: String },
        audioTranscribed: { type: Boolean },
        paymentConfirmationKey: { type: String },
        createdAt: { type: Date, default: Date.now },
        clientMessageId: { type: String },
        deliveryStatus: { type: String, enum: ['pending', 'sent', 'failed', 'delivery_unknown'] },
        deliveryErrorCode: { type: String },
        _id: false,
      },
    ],
    journey: { type: SessionJourneySchema, required: false },
    consentGiven: { type: Boolean },
    consentAt: { type: Date },
    channel: { type: String, enum: ['web', 'whatsapp'] },
    handoffStatus: { type: String, enum: ['bot', 'waiting_human', 'human_active'], default: 'bot' },
    handoffPausedUntil: { type: Date },
    handoffAssignedTo: { type: String },
    handoffSummary: {
      intent: { type: String },
      collectedData: { type: Map, of: String },
      transferReason: { type: String },
      _id: false,
    },
    handoffReason: {
      type: String,
      enum: ['patient_request', 'low_confidence', 'manual', 'outside_hours', 'sla_expired'],
    },
    handoffLastTransitionReason: { type: String },
    handoffRequestedAt: { type: Date },
    handoffNotificationSentAt: { type: Date },
    handoffLowConfidenceAlertedAt: { type: Date },
  },
  { timestamps: true },
)

SessionSchema.index({ sessionId: 1, tenantSlug: 1 }, { unique: true })
SessionSchema.index({ tenantSlug: 1, actorKey: 1 })
// GDPR Art. 5.1e — sessões expiram automaticamente após 90 dias
SessionSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 })

export const SessionModel = model<ISession>('Session', SessionSchema)
