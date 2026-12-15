import { logger } from '../../logger'
import { env } from '../../env'
import type { TenantPaymentConfig } from '@shared/types'
import { getPaymentProvider } from './registry'
import {
  createPayment,
  findPaymentByAppointment,
  findPaymentByProposalId,
  findPaymentByProviderRef,
  updatePaymentStatus,
  findExpiredPendingPayments,
  findPaymentById,
  settleBalanceInDb,
} from '@repositories/payment.repository'
import { getAppointmentById, updateAppointmentStatus } from '@repositories/appointment.repository'
import { selectWaitlistReplacement } from '@services/waitlist-replacement.service'
import {
  sendWaitlistNotification,
  sendManualAppointmentConfirmation,
} from '@services/notification.service'
import { AuditLogModel } from '@models/audit-log.model'
import { PaymentModel, type IPayment, type PaymentStatus } from '@models/payment.model'
import type { Document } from 'mongoose'
import type { RefundRequest } from './provider.interface'
import { RefundNotSupportedError } from './provider.interface'

// PAY-002: || instead of ?? — ?? does not fall back on empty string (env default)
const BASE_URL =
  env.APP_BASE_URL || (env.NODE_ENV === 'production' ? '' : `http://localhost:${env.PORT}`)

export interface CreatePaymentForAppointmentInput {
  tenantSlug: string
  appointmentId: string
  proposalId?: string
  paymentConfig: TenantPaymentConfig
  amountCents: number
  customerPhone?: string
}

export interface CreatePaymentResult {
  payment: IPayment
  reused?: boolean
  checkoutUrl?: string
  instructions?: string
}

export async function createPaymentForAppointment(
  input: CreatePaymentForAppointmentInput,
): Promise<CreatePaymentResult> {
  const { tenantSlug, appointmentId, proposalId, paymentConfig, amountCents, customerPhone } = input

  await PaymentModel.init()
  const existing = proposalId
    ? await findPaymentByProposalId(tenantSlug, proposalId)
    : await findPaymentByAppointment(tenantSlug, appointmentId)
  if (existing) {
    if (existing.status !== 'pending') {
      const error = new Error('Existing appointment payment is no longer pending') as Error & { code: string }
      error.code = 'PAYMENT_UNAVAILABLE'
      throw error
    }
    return {
      payment: existing,
      reused: true,
      ...(existing.checkoutUrl ? { checkoutUrl: existing.checkoutUrl } : {}),
      ...(existing.instructions ? { instructions: existing.instructions } : {}),
    }
  }

  const adapter = getPaymentProvider(paymentConfig.provider)
  if (!adapter) {
    throw new Error(`Payment provider not registered: ${paymentConfig.provider}`)
  }

  const expiryMinutes = paymentConfig.expiryMinutes ?? 30

  const returnBase = (paymentConfig.returnUrl ?? `${BASE_URL}/${tenantSlug}`).replace(/\/$/, '')
  const result = await adapter.createCheckout({
    tenantSlug,
    appointmentId,
    idempotencyKey: proposalId
      ? `appointment-proposal:${tenantSlug}:${proposalId}`
      : `appointment-payment:${tenantSlug}:${appointmentId}`,
    expiryMinutes,
    amountCents,
    currency: paymentConfig.currency,
    preferredMethods: paymentConfig.methods ?? ['card'],
    ...(customerPhone ? { customerPhone } : {}),
    successUrl: `${returnBase}?payment=success&appointmentId=${appointmentId}`,
    cancelUrl: `${returnBase}?payment=cancelled&appointmentId=${appointmentId}`,
    metadata: { appointmentId },
  })

  let payment: IPayment
  try {
    payment = await createPayment({
      tenantSlug,
      appointmentId,
      ...(proposalId ? { proposalId } : {}),
      provider: paymentConfig.provider,
      method: paymentConfig.methods?.[0],
      providerRef: result.providerRef,
      checkoutUrl: result.checkoutUrl,
      instructions: result.instructions,
      amountCents,
      currency: paymentConfig.currency,
      status: 'pending',
      expiresAt: result.expiresAt,
    } as Omit<IPayment, keyof Document | 'createdAt' | 'updatedAt'>)
  } catch (error) {
    if (proposalId && (error as { code?: unknown }).code === 11000) {
      const raced = await findPaymentByProposalId(tenantSlug, proposalId)
      if (raced?.status === 'pending') {
        return {
          payment: raced,
          reused: true,
          ...(raced.checkoutUrl ? { checkoutUrl: raced.checkoutUrl } : {}),
          ...(raced.instructions ? { instructions: raced.instructions } : {}),
        }
      }
    }
    throw error
  }
  logger.info(
    { event: 'payment.created', tenantSlug, appointmentId, providerRef: result.providerRef },
    'Payment created for appointment',
  )

  return {
    payment,
    ...(result.checkoutUrl ? { checkoutUrl: result.checkoutUrl } : {}),
    ...(result.instructions ? { instructions: result.instructions } : {}),
  }
}

export async function handleWebhook(
  tenantSlug: string,
  provider: string,
  rawBody: Buffer,
  headers: Record<string, string>,
): Promise<void> {
  const adapter = getPaymentProvider(provider)
  if (!adapter) {
    logger.warn(
      { event: 'payment.webhook.unknown_provider', tenantSlug, provider },
      'Unknown provider',
    )
    return
  }

  const valid = adapter.verifyWebhookSignature(rawBody, headers, env.STRIPE_WEBHOOK_SECRET)
  if (!valid) {
    logger.warn(
      { event: 'payment.webhook.invalid_signature', tenantSlug, provider },
      'Invalid webhook signature',
    )
    throw new Error('Invalid webhook signature')
  }

  let event
  try {
    event = await adapter.parseWebhookEvent(rawBody, headers, env.STRIPE_WEBHOOK_SECRET)
  } catch (err) {
    // unhandled event types are not errors — just ignore
    logger.info(
      { event: 'payment.webhook.ignored', tenantSlug, provider, err },
      'Webhook event ignored',
    )
    return
  }

  const existing = await findPaymentByProviderRef(tenantSlug, event.providerRef)
  if (!existing) {
    logger.warn(
      { event: 'payment.webhook.not_found', tenantSlug, providerRef: event.providerRef },
      'Payment not found for webhook',
    )
    return
  }

  // PAY-006: satisfies ensures all terminal statuses are valid PaymentStatus values at compile time
  const TERMINAL_STATUSES = [
    'paid',
    'failed',
    'expired',
    'cancelled',
    'refunded',
    'refund_pending',
    'refund_failed',
  ] as const satisfies readonly PaymentStatus[]
  if ((TERMINAL_STATUSES as readonly string[]).includes(existing.status)) return

  if (event.status === 'paid') {
    await updatePaymentStatus(tenantSlug, event.providerRef, 'paid', { paidAt: new Date() })
    if (event.paymentMethodType) {
      await PaymentModel.updateOne(
        { tenantSlug, providerRef: event.providerRef },
        { $set: { method: event.paymentMethodType } },
      )
    }
    await updateAppointmentStatus(existing.appointmentId, tenantSlug, 'active')
    logger.info(
      { event: 'payment.confirmed', tenantSlug, appointmentId: existing.appointmentId },
      'Payment confirmed — appointment activated',
    )
    // fire-and-forget: SMS de confirmacao ao paciente (equivalente ao fluxo de marcacao directa)
    getAppointmentById(existing.appointmentId, tenantSlug)
      .then((appt) => {
        if (!appt?.telefone) return
        return sendManualAppointmentConfirmation({
          consultaId: appt.shortCode ?? existing.appointmentId,
          paciente: appt.paciente,
          date: appt.date,
          time: appt.time,
          tenantSlug,
          telefone: appt.telefone,
        })
      })
      .catch((err: unknown) =>
        logger.error(
          {
            err,
            event: 'payment.confirmed.sms_failed',
            tenantSlug,
            appointmentId: existing.appointmentId,
          },
          'SMS de confirmacao falhou apos pagamento',
        ),
      )
  } else if (event.status === 'failed' || event.status === 'expired') {
    const paymentStatus = event.status === 'expired' ? 'expired' : 'failed'
    await updatePaymentStatus(tenantSlug, event.providerRef, paymentStatus)
    await updateAppointmentStatus(existing.appointmentId, tenantSlug, 'cancelled')
    logger.info(
      {
        event: 'payment.cancelled',
        tenantSlug,
        appointmentId: existing.appointmentId,
        reason: event.status,
      },
      'Payment failed/expired — appointment cancelled',
    )
  }
}

export async function refundPayment(
  tenantSlug: string,
  providerRef: string,
  amountCents: number,
  reason: string,
  refundedBy: string,
): Promise<{ status: 'refunded' | 'refund_pending' }> {
  const payment = await findPaymentByProviderRef(tenantSlug, providerRef)
  if (!payment) throw new Error('Payment not found')
  if (payment.status !== 'paid') throw new Error('Payment is not in a paid state')
  if (amountCents > payment.amountCents)
    throw new Error(`Refund amount ${amountCents} exceeds original payment ${payment.amountCents}`)

  const adapter = getPaymentProvider(payment.provider)
  if (!adapter) throw new Error(`Payment provider not registered: ${payment.provider}`)

  const req: RefundRequest = { providerRef, amountCents, reason }

  try {
    const result = await adapter.refund(req)
    await updatePaymentStatus(tenantSlug, providerRef, 'refunded', {
      refundedAmountCents: amountCents,
      refundReason: reason,
      refundedBy,
      refundedAt: new Date(),
      providerRefundRef: result.providerRefundRef,
    })
    logger.info(
      { event: 'payment.refunded', tenantSlug, providerRef, refundedBy },
      'Payment refunded',
    )
    return { status: 'refunded' }
  } catch (err) {
    if (err instanceof RefundNotSupportedError) {
      await updatePaymentStatus(tenantSlug, providerRef, 'refund_pending', {
        refundedAmountCents: amountCents,
        refundReason: reason,
        refundedBy,
        refundedAt: new Date(),
      })
      logger.info(
        { event: 'payment.refund_pending', tenantSlug, providerRef },
        'Refund queued for manual processing',
      )
      return { status: 'refund_pending' }
    }
    throw err
  }
}

/** Called when a patient cancels a pending_payment appointment before paying. */
export async function cancelPaymentForAppointment(
  tenantSlug: string,
  appointmentId: string,
): Promise<void> {
  const payment = await findPaymentByAppointment(tenantSlug, appointmentId)
  if (payment?.status !== 'pending') return
  await updatePaymentStatus(tenantSlug, payment.providerRef, 'cancelled')
  logger.info(
    { event: 'payment.cancelled_by_patient', tenantSlug, appointmentId },
    'Payment cancelled — patient cancelled before paying',
  )
}

/**
 * Called when the patient returns from Stripe's cancel_url — cancels both payment and appointment
 * immediately instead of waiting for the expiry cron (up to 5 min).
 * Idempotent: safe to call multiple times.
 */
export async function cancelPendingPaymentBooking(
  tenantSlug: string,
  appointmentId: string,
): Promise<void> {
  const payment = await findPaymentByAppointment(tenantSlug, appointmentId)
  if (!payment || payment.status !== 'pending') return
  await Promise.all([
    updatePaymentStatus(tenantSlug, payment.providerRef, 'cancelled'),
    updateAppointmentStatus(appointmentId, tenantSlug, 'cancelled'),
  ])
  logger.info(
    { event: 'payment.cancelled_by_patient', tenantSlug, appointmentId },
    'Payment and appointment cancelled via cancel URL — slot freed immediately',
  )
}

/** Called by expiry cron — cancels appointments whose payment window has elapsed. */
export async function expireStalePayments(): Promise<void> {
  const stale = await findExpiredPendingPayments(new Date())
  for (const payment of stale) {
    await updatePaymentStatus(payment.tenantSlug, payment.providerRef, 'expired')
    await updateAppointmentStatus(payment.appointmentId, payment.tenantSlug, 'cancelled')
    logger.info(
      {
        event: 'payment.expired',
        tenantSlug: payment.tenantSlug,
        appointmentId: payment.appointmentId,
      },
      'Payment expired — appointment cancelled',
    )
    // GAP-09: notify the next patient in waitlist after the slot is freed
    try {
      const appt = await getAppointmentById(payment.appointmentId, payment.tenantSlug)
      if (appt) {
        const next = await selectWaitlistReplacement(payment.tenantSlug, { date: appt.date })
        if (next) {
          sendWaitlistNotification({
            paciente: next.paciente,
            telefone: next.telefone,
            date: appt.date,
            time: appt.time,
            tenantSlug: payment.tenantSlug,
          }).catch((err: unknown) =>
            logger.error(
              { err, event: 'payment.expired.waitlist_notify_failed' },
              'Waitlist notification failed after payment expiry',
            ),
          )
        }
      }
    } catch (err) {
      logger.error(
        { err, event: 'payment.expired.waitlist_error', tenantSlug: payment.tenantSlug },
        'Waitlist replacement failed after payment expiry',
      )
    }
  }
}

export type SettleResult = 'ok' | 'already_settled' | 'not_a_deposit' | 'not_found'

/** T07-001: business logic for settle-balance — validates isDeposit, guards idempotency atomically. */
export async function settlePaymentBalance(
  tenantSlug: string,
  id: string,
  actor: string,
): Promise<SettleResult> {
  const payment = await findPaymentById(tenantSlug, id)
  if (!payment) return 'not_found'
  // T07-003: only deposits have a balance to settle
  if (!payment.isDeposit) return 'not_a_deposit'
  // T07-002: atomic update — filter includes balancePaidAt:$exists:false; null means already settled
  const updated = await settleBalanceInDb(tenantSlug, id, actor)
  if (!updated) return 'already_settled'
  logger.info(
    { event: 'payment.balance_settled', tenantSlug, paymentId: id, actor },
    'Balance settled',
  )
  // T07-006: audit log in try/catch — failure here must not revert the settlement
  try {
    await AuditLogModel.create({
      tenant: tenantSlug,
      action: 'payment_balance_settled',
      source: `payment:${id}`,
      actor,
      details: { paymentId: id },
    })
  } catch (err) {
    logger.error(
      { event: 'payment.balance_settled.audit_failed', tenantSlug, paymentId: id, err },
      'Audit log failed after balance settlement',
    )
  }
  return 'ok'
}
