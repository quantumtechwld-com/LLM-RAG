import { PaymentModel, type IPayment, type PaymentStatus } from '@models/payment.model'
import type { Document } from 'mongoose'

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
    >
  >,
): Promise<IPayment | null> {
  return PaymentModel.findOneAndUpdate(
    { tenantSlug, providerRef },
    { $set: { status, ...extra } },
    { new: true },
  )
}

export async function findExpiredPendingPayments(now: Date): Promise<IPayment[]> {
  return PaymentModel.find({ status: 'pending', expiresAt: { $lt: now } })
}
