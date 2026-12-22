import { Schema, model, type Document, type Model } from 'mongoose'
import type { ReturnEligibilityRole } from './operational-catalog.model'
import { generateShortCode } from '@utils/short-code'

export type NoShowRisk = 'low' | 'medium' | 'high'
export type AppointmentPaymentRegime = 'private' | 'partner_insurance'

export interface IAppointmentOfferSnapshot {
  unitName: string
  specialtyName: string
  professionalName: string
  serviceName: string
  eligibilityRequired: boolean
  returnEligibilityRole?: ReturnEligibilityRole
}

export interface IAppointmentCommercialSnapshot {
  privatePriceCents: number
  coveragePercent: number
  coverageCents: number
  patientCopaymentCents: number
  currency: string
  regime: AppointmentPaymentRegime
  insurerId?: string
  insurerName?: string
  effectiveAt: Date
}

export type AppointmentCalendarSyncStatus =
  | 'not_required'
  | 'pending'
  | 'processing'
  | 'synced'
  | 'retry'
  | 'failed'
  | 'disconnected'

export interface IAppointmentCalendarSync {
  status: AppointmentCalendarSyncStatus
  eventId?: string
  /** Snapshot prevents timezone/config edits from changing an existing event's interpretation. */
  timezone?: string
  attempts: number
  nextAttemptAt?: Date
  lastAttemptAt?: Date
  operation?: 'upsert' | 'delete' | 'move'
  previousProfessionalId?: string
  eventKind?: 'hold' | 'appointment'
  eventAttempt?: number
}

export interface IAppointmentWaitlistPromotion {
  state: 'pending' | 'processing' | 'active' | 'completed' | 'skipped'
  sourceId: string
  slotId: string
  date: string
  time: string
  offer?: {
    offerId?: string
    unitId?: string
    specialtyId?: string
    professionalId?: string
    serviceId?: string
  }
  activeEntryId?: string
  activeOfferExpiresAt?: Date
  leaseId?: string
  leaseExpiresAt?: Date
  attempts: number
}

export interface IAppointment extends Document {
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
  /** Código curto amigável mostrado ao paciente (chat/SMS) em vez do ObjectId de 24 caracteres.
   *  Gerado automaticamente no hook `pre('validate')` abaixo — nunca definido manualmente pelo
   *  código de aplicação. Único por tenant (ver índice mais abaixo). */
  shortCode: string
  offerId?: string
  unitId?: string
  specialtyId?: string
  professionalId?: string
  serviceId?: string
  offerSnapshot?: IAppointmentOfferSnapshot
  commercialSnapshot?: IAppointmentCommercialSnapshot
  /** Immutable decision made when this appointment was reserved. */
  paymentRequiredAtBooking?: boolean
  calendarSync?: IAppointmentCalendarSync
  waitlistPromotion?: IAppointmentWaitlistPromotion
  status: 'pending_payment' | 'active' | 'attended' | 'no_show' | 'cancelled'
  attendedAt?: Date
  statusChangedBy?: string
  noShowScore?: number
  noShowRisk?: NoShowRisk
  noShowFactors?: string[]
  createdAt: Date
  updatedAt: Date
}

const AppointmentOfferSnapshotSchema = new Schema<IAppointmentOfferSnapshot>(
  {
    unitName: { type: String, required: true },
    specialtyName: { type: String, required: true },
    professionalName: { type: String, required: true },
    serviceName: { type: String, required: true },
    eligibilityRequired: { type: Boolean, required: true },
    returnEligibilityRole: { type: String, enum: ['none', 'qualifying_origin', 'eligible_return'] },
  },
  { _id: false },
)

const AppointmentCommercialSnapshotSchema = new Schema<IAppointmentCommercialSnapshot>(
  {
    privatePriceCents: { type: Number, required: true, min: 0 },
    coveragePercent: { type: Number, required: true, min: 0, max: 100 },
    coverageCents: { type: Number, required: true, min: 0 },
    patientCopaymentCents: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true },
    regime: { type: String, enum: ['private', 'partner_insurance'], required: true },
    insurerId: { type: String },
    insurerName: { type: String },
    effectiveAt: { type: Date, required: true },
  },
  { _id: false },
)

const AppointmentCalendarSyncSchema = new Schema<IAppointmentCalendarSync>(
  {
    status: {
      type: String,
      enum: ['not_required', 'pending', 'processing', 'synced', 'retry', 'failed', 'disconnected'],
      required: true,
    },
    eventId: { type: String },
    timezone: { type: String },
    attempts: { type: Number, required: true, min: 0, default: 0 },
    nextAttemptAt: { type: Date },
    lastAttemptAt: { type: Date },
    operation: { type: String, enum: ['upsert', 'delete', 'move'] },
    previousProfessionalId: { type: String },
    eventKind: { type: String, enum: ['hold', 'appointment'] },
    eventAttempt: { type: Number, min: 0 },
  },
  { _id: false },
)

const AppointmentWaitlistPromotionSchema = new Schema<IAppointmentWaitlistPromotion>(
  {
    state: {
      type: String,
      enum: ['pending', 'processing', 'active', 'completed', 'skipped'],
      required: true,
    },
    sourceId: { type: String, required: true },
    slotId: { type: String, required: true },
    date: { type: String, required: true },
    time: { type: String, required: true },
    offer: {
      offerId: { type: String },
      unitId: { type: String },
      specialtyId: { type: String },
      professionalId: { type: String },
      serviceId: { type: String },
    },
    activeEntryId: { type: String },
    activeOfferExpiresAt: { type: Date },
    leaseId: { type: String, select: false },
    leaseExpiresAt: { type: Date },
    attempts: { type: Number, required: true, min: 0, default: 0 },
  },
  { _id: false },
)

const AppointmentSchema = new Schema<IAppointment>(
  {
    tenantSlug: { type: String, required: true, index: true },
    slotId: { type: String, required: true },
    proposalId: { type: String },
    proposalSessionId: { type: String },
    proposalActorKey: { type: String },
    proposalChannel: { type: String, enum: ['web', 'whatsapp'] },
    paciente: { type: String, required: true },
    date: { type: String, required: true },
    time: { type: String, required: true },
    telefone: { type: String },
    unidade: { type: String },
    shortCode: { type: String },
    offerId: { type: String },
    unitId: { type: String },
    specialtyId: { type: String },
    professionalId: { type: String },
    serviceId: { type: String },
    offerSnapshot: { type: AppointmentOfferSnapshotSchema },
    commercialSnapshot: { type: AppointmentCommercialSnapshotSchema },
    paymentRequiredAtBooking: { type: Boolean },
    calendarSync: { type: AppointmentCalendarSyncSchema },
    waitlistPromotion: { type: AppointmentWaitlistPromotionSchema },
    status: {
      type: String,
      enum: ['pending_payment', 'active', 'attended', 'no_show', 'cancelled'],
      default: 'active',
    },
    attendedAt: { type: Date },
    statusChangedBy: { type: String },
    noShowScore: { type: Number },
    noShowRisk: { type: String, enum: ['low', 'medium', 'high'] },
    noShowFactors: { type: [String] },
  },
  { timestamps: true },
)

AppointmentSchema.index({ tenantSlug: 1, slotId: 1, status: 1 })
AppointmentSchema.index({ tenantSlug: 1, date: 1, status: 1 })
AppointmentSchema.index(
  { tenantSlug: 1, status: 1, 'waitlistPromotion.state': 1, 'waitlistPromotion.leaseExpiresAt': 1 },
  { name: 'appointment_waitlist_promotion_recovery' },
)
AppointmentSchema.index(
  {
    tenantSlug: 1,
    professionalId: 1,
    status: 1,
    'calendarSync.status': 1,
    'calendarSync.nextAttemptAt': 1,
  },
  { name: 'appointment_calendar_sync_retry' },
)
AppointmentSchema.index(
  {
    tenantSlug: 1,
    'calendarSync.previousProfessionalId': 1,
    status: 1,
    'calendarSync.status': 1,
    'calendarSync.nextAttemptAt': 1,
  },
  { name: 'appointment_calendar_sync_move' },
)
AppointmentSchema.index(
  { tenantSlug: 1, proposalId: 1 },
  {
    unique: true,
    partialFilterExpression: { proposalId: { $exists: true } },
    name: 'uniq_appointment_proposal_per_tenant',
  },
)

AppointmentSchema.index(
  { tenantSlug: 1, slotId: 1 },
  {
    unique: true,
    // renamed from uniq_active_appointment_slot_per_tenant — partialFilterExpression changed; old index must be dropped manually post-deploy
    partialFilterExpression: { status: { $in: ['active', 'pending_payment'] } },
    name: 'uniq_bookable_appointment_slot_per_tenant',
  },
)

// BUG-FIX (2026-07-24 — produção): `sparse: true` num índice ÚNICO COMPOSTO só exclui um
// documento quando TODOS os campos do índice estão ausentes — como `tenantSlug` está sempre
// presente (obrigatório), consultas legadas sem `shortCode` continuavam a entrar no índice com
// um valor `null` implícito, colidindo todas entre si em `{tenantSlug, shortCode: null}` e
// fazendo falhar a criação do índice em produção com E11000 logo no arranque do servidor
// (confirmado em `/var/log/mongodb/mongod.log`: "Index build: failed" com dup key
// `{tenantSlug:"cmp", shortCode:null}"`, 43 consultas legadas afectadas). `partialFilterExpression`
// resolve correctamente: só indexa documentos onde `shortCode` realmente existe, independentemente
// da presença de outros campos do índice composto.
AppointmentSchema.index(
  { tenantSlug: 1, shortCode: 1 },
  {
    unique: true,
    partialFilterExpression: { shortCode: { $exists: true } },
    name: 'uniq_appointment_shortcode_per_tenant',
  },
)

// Gera automaticamente um shortCode único por tenant em toda a via de criação de uma consulta
// (createAppointment em appointment.repository.ts, e a criação directa dentro da transacção de
// consumeReturnGrantAndCreateAppointment em return-grant.repository.ts) — nenhum código de
// aplicação define `shortCode` manualmente. Faz uma verificação prévia de existência (reduz a
// probabilidade de colisão a praticamente zero); o índice único acima continua a ser a garantia
// definitiva contra corridas concorrentes — os repositórios que chamam `.create()` fazem retry
// nesse cenário residual (ver `isShortCodeConflict` em appointment.repository.ts).
AppointmentSchema.pre('validate', async function () {
  if (this.shortCode) {
    return
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateShortCode()
    const exists = await (this.constructor as Model<IAppointment>).exists({
      tenantSlug: this.tenantSlug,
      shortCode: candidate,
    })
    if (!exists) {
      this.shortCode = candidate
      return
    }
  }
  throw new Error('Não foi possível gerar um código curto único para a consulta.')
})

export const AppointmentModel = model<IAppointment>('Appointment', AppointmentSchema)
