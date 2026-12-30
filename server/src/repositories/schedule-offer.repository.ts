import { randomUUID } from 'node:crypto'
import { ScheduleOfferModel, type IScheduleOffer } from '@models/schedule-offer.model'

export interface NewScheduleOffer {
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
  now?: Date
}

export async function createScheduleOffer(input: NewScheduleOffer): Promise<IScheduleOffer> {
  const now = input.now ?? new Date()
  await ScheduleOfferModel.updateMany(
    { tenantSlug: input.tenantSlug, sessionId: input.sessionId, status: 'active' },
    { $set: { status: 'superseded', updatedAt: now } },
  ).exec()
  return ScheduleOfferModel.create({
    ...input,
    scheduleOfferId: randomUUID(),
    status: 'active',
    expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
  })
}

export async function findActiveScheduleOffer(
  tenantSlug: string,
  sessionId: string,
  scheduleOfferId?: string,
  now = new Date(),
): Promise<IScheduleOffer | null> {
  const offer = await ScheduleOfferModel.findOne({
    tenantSlug,
    sessionId,
    status: 'active',
    ...(scheduleOfferId ? { scheduleOfferId } : {}),
  }).exec()
  if (!offer) return null
  if (offer.expiresAt.getTime() <= now.getTime()) {
    await ScheduleOfferModel.updateOne(
      { _id: offer._id, status: 'active' },
      { $set: { status: 'expired', updatedAt: now } },
    ).exec()
    return null
  }
  return offer
}
