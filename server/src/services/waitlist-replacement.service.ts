import {
  getNextEligibleInQueue,
  getNextInQueue,
  markNotified,
  type WaitlistEntry,
} from '@repositories/waitlist.repository'

export interface CancelledAppointmentForReplacement {
  date: string
  offer?: {
    offerId: string
    unitId: string
    specialtyId: string
    professionalId: string
    serviceId: string
  }
}

export async function selectWaitlistReplacement(
  tenantSlug: string,
  cancelled: CancelledAppointmentForReplacement,
): Promise<WaitlistEntry | null> {
  const next = cancelled.offer
    ? await getNextEligibleInQueue(tenantSlug, cancelled.offer, cancelled.date)
    : await getNextInQueue(tenantSlug, cancelled.date)

  if (next) {
    await markNotified(next.id)
  }

  return next
}
