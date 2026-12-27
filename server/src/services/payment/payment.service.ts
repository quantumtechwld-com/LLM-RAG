import { logger } from '../../logger'
import { env } from '../../env'
import jwt from 'jsonwebtoken'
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
  transitionPaymentWithEvent,
  recordPaymentWebhookEvent,
  transitionLatePaymentToRefund,
  transitionPendingPayment,
  claimPaymentRefund,
} from '@repositories/payment.repository'
import {
  activatePendingPaymentAppointment,
  cancelAppointment,
  getAppointmentById,
} from '@repositories/appointment.repository'
import type { CalendarSyncJob } from '@repositories/professional-calendar.repository'
import {
  promoteWaitlistAfterCancellation,
  rotateExpiredWaitlistOffers,
} from '@services/waitlist-automatic.service'
import { sendManualAppointmentConfirmation } from '@services/notification.service'
import { sendTenantWhatsAppMessage } from '@services/whatsapp-outbound.service'
import { appendPaymentConfirmationIfAbsent } from '@repositories/session.repository'
import { AuditLogModel } from '@models/audit-log.model'
import { PaymentModel, type IPayment } from '@models/payment.model'
import type { Document } from 'mongoose'
import type { PaymentWebhookEvent, RefundRequest, RefundResult } from './provider.interface'
import { RefundNotSupportedError } from './provider.interface'
import { resolveStripeCredentials } from './stripe-credentials'
import { getTenant } from '@services/tenant.service'
import { getOperationalCatalog } from '@repositories/operational-catalog.repository'
import {
  assertCalendarSlotAvailable,
  CalendarAvailabilityError,
  invalidateCalendarAvailabilityCache,
} from '@services/google-calendar-availability.service'
import { finalizeCalendarHoldAfterPayment } from '@services/google-calendar-sync.service'
import {
  PaymentWebhookConfigurationError,
  PaymentWebhookMetadataError,
  PaymentWebhookPaymentNotFoundError,
} from './payment.errors'
export {
  PaymentWebhookConfigurationError,
  PaymentWebhookMetadataError,
  PaymentWebhookPaymentNotFoundError,
} from './payment.errors'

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

export function verifyPaymentCancelToken(
  token: string,
  tenantSlug: string,
  appointmentId: string,
): boolean {
  try {
    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      audience: 'payment-cancel',
    })
    if (!payload || typeof payload === 'string') return false
    return payload['tenantSlug'] === tenantSlug && payload['appointmentId'] === appointmentId
  } catch {
    return false
  }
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
      const error = new Error('Existing appointment payment is no longer pending') as Error & {
        code: string
      }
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
  if (
    paymentConfig.provider === 'stripe' &&
    (!Number.isInteger(expiryMinutes) || expiryMinutes < 30 || expiryMinutes > 1440)
  ) {
    throw new Error('Payment expiry must be between 30 and 1440 minutes')
  }
  const methods = paymentConfig.methods?.length ? paymentConfig.methods : ['card']
  const includesPix = methods.includes('pix')
  if (includesPix && paymentConfig.currency.toUpperCase() !== 'BRL') {
    throw new Error('PIX payments require BRL currency')
  }
  const stripeCredentials =
    paymentConfig.provider === 'stripe'
      ? resolveStripeCredentials(tenantSlug, paymentConfig)
      : undefined

  const returnBase = (paymentConfig.returnUrl ?? `${BASE_URL}/${tenantSlug}`).replace(/\/$/, '')
  const cancelParams = new URLSearchParams({
    payment: 'cancelled',
    appointmentId,
  })
  if (paymentConfig.provider === 'stripe' && !includesPix) {
    const cancelToken = jwt.sign({ tenantSlug, appointmentId }, env.JWT_ACCESS_SECRET, {
      algorithm: 'HS256',
      expiresIn: expiryMinutes * 60,
      audience: 'payment-cancel',
    })
    cancelParams.set('cancelToken', cancelToken)
  }
  const querySeparator = returnBase.includes('?') ? '&' : '?'
  const result = await adapter.createCheckout({
    tenantSlug,
    appointmentId,
    idempotencyKey: proposalId
      ? `appointment-proposal:${tenantSlug}:${proposalId}`
      : `appointment-payment:${tenantSlug}:${appointmentId}`,
    expiryMinutes,
    amountCents,
    currency: paymentConfig.currency,
    preferredMethods: methods,
    ...(paymentConfig.provider === 'stripe' && paymentConfig.stripe?.amountIncludesIof
      ? { stripeAmountIncludesIof: paymentConfig.stripe.amountIncludesIof }
      : {}),
    ...(stripeCredentials ? { stripeSecretKey: stripeCredentials.secretKey } : {}),
    ...(customerPhone ? { customerPhone } : {}),
    successUrl: `${returnBase}${querySeparator}payment=success&appointmentId=${encodeURIComponent(appointmentId)}`,
    cancelUrl: `${returnBase}${querySeparator}${cancelParams.toString()}`,
    metadata: { appointmentId },
  })

  let payment: IPayment
  try {
    payment = await createPayment({
      tenantSlug,
      appointmentId,
      ...(proposalId ? { proposalId } : {}),
      provider: paymentConfig.provider,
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
  paymentConfig: TenantPaymentConfig | undefined,
  rawBody: Buffer,
  headers: Record<string, string>,
): Promise<void> {
  if (!paymentConfig?.enabled || paymentConfig.provider !== 'stripe') {
    throw new PaymentWebhookConfigurationError()
  }
  const credentials = resolveStripeCredentials(tenantSlug, paymentConfig)
  const adapter = getPaymentProvider('stripe')
  if (!adapter) throw new PaymentWebhookConfigurationError()
  const event = await adapter.parseWebhookEvent(
    rawBody,
    headers,
    credentials.webhookSecret,
    credentials.secretKey,
  )

  if (event.status === 'ignored') {
    await recordWebhookAudit(tenantSlug, event, 'ignored')
    return
  }
  if (
    event.tenantSlug !== tenantSlug ||
    !event.appointmentId ||
    event.amountCents === undefined ||
    event.currency === undefined
  ) {
    throw new PaymentWebhookMetadataError()
  }
  let payment = await findPaymentByProviderRef(tenantSlug, event.providerRef)
  if (!payment && event.eventType === 'payment_intent.payment_failed') {
    payment = await findPaymentByAppointment(tenantSlug, event.appointmentId)
  }
  if (!payment) {
    logger.warn(
      { event: 'payment.webhook.payment_not_found', tenantSlug, eventId: event.eventId },
      'No tenant payment matched the Stripe event',
    )
    await recordWebhookAudit(tenantSlug, event, 'payment_not_found_retryable')
    throw new PaymentWebhookPaymentNotFoundError()
  }
  if (
    payment.appointmentId !== event.appointmentId ||
    (event.amountCents !== undefined && event.amountCents !== payment.amountCents) ||
    (event.currency !== undefined &&
      event.currency.toUpperCase() !== payment.currency.toUpperCase())
  ) {
    throw new PaymentWebhookMetadataError()
  }
  if (event.status === 'pending') {
    await recordPaymentWebhookEvent(tenantSlug, payment.providerRef, event.eventId)
    await recordWebhookAudit(tenantSlug, event, 'pending')
    return
  }
  if (event.status === 'expired') {
    const transitioned = await transitionPaymentWithEvent(
      tenantSlug,
      payment.providerRef,
      'expired',
      event.eventId,
    )
    if (transitioned) {
      const cancelled = await cancelAppointment(payment.appointmentId, tenantSlug)
      if (cancelled) await promoteWaitlistAfterCancellation(tenantSlug, cancelled)
      await recordWebhookAudit(tenantSlug, event, 'expired')
    } else {
      await recordPaymentWebhookEvent(tenantSlug, payment.providerRef, event.eventId)
      await recordWebhookAudit(tenantSlug, event, 'no_transition')
    }
    return
  }

  if (event.status !== 'paid') return
  const paid = await transitionPaymentWithEvent(
    tenantSlug,
    payment.providerRef,
    'paid',
    event.eventId,
    { paidAt: new Date() },
  )
  if (!paid) {
    payment = await findPaymentByProviderRef(tenantSlug, payment.providerRef)
    if (payment && (payment.status === 'expired' || payment.status === 'cancelled')) {
      await reconcileLatePayment(tenantSlug, payment, event, paymentConfig)
    } else {
      await recordPaymentWebhookEvent(tenantSlug, event.providerRef, event.eventId)
      await recordWebhookAudit(tenantSlug, event, 'no_transition')
    }
    return
  }
  if (event.paymentMethodType) {
    await PaymentModel.updateOne(
      { tenantSlug, providerRef: paid.providerRef, status: 'paid' },
      { $set: { method: event.paymentMethodType } },
    ).exec()
  }
  const pendingAppointment = await getAppointmentById(paid.appointmentId, tenantSlug)
  if (!pendingAppointment) {
    await reconcilePaidWithoutActiveAppointment(
      tenantSlug,
      paid,
      event,
      paymentConfig,
      credentials.secretKey,
    )
    return
  }

  // A paid hold must still pass the external availability gate before it becomes
  // active. This also covers legacy pending_payment records created before the
  // payment snapshot existed. A Google failure is deliberately fail-closed: the
  // payment remains paid/pending for manual reconciliation and is never silently
  // activated against a possibly occupied calendar slot.
  const hasPersistedCalendarHold = Boolean(pendingAppointment.calendarSync?.eventId)
  if (
    pendingAppointment.calendarSync &&
    pendingAppointment.professionalId &&
    !hasPersistedCalendarHold
  ) {
    const tenantResult = await getTenant(tenantSlug)
    const tenantTimezone = tenantResult.ok ? tenantResult.value.timezone : undefined
    const catalog = await getOperationalCatalog(tenantSlug)
    const durationMinutes =
      catalog?.services.find((service) => service.id === pendingAppointment.serviceId)
        ?.durationMinutes ?? 30
    try {
      await assertCalendarSlotAvailable({
        tenantSlug,
        professionalId: pendingAppointment.professionalId,
        date: pendingAppointment.date,
        time: pendingAppointment.time,
        durationMinutes,
        timezone: tenantTimezone ?? '',
      })
    } catch (error) {
      invalidateCalendarAvailabilityCache({
        tenantSlug,
        professionalId: pendingAppointment.professionalId,
        date: pendingAppointment.date,
      })
      logger.error(
        {
          event: 'payment.paid_calendar_revalidation_failed',
          tenantSlug,
          appointmentId: paid.appointmentId,
          errorCode: error instanceof CalendarAvailabilityError ? error.code : 'UNKNOWN',
        },
        'Payment received but appointment remains pending until Calendar reconciliation',
      )
      await recordWebhookAudit(tenantSlug, event, 'paid_calendar_revalidation_failed')
      return
    }
  }

  const activated = await activatePendingPaymentAppointment(paid.appointmentId, tenantSlug)
  if (!activated) {
    await reconcilePaidWithoutActiveAppointment(
      tenantSlug,
      paid,
      event,
      paymentConfig,
      credentials.secretKey,
    )
    return
  }

  if (
    hasPersistedCalendarHold &&
    pendingAppointment.professionalId &&
    pendingAppointment.calendarSync?.eventId
  ) {
    try {
      const tenantResult = await getTenant(tenantSlug)
      const tenantTimezone = tenantResult.ok ? tenantResult.value.timezone : undefined
      const catalog = await getOperationalCatalog(tenantSlug)
      const durationMinutes =
        catalog?.services.find((service) => service.id === pendingAppointment.serviceId)
          ?.durationMinutes ?? 30
      await finalizeCalendarHoldAfterPayment({
        tenantSlug,
        professionalId: pendingAppointment.professionalId,
        eventId: pendingAppointment.calendarSync.eventId,
        appointment: {
          ...(pendingAppointment as unknown as CalendarSyncJob),
          status: 'active',
          calendarEventKind: 'appointment',
        },
        timezone: tenantTimezone ?? '',
        durationMinutes,
        includePatientDetailsInDescription:
          tenantResult.ok &&
          tenantResult.value.googleCalendar?.includePatientDetailsInDescription === true,
        includeClinicNameInTitle:
          tenantResult.ok && tenantResult.value.googleCalendar?.includeClinicNameInTitle === true,
        includeSpecialtyInTitle:
          tenantResult.ok && tenantResult.value.googleCalendar?.includeSpecialtyInTitle === true,
        includePatientNameInTitle:
          tenantResult.ok && tenantResult.value.googleCalendar?.includePatientNameInTitle === true,
      })
    } catch (error) {
      logger.error(
        {
          event: 'payment.paid_calendar_finalize_failed',
          tenantSlug,
          appointmentId: paid.appointmentId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'Payment received; active appointment needs Calendar reconciliation',
      )
      await recordWebhookAudit(tenantSlug, event, 'paid_calendar_finalize_failed')
    }
  }
  await recordWebhookAudit(tenantSlug, event, 'paid')
  logger.info(
    { event: 'payment.confirmed', tenantSlug, appointmentId: paid.appointmentId },
    'Payment confirmed — appointment activated',
  )
  await notifyPaidAppointment(tenantSlug, paid, pendingAppointment)
  getAppointmentById(paid.appointmentId, tenantSlug)
    .then((appt) => {
      if (!appt?.telefone) return
      return sendManualAppointmentConfirmation({
        consultaId: appt.shortCode ?? paid.appointmentId,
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
          appointmentId: paid.appointmentId,
        },
        'SMS de confirmacao falhou apos pagamento',
      ),
    )
}

async function recordWebhookAudit(
  tenantSlug: string,
  event: PaymentWebhookEvent,
  outcome: string,
  additionalDetails: Record<string, string | number> = {},
): Promise<void> {
  await AuditLogModel.updateOne(
    { tenant: tenantSlug, action: 'payment_webhook_processed', source: event.eventId },
    {
      $setOnInsert: {
        tenant: tenantSlug,
        action: 'payment_webhook_processed',
        source: event.eventId,
      },
      $set: {
        actor: 'stripe_webhook',
        details: {
          eventType: event.eventType,
          outcome,
          providerRef: event.providerRef,
          ...(event.appointmentId ? { appointmentId: event.appointmentId } : {}),
          ...(event.amountCents !== undefined ? { amountCents: event.amountCents } : {}),
          ...(event.currency ? { currency: event.currency } : {}),
          ...additionalDetails,
        },
      },
    },
    { upsert: true },
  ).exec()
}

function paymentConfirmationMessage(
  appointment: Awaited<ReturnType<typeof getAppointmentById>>,
): string {
  const professional = appointment?.offerSnapshot?.professionalName
  const service = appointment?.offerSnapshot?.serviceName
  const unit = appointment?.offerSnapshot?.unitName
  return [
    `Pagamento confirmado! A sua consulta está agendada para ${appointment?.date} às ${appointment?.time}.`,
    professional ? `Profissional: ${professional}.` : '',
    service ? `Serviço: ${service}.` : '',
    unit ? `Unidade: ${unit}.` : '',
  ]
    .filter(Boolean)
    .join(' ')
}

async function notifyPaidAppointment(
  tenantSlug: string,
  payment: IPayment,
  appointment: NonNullable<Awaited<ReturnType<typeof getAppointmentById>>>,
): Promise<void> {
  const channel = appointment.proposalChannel
  const sessionId = appointment.proposalSessionId
  const actorKey = appointment.proposalActorKey
  if (!sessionId || !actorKey || !channel) return
  const key = `payment-confirmed:${payment.providerRef}`
  const content = paymentConfirmationMessage(appointment)

  if (channel === 'whatsapp') {
    if (!env.WHATSAPP_ENABLED) return
    const claimed = await PaymentModel.updateOne(
      {
        tenantSlug,
        providerRef: payment.providerRef,
        status: 'paid',
        $or: [
          { confirmationNotificationStatus: { $exists: false } },
          { confirmationNotificationStatus: 'failed' },
        ],
      },
      { $set: { confirmationNotificationStatus: 'sending' } },
    ).exec()
    if (claimed.modifiedCount === 0) return
    try {
      await sendTenantWhatsAppMessage(
        tenantSlug,
        appointment.telefone ?? actorKey.replace(/^whatsapp:/i, ''),
        content,
      )
      await appendPaymentConfirmationIfAbsent({ sessionId, tenantSlug, actorKey, key, content })
      await PaymentModel.updateOne(
        { tenantSlug, providerRef: payment.providerRef },
        { $set: { confirmationNotificationStatus: 'sent' } },
      ).exec()
    } catch (error) {
      await PaymentModel.updateOne(
        { tenantSlug, providerRef: payment.providerRef },
        { $set: { confirmationNotificationStatus: 'failed' } },
      ).exec()
      logger.warn(
        {
          event: 'payment.confirmation.whatsapp_failed',
          tenantSlug,
          appointmentId: payment.appointmentId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'WhatsApp payment confirmation failed; appointment remains active',
      )
    }
    return
  }

  if (channel === 'web') {
    await appendPaymentConfirmationIfAbsent({ sessionId, tenantSlug, actorKey, key, content })
  }
}

async function reconcilePaidWithoutActiveAppointment(
  tenantSlug: string,
  payment: IPayment,
  event: PaymentWebhookEvent,
  paymentConfig: TenantPaymentConfig,
  stripeSecretKey: string,
): Promise<void> {
  const reason =
    'Pagamento confirmado mas a consulta já não está pendente; requer reconciliação humana'
  if (paymentConfig.refund?.autoSupported === true) {
    const claimed = await claimPaymentRefund(
      tenantSlug,
      payment.providerRef,
      payment.amountCents,
      reason,
      'stripe_reconciliation',
    )
    if (!claimed) return
    let result: RefundResult | undefined
    try {
      result = await getPaymentProvider('stripe')?.refund({
        providerRef: payment.providerRef,
        amountCents: payment.amountCents,
        reason,
        stripeSecretKey,
      })
    } catch (error) {
      await updatePaymentStatus(tenantSlug, payment.providerRef, 'refund_pending', {
        humanFollowUpRequired: true,
        humanFollowUpReason: 'O pedido de reembolso falhou sem confirmação; reconciliar com Stripe',
      })
      await recordWebhookAudit(tenantSlug, event, 'refund_error_human_follow_up')
      throw error
    }
    if (result?.status === 'refunded') {
      await updatePaymentStatus(tenantSlug, payment.providerRef, 'refunded', {
        refundedAmountCents: payment.amountCents,
        refundReason: reason,
        refundedAt: new Date(),
        providerRefundRef: result.providerRefundRef,
        humanFollowUpRequired: false,
      })
      await recordWebhookAudit(tenantSlug, event, 'refunded_after_booking_cancelled', {
        providerRefundRef: result.providerRefundRef,
      })
      return
    }
    const pending = result?.status === 'pending'
    await updatePaymentStatus(
      tenantSlug,
      payment.providerRef,
      pending ? 'refund_pending' : 'refund_failed',
      {
        refundedAmountCents: payment.amountCents,
        refundReason: reason,
        ...(result?.providerRefundRef ? { providerRefundRef: result.providerRefundRef } : {}),
        humanFollowUpRequired: true,
        humanFollowUpReason: pending
          ? 'O reembolso Stripe está pendente; confirmar manualmente o resultado'
          : 'O reembolso automático falhou; contactar o paciente e reconciliar manualmente',
      },
    )
    await recordWebhookAudit(tenantSlug, event, pending ? 'refund_pending' : 'refund_failed')
    return
  }
  await updatePaymentStatus(tenantSlug, payment.providerRef, 'refund_pending', {
    humanFollowUpRequired: true,
    humanFollowUpReason: reason,
  })
  await recordWebhookAudit(tenantSlug, event, 'human_reconciliation_required')
}

async function reconcileLatePayment(
  tenantSlug: string,
  payment: IPayment,
  event: PaymentWebhookEvent,
  paymentConfig: TenantPaymentConfig,
): Promise<void> {
  const reason = 'Pagamento recebido após expiração/cancelamento da reserva'
  if (paymentConfig.refund?.autoSupported !== true) {
    const updated = await transitionLatePaymentToRefund(
      tenantSlug,
      payment.providerRef,
      event.eventId,
      'refund_pending',
      { humanFollowUpRequired: true, humanFollowUpReason: reason },
    )
    if (updated) await recordWebhookAudit(tenantSlug, event, 'human_reconciliation_required')
    return
  }
  const credentials = resolveStripeCredentials(tenantSlug, paymentConfig)
  let result: RefundResult | undefined
  try {
    result = await getPaymentProvider('stripe')?.refund({
      providerRef: payment.providerRef,
      amountCents: payment.amountCents,
      reason,
      stripeSecretKey: credentials.secretKey,
    })
  } catch (error) {
    const marked = await transitionLatePaymentToRefund(
      tenantSlug,
      payment.providerRef,
      event.eventId,
      'refund_pending',
      {
        refundedAmountCents: payment.amountCents,
        humanFollowUpRequired: true,
        humanFollowUpReason: 'O pedido de reembolso falhou sem confirmação; reconciliar com Stripe',
      },
    )
    if (marked) await recordWebhookAudit(tenantSlug, event, 'refund_error_human_follow_up')
    throw error
  }
  const nextStatus: 'refund_pending' | 'refund_failed' =
    result?.status === 'pending' ? 'refund_pending' : 'refund_failed'
  const updated = await transitionLatePaymentToRefund(
    tenantSlug,
    payment.providerRef,
    event.eventId,
    result?.status === 'refunded' ? 'refund_pending' : nextStatus,
    {
      ...(result?.status === 'refunded'
        ? {
            // Set the terminal status after the CAS below; the appointment remains cancelled.
            refundedAmountCents: payment.amountCents,
            refundedAt: new Date(),
            providerRefundRef: result.providerRefundRef,
            refundReason: reason,
            humanFollowUpRequired: false,
          }
        : {
            refundedAmountCents: payment.amountCents,
            ...(result?.providerRefundRef ? { providerRefundRef: result.providerRefundRef } : {}),
            humanFollowUpRequired: true,
            humanFollowUpReason:
              result?.status === 'pending'
                ? 'O reembolso Stripe está pendente; confirmar manualmente o resultado'
                : 'O reembolso automático falhou; reconciliar manualmente',
          }),
    },
  )
  if (!updated) return
  if (result?.status === 'refunded') {
    await updatePaymentStatus(tenantSlug, payment.providerRef, 'refunded', {
      refundedAmountCents: payment.amountCents,
      refundedAt: new Date(),
      providerRefundRef: result.providerRefundRef,
      refundReason: reason,
      humanFollowUpRequired: false,
    })
  }
  await recordWebhookAudit(
    tenantSlug,
    event,
    result?.status === 'refunded' ? 'late_payment_refunded' : nextStatus,
    result?.providerRefundRef ? { providerRefundRef: result.providerRefundRef } : {},
  )
}

export async function refundPayment(
  tenantSlug: string,
  providerRef: string,
  amountCents: number,
  reason: string,
  refundedBy: string,
  paymentConfig?: TenantPaymentConfig,
): Promise<{ status: 'refunded' | 'refund_pending' | 'refund_failed' }> {
  const payment = await findPaymentByProviderRef(tenantSlug, providerRef)
  if (!payment) throw new Error('Payment not found')
  if (payment.status !== 'paid') throw new Error('Payment is not in a paid state')
  if (amountCents > payment.amountCents)
    throw new Error(`Refund amount ${amountCents} exceeds original payment ${payment.amountCents}`)

  const adapter = getPaymentProvider(payment.provider)
  if (!adapter) throw new Error(`Payment provider not registered: ${payment.provider}`)

  if (payment.provider === 'stripe' && paymentConfig?.refund?.autoSupported !== true) {
    const claimed = await claimPaymentRefund(
      tenantSlug,
      providerRef,
      amountCents,
      reason,
      refundedBy,
    )
    if (!claimed) {
      throw new Error('Payment refund is already being processed or is no longer refundable')
    }
    await updatePaymentStatus(tenantSlug, providerRef, 'refund_pending', {
      refundedAmountCents: amountCents,
      refundReason: reason,
      refundedBy,
      refundedAt: new Date(),
      humanFollowUpRequired: true,
      humanFollowUpReason: 'Reembolso automático desativado; processar e confirmar manualmente',
    })
    await recordAdminRefundAudit(tenantSlug, providerRef, refundedBy, 'refund_pending')
    return { status: 'refund_pending' }
  }
  const stripeSecretKey =
    payment.provider === 'stripe'
      ? resolveStripeCredentials(tenantSlug, paymentConfig).secretKey
      : undefined
  const claimed = await claimPaymentRefund(tenantSlug, providerRef, amountCents, reason, refundedBy)
  if (!claimed) {
    throw new Error('Payment refund is already being processed or is no longer refundable')
  }
  const req: RefundRequest = {
    providerRef,
    amountCents,
    reason,
    ...(stripeSecretKey ? { stripeSecretKey } : {}),
  }

  let refundResultReceived = false
  try {
    const result = await adapter.refund(req)
    refundResultReceived = true
    const status =
      result.status === 'refunded'
        ? 'refunded'
        : result.status === 'pending'
          ? 'refund_pending'
          : 'refund_failed'
    await updatePaymentStatus(tenantSlug, providerRef, status, {
      refundedAmountCents: amountCents,
      refundReason: reason,
      refundedBy,
      refundedAt: new Date(),
      providerRefundRef: result.providerRefundRef,
      humanFollowUpRequired: result.status !== 'refunded',
      ...(result.status === 'pending'
        ? { humanFollowUpReason: 'O reembolso está pendente; confirmar manualmente o resultado' }
        : result.status === 'failed'
          ? {
              humanFollowUpReason:
                'O reembolso falhou; contactar o paciente e reconciliar manualmente',
            }
          : {}),
    })
    await recordAdminRefundAudit(tenantSlug, providerRef, refundedBy, status)
    if (status !== 'refunded') return { status }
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
        humanFollowUpRequired: true,
        humanFollowUpReason: 'Reembolso não suportado automaticamente; processar manualmente',
      })
      await recordAdminRefundAudit(tenantSlug, providerRef, refundedBy, 'refund_pending')
      logger.info(
        { event: 'payment.refund_pending', tenantSlug, providerRef },
        'Refund queued for manual processing',
      )
      return { status: 'refund_pending' }
    }
    if (!refundResultReceived) {
      await updatePaymentStatus(tenantSlug, providerRef, 'refund_pending', {
        refundedAmountCents: amountCents,
        refundReason: reason,
        refundedBy,
        refundedAt: new Date(),
        humanFollowUpRequired: true,
        humanFollowUpReason:
          'O resultado do reembolso não foi confirmado; reconciliar com o processador',
      })
      await recordAdminRefundAudit(tenantSlug, providerRef, refundedBy, 'refund_pending')
    }
    throw err
  }
}

async function recordAdminRefundAudit(
  tenantSlug: string,
  providerRef: string,
  actor: string,
  status: string,
): Promise<void> {
  await AuditLogModel.updateOne(
    {
      tenant: tenantSlug,
      action: status === 'refunded' ? 'payment_refunded' : 'payment_reconciliation_required',
      source: `payment:${providerRef}`,
    },
    {
      $setOnInsert: {
        tenant: tenantSlug,
        action: status === 'refunded' ? 'payment_refunded' : 'payment_reconciliation_required',
        source: `payment:${providerRef}`,
        actor,
        details: { providerRef, status },
      },
    },
    { upsert: true },
  ).exec()
}

/** Called when a patient cancels a pending_payment appointment before paying. */
export async function cancelPaymentForAppointment(
  tenantSlug: string,
  appointmentId: string,
): Promise<void> {
  const payment = await findPaymentByAppointment(tenantSlug, appointmentId)
  if (payment?.status !== 'pending') return
  const cancelled = await transitionPendingPayment(tenantSlug, payment.providerRef, 'cancelled')
  if (!cancelled) return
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
  paymentConfigOverride?: TenantPaymentConfig,
): Promise<void> {
  const payment = await findPaymentByAppointment(tenantSlug, appointmentId)
  if (!payment || payment.status !== 'pending') return

  // Never cancel the local hold while the provider checkout is still usable.
  // A completed checkout is handled by the webhook/reconciliation path instead.
  const provider = getPaymentProvider(payment.provider)
  if (!provider?.expireCheckout) {
    throw new Error(`Payment provider cannot expire checkout: ${payment.provider}`)
  }
  let paymentConfig = paymentConfigOverride
  if (!paymentConfig) {
    const tenantResult = await getTenant(tenantSlug)
    if (!tenantResult.ok) throw new Error(`Tenant payment configuration unavailable: ${tenantSlug}`)
    paymentConfig = tenantResult.value.payment
  }
  const credentials =
    payment.provider === 'stripe' ? resolveStripeCredentials(tenantSlug, paymentConfig) : undefined
  const providerState = await provider.expireCheckout({
    providerRef: payment.providerRef,
    ...(credentials?.secretKey ? { stripeSecretKey: credentials.secretKey } : {}),
  })
  if (providerState === 'paid') {
    logger.warn(
      { event: 'payment.cancel_blocked_paid_checkout', tenantSlug, appointmentId },
      'Checkout was already paid; local appointment was not cancelled',
    )
    return
  }
  if (providerState !== 'expired') {
    throw new Error('Checkout could not be expired safely')
  }
  const cancelledPayment = await transitionPendingPayment(
    tenantSlug,
    payment.providerRef,
    'cancelled',
  )
  if (!cancelledPayment) return
  const cancelled = await cancelAppointment(appointmentId, tenantSlug)
  if (cancelled) await promoteWaitlistAfterCancellation(tenantSlug, cancelled)
  logger.info(
    { event: 'payment.cancelled_by_patient', tenantSlug, appointmentId },
    'Payment and appointment cancelled via cancel URL — slot freed immediately',
  )
}

/** Called by expiry cron — cancels appointments whose payment window has elapsed. */
export async function expireStalePayments(): Promise<void> {
  const stale = await findExpiredPendingPayments(new Date())
  for (const payment of stale) {
    const expired = await transitionPendingPayment(
      payment.tenantSlug,
      payment.providerRef,
      'expired',
    )
    if (!expired) continue
    const cancelled = await cancelAppointment(payment.appointmentId, payment.tenantSlug)
    logger.info(
      {
        event: 'payment.expired',
        tenantSlug: payment.tenantSlug,
        appointmentId: payment.appointmentId,
      },
      'Payment expired — appointment cancelled',
    )
    if (cancelled) await promoteWaitlistAfterCancellation(payment.tenantSlug, cancelled)
  }
  await rotateExpiredWaitlistOffers()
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
