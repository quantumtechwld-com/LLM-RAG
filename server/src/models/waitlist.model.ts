import { Schema, model, type Document } from 'mongoose'

export interface IWaitlistEntry extends Document {
  tenantSlug: string
  paciente: string
  telefone: string
  normalizedPhone?: string
  dataPref?: string
  offerId?: string
  unitId?: string
  specialtyId?: string
  professionalId?: string
  serviceId?: string
  acceptAnyEligibleUnit?: boolean
  humanFollowUpRequired?: boolean
  status: 'waiting' | 'notified' | 'booked' | 'cancelled'
  createdAt: Date
  updatedAt: Date
}

const WaitlistSchema = new Schema<IWaitlistEntry>(
  {
    tenantSlug: { type: String, required: true, index: true },
    paciente: { type: String, required: true },
    telefone: { type: String, required: true },
    normalizedPhone: { type: String },
    dataPref: { type: String },
    offerId: { type: String },
    unitId: { type: String },
    specialtyId: { type: String },
    professionalId: { type: String },
    serviceId: { type: String },
    acceptAnyEligibleUnit: { type: Boolean, default: false },
    humanFollowUpRequired: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ['waiting', 'notified', 'booked', 'cancelled'],
      default: 'waiting',
    },
  },
  { timestamps: true },
)

WaitlistSchema.index({ tenantSlug: 1, status: 1, createdAt: 1 })
WaitlistSchema.index({ tenantSlug: 1, specialtyId: 1, professionalId: 1, serviceId: 1, status: 1 })
WaitlistSchema.index({ tenantSlug: 1, offerId: 1, normalizedPhone: 1, status: 1 })

export const WaitlistModel = model<IWaitlistEntry>('Waitlist', WaitlistSchema)
