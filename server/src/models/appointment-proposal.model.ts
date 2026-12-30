import { Schema, model, type Document } from 'mongoose'

export type AppointmentProposalStatus =
  | 'pending'
  | 'confirming'
  | 'confirmed'
  | 'payment_failed'
  | 'invalidated'

export interface IAppointmentProposal extends Document {
  tenantSlug: string
  proposalId: string
  sessionId: string
  actorKey: string
  channel: 'web' | 'whatsapp'
  status: AppointmentProposalStatus
  active: boolean
  expiresAt: Date
  claimExpiresAt?: Date
  paciente: string
  telefone?: string
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
  insurerId?: string
  data: string
  hora: string
  unidade?: string
  unitAddress?: string
  claimToken?: string
  appointmentId?: string
  shortCode?: string
  appointmentStatus?: 'active' | 'pending_payment'
  checkoutUrl?: string
  paymentInstructions?: string
  paymentExpiryMinutes?: number
  failureCode?: string
  reminderAttemptedAt?: Date
  paymentSmsAttemptedAt?: Date
  scheduleOfferId?: string
  scheduleOfferTimeKey?: string
  createdAt: Date
  updatedAt: Date
}

const AppointmentProposalSchema = new Schema<IAppointmentProposal>(
  {
    tenantSlug: { type: String, required: true },
    proposalId: { type: String, required: true },
    sessionId: { type: String, required: true },
    actorKey: { type: String, required: true },
    channel: { type: String, enum: ['web', 'whatsapp'], required: true },
    status: {
      type: String,
      enum: ['pending', 'confirming', 'confirmed', 'payment_failed', 'invalidated'],
      required: true,
    },
    active: { type: Boolean, required: true, default: true },
    expiresAt: { type: Date, required: true },
    claimExpiresAt: { type: Date },
    paciente: { type: String, required: true, minlength: 2, maxlength: 100 },
    telefone: { type: String },
    unitId: { type: String, required: true },
    specialtyId: { type: String, required: true },
    professionalId: { type: String, required: true },
    serviceId: { type: String, required: true },
    insurerId: { type: String },
    data: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    hora: { type: String, required: true, match: /^\d{2}:\d{2}$/ },
    unidade: { type: String },
    unitAddress: { type: String, maxlength: 300 },
    claimToken: { type: String },
    appointmentId: { type: String },
    shortCode: { type: String },
    appointmentStatus: { type: String, enum: ['active', 'pending_payment'] },
    checkoutUrl: { type: String },
    paymentInstructions: { type: String },
    paymentExpiryMinutes: { type: Number, min: 1 },
    failureCode: { type: String },
    reminderAttemptedAt: { type: Date },
    paymentSmsAttemptedAt: { type: Date },
    scheduleOfferId: { type: String },
    scheduleOfferTimeKey: { type: String },
  },
  { timestamps: true },
)

AppointmentProposalSchema.index(
  { tenantSlug: 1, sessionId: 1, actorKey: 1, channel: 1 },
  {
    unique: true,
    partialFilterExpression: { active: true },
    name: 'uniq_active_appointment_proposal_per_actor_session',
  },
)
AppointmentProposalSchema.index({ tenantSlug: 1, proposalId: 1 }, { unique: true })
AppointmentProposalSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })
AppointmentProposalSchema.index({ tenantSlug: 1, sessionId: 1, actorKey: 1, status: 1 })
AppointmentProposalSchema.index(
  { tenantSlug: 1, scheduleOfferTimeKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      scheduleOfferTimeKey: { $type: 'string' },
      active: true,
      status: { $in: ['pending', 'confirming'] },
    },
    name: 'uniq_schedule_offer_time_proposal',
  },
)

export const AppointmentProposalModel = model<IAppointmentProposal>(
  'AppointmentProposal',
  AppointmentProposalSchema,
)
