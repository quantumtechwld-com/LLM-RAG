import { Schema, model, type Document } from 'mongoose'

export type ScheduleOfferStatus = 'active' | 'superseded' | 'expired'

export interface IScheduleOffer extends Document {
  scheduleOfferId: string
  tenantSlug: string
  sessionId: string
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
  date: string
  slots: string[]
  origin: 'catalog' | 'google_calendar'
  timezone: string
  status: ScheduleOfferStatus
  createdAt: Date
  expiresAt: Date
}

const ScheduleOfferSchema = new Schema<IScheduleOffer>(
  {
    scheduleOfferId: { type: String, required: true, unique: true },
    tenantSlug: { type: String, required: true },
    sessionId: { type: String, required: true },
    unitId: { type: String, required: true },
    specialtyId: { type: String, required: true },
    professionalId: { type: String, required: true },
    serviceId: { type: String, required: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    slots: { type: [String], required: true },
    origin: { type: String, enum: ['catalog', 'google_calendar'], required: true },
    timezone: { type: String, required: true },
    status: { type: String, enum: ['active', 'superseded', 'expired'], required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
)

ScheduleOfferSchema.index({ tenantSlug: 1, sessionId: 1, status: 1 })
ScheduleOfferSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'ttl_schedule_offer' })

export const ScheduleOfferModel = model<IScheduleOffer>('ScheduleOffer', ScheduleOfferSchema)
