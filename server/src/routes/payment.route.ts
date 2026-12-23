import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { asyncRoute } from '@core/async-route'
import { requireRole } from '@middleware/require-role'
import { logger } from '../logger'
import { getTenant } from '@services/tenant.service'
import {
  handleWebhook,
  refundPayment,
  cancelPendingPaymentBooking,
  verifyPaymentCancelToken,
} from '@services/payment/payment.service'
import {
  PaymentWebhookConfigurationError,
  PaymentWebhookMetadataError,
} from '@services/payment/payment.errors'
import { StripeConfigurationError } from '@services/payment/stripe-credentials'
import { StripeSignatureError } from '@services/payment/stripe.adapter'
import { findPaymentByAppointment } from '@repositories/payment.repository'
import {
  findAppointmentByShortCode,
  getAppointmentById,
} from '@repositories/appointment.repository'
import { resolveActor } from '@core/audit-actor'
import { env } from '../env'
import { getSessionActorBinding } from '@repositories/session.repository'

// Separate routers for webhook ingress, public checkout and authenticated administration.
export const paymentWebhookRouter = Router({ mergeParams: true })
export const stripeWebhookRouter = Router({ mergeParams: true })
export const paymentPublicRouter = Router({ mergeParams: true })
export const paymentAdminRouter = Router({ mergeParams: true })
export const paymentStatusRouter = Router({ mergeParams: true })

const RefundBodySchema = z.object({
  amountCents: z.number().int().positive(),
  reason: z.string().min(1).max(500).optional(),
})
const CancelBodySchema = z.object({ token: z.string().min(1).max(4096) })
const TenantAppointmentParamsSchema = z.object({
  tenant: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  appointmentId: z.string().min(1).max(100),
})
const CheckoutParamsSchema = z.object({
  tenant: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  shortCode: z.string().min(1).max(100),
})
const PaymentStatusQuerySchema = z.object({ sessionId: z.string().uuid() })

paymentStatusRouter.get(
  '/:appointmentId',
  asyncRoute(async (req: Request, res: Response) => {
    const tenant = req.params['tenant'] ?? ''
    const appointmentId = req.params['appointmentId'] ?? ''
    const parsed = PaymentStatusQuerySchema.safeParse(req.query)
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: { code: 'VALIDATION_ERROR', message: 'sessionId is required' } })
      return
    }
    const appointment = await getAppointmentById(appointmentId, tenant)
    const binding = await getSessionActorBinding(parsed.data.sessionId, tenant)
    if (
      !appointment ||
      !binding ||
      appointment.proposalSessionId !== parsed.data.sessionId ||
      appointment.proposalActorKey !== binding.actorKey
    ) {
      res
        .status(404)
        .json({ error: { code: 'PAYMENT_NOT_FOUND', message: 'Payment status unavailable' } })
      return
    }
    const payment = await findPaymentByAppointment(tenant, appointmentId)
    if (!payment) {
      res
        .status(404)
        .json({ error: { code: 'PAYMENT_NOT_FOUND', message: 'Payment status unavailable' } })
      return
    }
    let status: 'pending' | 'paid' | 'expired' | 'cancelled' | 'failed' | 'reconciliation_required'
    if (
      payment.status === 'paid' &&
      appointment.status === 'active' &&
      !payment.humanFollowUpRequired
    )
      status = 'paid'
    else if (payment.status === 'paid') status = 'reconciliation_required'
    else if (payment.status === 'expired') status = 'expired'
    else if (payment.status === 'cancelled') status = 'cancelled'
    else if (payment.status === 'failed' || payment.status === 'refund_failed') status = 'failed'
    else status = 'pending'
    res.setHeader('Cache-Control', 'no-store')
    res.removeHeader('ETag')
    res.json({
      status,
      ...(status === 'paid'
        ? {
            appointment: {
              date: appointment.date,
              time: appointment.time,
              professional: appointment.offerSnapshot?.professionalName,
              service: appointment.offerSnapshot?.serviceName,
              unit: appointment.offerSnapshot?.unitName,
            },
          }
        : {}),
    })
  }),
)

// ── GET /payments/:tenant/checkout/:shortCode — NO auth, redirect to Stripe ──
paymentPublicRouter.get(
  '/checkout/:shortCode',
  asyncRoute(async (req: Request, res: Response) => {
    const { tenant, shortCode } = req.params
    const params = CheckoutParamsSchema.safeParse({ tenant, shortCode })
    if (!params.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: params.error.message } })
      return
    }
    const appt = await findAppointmentByShortCode(params.data.tenant, params.data.shortCode)
    if (!appt) {
      res.status(410).send('Link de pagamento não encontrado ou expirado.')
      return
    }
    const payment = await findPaymentByAppointment(params.data.tenant, appt._id.toString())
    if (!payment?.checkoutUrl || payment.status !== 'pending') {
      const returnUrl = (env.APP_BASE_URL || '') + `/${params.data.tenant}?payment=cancelled`
      res.redirect(302, returnUrl)
      return
    }
    res.redirect(302, payment.checkoutUrl)
  }),
)

// ── POST /payments/:tenant/webhook/:appointmentId/cancel — NO auth (public, idempotent) ─────
// Called by ChatPage when the patient returns from Stripe's cancel_url — frees the slot
// immediately without waiting for the expiry cron.
paymentWebhookRouter.post(
  '/:appointmentId/cancel',
  asyncRoute(async (req: Request, res: Response) => {
    const { tenant, appointmentId } = req.params
    const params = TenantAppointmentParamsSchema.safeParse({ tenant, appointmentId })
    const body = CancelBodySchema.safeParse(req.body)
    if (!params.success || !body.success) {
      res
        .status(400)
        .json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid cancellation request' } })
      return
    }
    if (!verifyPaymentCancelToken(body.data.token, params.data.tenant, params.data.appointmentId)) {
      res
        .status(401)
        .json({ error: { code: 'INVALID_CANCEL_TOKEN', message: 'Invalid cancellation token' } })
      return
    }
    await cancelPendingPaymentBooking(params.data.tenant, params.data.appointmentId)
    res.sendStatus(200)
  }),
)

// Disable the former provider-selectable path: it is not a webhook ingress any more.
paymentWebhookRouter.post('/:provider', (_req: Request, res: Response) =>
  res.status(410).json({
    error: {
      code: 'WEBHOOK_ENDPOINT_RETIRED',
      message: 'Use the canonical Stripe webhook endpoint',
    },
  }),
)

stripeWebhookRouter.post(
  '/',
  asyncRoute(async (req: Request, res: Response) => {
    const tenant = req.params['tenant'] ?? ''
    const params = z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .safeParse(tenant)
    if (!params.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid tenant slug' } })
      return
    }
    const tenantResult = await getTenant(params.data)
    if (!tenantResult.ok) {
      res
        .status(503)
        .json({
          error: {
            code: 'TENANT_CONFIG_UNAVAILABLE',
            message: 'Webhook configuration unavailable',
          },
        })
      return
    }
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody
    if (!rawBody) {
      res
        .status(400)
        .json({ error: { code: 'INVALID_WEBHOOK_BODY', message: 'Raw webhook body required' } })
      return
    }
    try {
      await handleWebhook(
        params.data,
        tenantResult.value.payment,
        rawBody,
        req.headers as Record<string, string>,
      )
      res.sendStatus(200)
    } catch (error) {
      if (error instanceof StripeSignatureError) {
        res
          .status(400)
          .json({ error: { code: 'INVALID_SIGNATURE', message: 'Invalid webhook signature' } })
        return
      }
      if (error instanceof PaymentWebhookMetadataError) {
        res
          .status(400)
          .json({
            error: { code: 'INVALID_WEBHOOK_METADATA', message: 'Invalid webhook metadata' },
          })
        return
      }
      const configFailure =
        error instanceof StripeConfigurationError ||
        error instanceof PaymentWebhookConfigurationError
      logger.error(
        {
          event: 'payment.webhook.processing_failed',
          tenantSlug: params.data,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          configFailure,
        },
        'Stripe webhook processing failed',
      )
      res
        .status(503)
        .json({
          error: { code: 'WEBHOOK_PROCESSING_FAILED', message: 'Webhook processing unavailable' },
        })
    }
  }),
)

// ── GET /payments/:tenant/:appointmentId — requireRole ────────────────────────
paymentAdminRouter.get(
  '/:appointmentId',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response) => {
    const { tenant, appointmentId } = req.params
    const params = TenantAppointmentParamsSchema.safeParse({ tenant, appointmentId })
    if (!params.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: params.error.message } })
      return
    }
    const payment = await findPaymentByAppointment(params.data.tenant, params.data.appointmentId)
    if (!payment) {
      res.status(404).json({
        error: { code: 'PAYMENT_NOT_FOUND', message: 'No payment found for this appointment' },
      })
      return
    }
    res.json({ data: payment })
  }),
)

// ── POST /payments/:tenant/:appointmentId/refund — requireRole ────────────────
paymentAdminRouter.post(
  '/:appointmentId/refund',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response) => {
    const { tenant, appointmentId } = req.params
    const params = TenantAppointmentParamsSchema.safeParse({ tenant, appointmentId })
    if (!params.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: params.error.message } })
      return
    }
    const parsed = RefundBodySchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: parsed.error.message } })
      return
    }

    const payment = await findPaymentByAppointment(params.data.tenant, params.data.appointmentId)
    if (!payment) {
      res.status(404).json({
        error: { code: 'PAYMENT_NOT_FOUND', message: 'No payment found for this appointment' },
      })
      return
    }

    const actor = resolveActor(res)
    const tenantResult = await getTenant(params.data.tenant)
    if (!tenantResult.ok) {
      res
        .status(503)
        .json({
          error: {
            code: 'TENANT_CONFIG_UNAVAILABLE',
            message: 'Payment configuration unavailable',
          },
        })
      return
    }
    const result = await refundPayment(
      params.data.tenant,
      payment.providerRef,
      parsed.data.amountCents,
      parsed.data.reason ?? 'Requested by admin',
      actor,
      tenantResult.value.payment,
    )

    res.json({ data: result })
  }),
)
