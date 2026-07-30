import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { asyncRoute } from '@core/async-route'
import { requireRole } from '@middleware/require-role'
import { logger } from '../logger'
import { getTenant } from '@services/tenant.service'
import { getPaymentProvider } from '@services/payment/registry'
import {
  handleWebhook,
  refundPayment,
  cancelPendingPaymentBooking,
} from '@services/payment/payment.service'
import { findPaymentByAppointment } from '@repositories/payment.repository'
import { findAppointmentByShortCode } from '@repositories/appointment.repository'
import { resolveActor } from '@core/audit-actor'
import { env } from '../env'

// PAY-001: two separate routers — webhook (no auth) and admin (auth required)
export const paymentWebhookRouter = Router({ mergeParams: true })
export const paymentPublicRouter = Router({ mergeParams: true })
export const paymentAdminRouter = Router({ mergeParams: true })

const RefundBodySchema = z.object({
  amountCents: z.number().int().positive(),
  reason: z.string().min(1).max(500).optional(),
})

// ── GET /payments/:tenant/checkout/:shortCode — NO auth, redirect to Stripe ──
paymentPublicRouter.get(
  '/checkout/:shortCode',
  asyncRoute(async (req: Request, res: Response) => {
    const { tenant, shortCode } = req.params
    if (!tenant || !shortCode) {
      res.sendStatus(400)
      return
    }
    const appt = await findAppointmentByShortCode(tenant, shortCode)
    if (!appt) {
      res.status(410).send('Link de pagamento não encontrado ou expirado.')
      return
    }
    const payment = await findPaymentByAppointment(tenant, appt._id.toString())
    if (!payment?.checkoutUrl || payment.status !== 'pending') {
      const returnUrl = (env.APP_BASE_URL || '') + `/${tenant}?payment=cancelled`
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
  asyncRoute((req: Request, res: Response) => {
    const { tenant, appointmentId } = req.params
    if (!tenant || !appointmentId) {
      res.sendStatus(400)
      return Promise.resolve()
    }
    cancelPendingPaymentBooking(tenant, appointmentId).catch((err: unknown) =>
      logger.error(
        { err, event: 'payment.cancel_booking.failed', tenant, appointmentId },
        'cancel-booking failed',
      ),
    )
    res.sendStatus(200)
    return Promise.resolve()
  }),
)

// ── POST /payments/:tenant/webhook/:provider — NO auth (called by Stripe) ────
paymentWebhookRouter.post(
  '/:provider',
  asyncRoute(async (req: Request, res: Response) => {
    const tenant = req.params['tenant']
    const provider = req.params['provider']
    if (!tenant || !provider) {
      res.sendStatus(400)
      return
    }

    const tenantResult = await getTenant(tenant)
    if (!tenantResult.ok) {
      logger.warn(
        { event: 'payment.webhook.tenant_not_found', tenant, provider },
        'Tenant not found for webhook',
      )
      res.sendStatus(200)
      return // PAY-009: log before silently accepting
    }
    const tenantConfig = tenantResult.value

    if (!tenantConfig?.payment?.enabled) {
      logger.warn(
        { event: 'payment.webhook.disabled', tenant, provider },
        'Payment not enabled for tenant',
      )
      res.sendStatus(200)
      return
    }

    if (tenantConfig.payment.provider !== provider) {
      logger.warn(
        {
          event: 'payment.webhook.provider_mismatch',
          tenant,
          provider,
          configured: tenantConfig.payment.provider,
        },
        'Provider mismatch',
      )
      res.sendStatus(400)
      return
    }

    const adapter = getPaymentProvider(provider)
    if (!adapter) {
      res.sendStatus(400)
      return
    }

    const rawBody: Buffer = (req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.from('')
    const headers = req.headers as Record<string, string>

    try {
      await handleWebhook(tenant, provider, rawBody, headers)
      res.sendStatus(200)
    } catch (err) {
      logger.error(
        { event: 'payment.webhook.error', tenant, provider, err },
        'Webhook processing failed',
      )
      const isSignatureError = err instanceof Error && err.message.includes('signature')
      res.sendStatus(isSignatureError ? 400 : 200)
    }
  }),
)

// ── GET /payments/:tenant/:appointmentId — requireRole ────────────────────────
paymentAdminRouter.get(
  '/:appointmentId',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response) => {
    const { tenant, appointmentId } = req.params
    if (!tenant || !appointmentId) {
      res.sendStatus(400)
      return
    }
    const payment = await findPaymentByAppointment(tenant, appointmentId)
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
    if (!tenant || !appointmentId) {
      res.sendStatus(400)
      return
    }
    const parsed = RefundBodySchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: parsed.error.message } })
      return
    }

    const payment = await findPaymentByAppointment(tenant, appointmentId)
    if (!payment) {
      res.status(404).json({
        error: { code: 'PAYMENT_NOT_FOUND', message: 'No payment found for this appointment' },
      })
      return
    }

    const actor = resolveActor(res)
    const result = await refundPayment(
      tenant,
      payment.providerRef,
      parsed.data.amountCents,
      parsed.data.reason ?? 'Requested by admin',
      actor,
    )

    res.json({ data: result })
  }),
)
