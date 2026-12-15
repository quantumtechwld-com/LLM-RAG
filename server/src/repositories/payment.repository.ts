import { PaymentModel, type IPayment, type PaymentStatus } from '@models/payment.model'
import { Types } from 'mongoose'
import type { Document } from 'mongoose'
import { paginationSkip, type PaginationParams } from '@core/pagination'

export interface PaymentFilters {
  status?: PaymentStatus
  dateFrom?: string
  dateTo?: string
  method?: string
}

export interface AppointmentSnapshot {
  paciente?: string
  date?: string
  time?: string
  shortCode?: string
}

export interface PaymentsPage {
  payments: (IPayment & { appointment?: AppointmentSnapshot })[]
  total: number
}

export async function createPayment(
  data: Omit<IPayment, keyof Document | 'createdAt' | 'updatedAt'>,
): Promise<IPayment> {
  return PaymentModel.create(data)
}

export async function findPaymentByAppointment(
  tenantSlug: string,
  appointmentId: string,
): Promise<IPayment | null> {
  return PaymentModel.findOne({ tenantSlug, appointmentId }).sort({ createdAt: -1 })
}

export async function findPaymentByProposalId(
  tenantSlug: string,
  proposalId: string,
): Promise<IPayment | null> {
  return PaymentModel.findOne({ tenantSlug, proposalId }).sort({ createdAt: -1 }).exec()
}

export async function findPaymentByProviderRef(
  tenantSlug: string,
  providerRef: string,
): Promise<IPayment | null> {
  return PaymentModel.findOne({ tenantSlug, providerRef })
}

export async function updatePaymentStatus(
  tenantSlug: string,
  providerRef: string,
  status: PaymentStatus,
  extra?: Partial<
    Pick<
      IPayment,
      | 'paidAt'
      | 'refundedAmountCents'
      | 'refundReason'
      | 'refundedBy'
      | 'refundedAt'
      | 'providerRefundRef'
      | 'humanFollowUpRequired'
      | 'humanFollowUpReason'
    >
  >,
): Promise<IPayment | null> {
  return PaymentModel.findOneAndUpdate(
    { tenantSlug, providerRef },
    { $set: { status, ...extra } },
    { new: true },
  )
}

export async function transitionPaymentWithEvent(
  tenantSlug: string,
  providerRef: string,
  status: PaymentStatus,
  eventId: string,
  extra?: Parameters<typeof updatePaymentStatus>[3],
): Promise<IPayment | null> {
  return PaymentModel.findOneAndUpdate(
    { tenantSlug, providerRef, status: 'pending', webhookEventIds: { $ne: eventId } },
    { $set: { status, ...extra }, $addToSet: { webhookEventIds: eventId } },
    { new: true },
  )
}

export async function transitionPendingPayment(
  tenantSlug: string,
  providerRef: string,
  status: PaymentStatus,
): Promise<IPayment | null> {
  return PaymentModel.findOneAndUpdate(
    { tenantSlug, providerRef, status: 'pending' },
    { $set: { status } },
    { new: true },
  )
}

export async function claimPaymentRefund(
  tenantSlug: string,
  providerRef: string,
  amountCents: number,
  reason: string,
  actor: string,
): Promise<IPayment | null> {
  return PaymentModel.findOneAndUpdate(
    { tenantSlug, providerRef, status: 'paid' },
    {
      $set: {
        status: 'refund_pending',
        refundedAmountCents: amountCents,
        refundReason: reason,
        refundedBy: actor,
        refundedAt: new Date(),
        humanFollowUpRequired: false,
      },
    },
    { new: true },
  )
}

export async function recordPaymentWebhookEvent(
  tenantSlug: string,
  providerRef: string,
  eventId: string,
): Promise<boolean> {
  const updated = await PaymentModel.findOneAndUpdate(
    { tenantSlug, providerRef, webhookEventIds: { $ne: eventId } },
    { $addToSet: { webhookEventIds: eventId } },
    { new: true, projection: { _id: 1 } },
  )
  return updated !== null
}

export async function transitionLatePaymentToRefund(
  tenantSlug: string,
  providerRef: string,
  eventId: string,
  status: 'refund_pending' | 'refund_failed',
  extra: Parameters<typeof updatePaymentStatus>[3],
): Promise<IPayment | null> {
  return PaymentModel.findOneAndUpdate(
    {
      tenantSlug,
      providerRef,
      status: { $in: ['expired', 'cancelled'] },
      webhookEventIds: { $ne: eventId },
    },
    { $set: { status, ...extra }, $addToSet: { webhookEventIds: eventId } },
    { new: true },
  )
}

export async function findExpiredPendingPayments(now: Date): Promise<IPayment[]> {
  return PaymentModel.find({ status: 'pending', expiresAt: { $lt: now } })
}

export async function listPayments(
  tenantSlug: string,
  filters: PaymentFilters,
  pagination: PaginationParams,
): Promise<PaymentsPage> {
  const query: Record<string, unknown> = { tenantSlug }
  if (filters.status) query['status'] = filters.status
  if (filters.method) query['method'] = filters.method
  if (filters.dateFrom || filters.dateTo) {
    const range: Record<string, string> = {}
    if (filters.dateFrom) range['$gte'] = filters.dateFrom
    if (filters.dateTo) range['$lte'] = filters.dateTo
    query['createdAt'] = range
  }
  const skip = paginationSkip(pagination)
  const [rawPayments, total] = await Promise.all([
    PaymentModel.aggregate([
      { $match: query },
      { $sort: { createdAt: -1 } },
      { $skip: skip },
      { $limit: pagination.limit },
      {
        $lookup: {
          from: 'appointments',
          let: { apptId: '$appointmentId', tenantSlug: '$tenantSlug' },
          pipeline: [
            // Match both identifier and tenant to prevent cross-tenant appointment data disclosure.
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: [{ $toString: '$_id' }, '$$apptId'] },
                    { $eq: ['$tenantSlug', '$$tenantSlug'] },
                  ],
                },
              },
            },
            { $project: { paciente: 1, date: 1, time: 1, shortCode: 1 } },
          ],
          as: 'appt',
        },
      },
      { $addFields: { appointment: { $first: '$appt' } } },
      { $project: { appt: 0 } },
    ]),
    PaymentModel.countDocuments(query),
  ])
  return {
    payments: rawPayments as unknown as (IPayment & { appointment?: AppointmentSnapshot })[],
    total,
  }
}

export async function findPaymentById(tenantSlug: string, id: string): Promise<IPayment | null> {
  try {
    new Types.ObjectId(id)
  } catch {
    return null
  }
  return PaymentModel.findOne({ _id: id, tenantSlug }).lean().exec() as Promise<IPayment | null>
}

// T07-002: atomic — balancePaidAt guard is in the filter, not a separate read (avoids TOCTOU race)
export async function settleBalanceInDb(
  tenantSlug: string,
  id: string,
  actor: string,
): Promise<IPayment | null> {
  return PaymentModel.findOneAndUpdate(
    { _id: id, tenantSlug, balancePaidAt: { $exists: false } },
    { $set: { balancePaidAt: new Date(), balancePaidBy: actor, balanceDueCents: 0 } },
    { new: true },
  )
}
