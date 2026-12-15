import { Schema, model, type Document } from 'mongoose'

export interface IWaitlistPromotionAttempt {
  sourceId: string
  reason: 'declined' | 'expired' | 'sms_failed' | 'unavailable'
}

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
  offerCodeHash?: string
  offerExpiresAt?: Date
  offeredSlotId?: string
  offeredDate?: string
  offeredTime?: string
  offeredOfferId?: string
  promotionSourceId?: string
  promotionAttempts?: IWaitlistPromotionAttempt[]
  offerClaimId?: string
  offerClaimExpiresAt?: Date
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
    offerCodeHash: { type: String, select: false },
    offerExpiresAt: { type: Date },
    offeredSlotId: { type: String },
    offeredDate: { type: String },
    offeredTime: { type: String },
    offeredOfferId: { type: String },
    promotionSourceId: { type: String, select: false },
    promotionAttempts: {
      type: [
        new Schema<IWaitlistPromotionAttempt>(
          {
            sourceId: { type: String, required: true },
            reason: {
              type: String,
              enum: ['declined', 'expired', 'sms_failed', 'unavailable'],
              required: true,
            },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    offerClaimId: { type: String, select: false },
    offerClaimExpiresAt: { type: Date },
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
WaitlistSchema.index(
  { tenantSlug: 1, offeredSlotId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'notified', offeredSlotId: { $exists: true } },
    name: 'uniq_active_waitlist_offer_per_slot',
  },
)
WaitlistSchema.index({ status: 1, offerExpiresAt: 1 })
WaitlistSchema.index({ tenantSlug: 1, promotionSourceId: 1, status: 1 })

export const WaitlistModel = model<IWaitlistEntry>('Waitlist', WaitlistSchema)
