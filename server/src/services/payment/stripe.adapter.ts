import Stripe from 'stripe'
import { env } from '../../env'
import { logger } from '../../logger'
import type {
  PaymentProviderAdapter,
  PaymentCheckoutRequest,
  PaymentCheckoutResult,
  PaymentWebhookEvent,
  RefundRequest,
  RefundResult,
} from './provider.interface'

export class StripeAdapter implements PaymentProviderAdapter {
  readonly name = 'stripe'
  private _client: Stripe | null = null

  private get client(): Stripe {
    if (!this._client) {
      if (!env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is not set')
      this._client = new Stripe(env.STRIPE_SECRET_KEY)
    }
    return this._client
  }

  async createCheckout(req: PaymentCheckoutRequest): Promise<PaymentCheckoutResult> {
    const expiryMinutes = req.expiryMinutes
    const expiresAt = new Date(Date.now() + expiryMinutes * 60 * 1000)

    const session = await this.client.checkout.sessions.create({
      mode: 'payment',
      // payment_method_types omitted — account uses Managed Payments which sets this automatically
      line_items: [
        {
          price_data: {
            currency: req.currency.toLowerCase(),
            product_data: { name: `Marcação — ${req.tenantSlug}` },
            unit_amount: req.amountCents,
          },
          quantity: 1,
        },
      ],
      success_url: req.successUrl,
      cancel_url: req.cancelUrl,
      expires_at: Math.floor(expiresAt.getTime() / 1000),
      metadata: {
        tenantSlug: req.tenantSlug,
        appointmentId: req.appointmentId,
        ...req.metadata,
      },
      ...(req.customerPhone ? { customer_creation: 'always' } : {}),
      // Disable Managed Payments — account has it enabled by default but we don't use tax features
      managed_payments: { enabled: false },
    }, { idempotencyKey: req.idempotencyKey })

    logger.info(
      { event: 'stripe.checkout.created', tenantSlug: req.tenantSlug, sessionId: session.id },
      'Stripe Checkout Session created',
    )

    return {
      providerRef: session.id,
      ...(session.url ? { checkoutUrl: session.url } : {}),
      expiresAt,
    }
  }

  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string>,
    secret: string,
  ): boolean {
    try {
      this.client.webhooks.constructEvent(rawBody, headers['stripe-signature'] ?? '', secret)
      return true
    } catch {
      return false
    }
  }

  async parseWebhookEvent(
    rawBody: Buffer,
    headers: Record<string, string>,
    secret: string,
  ): Promise<PaymentWebhookEvent> {
    const event = this.client.webhooks.constructEvent(
      rawBody,
      headers['stripe-signature'] ?? '',
      secret,
    )

    let providerRef: string
    let status: 'paid' | 'failed' | 'expired'
    let paymentMethodType: string | undefined

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object
      providerRef = session.id
      status = session.payment_status === 'paid' ? 'paid' : 'failed'
      // retrieve real payment method type (one extra API call, gives actual method used)
      if (status === 'paid' && session.payment_intent) {
        try {
          const pi = await this.client.paymentIntents.retrieve(
            typeof session.payment_intent === 'string'
              ? session.payment_intent
              : session.payment_intent.id,
            { expand: ['payment_method'] },
          )
          const pm = (pi.payment_method ?? null) as { type?: string } | null
          if (pm?.type) paymentMethodType = pm.type
        } catch {
          // non-critical — method remains undefined
        }
      }
    } else if (event.type === 'checkout.session.expired') {
      const session = event.data.object
      providerRef = session.id
      status = 'expired'
    } else if (event.type === 'payment_intent.payment_failed') {
      // PAY-007: payment_intent.payment_failed uses pi_xxx as ID but Payment stores cs_xxx
      // session expiry (cron) handles cleanup — ignore here to avoid noisy 'not found' warnings
      throw new Error(`Unhandled Stripe event type: ${event.type}`)
    } else {
      throw new Error(`Unhandled Stripe event type: ${event.type}`)
    }

    return {
      providerRef,
      status,
      ...(paymentMethodType ? { paymentMethodType } : {}),
      rawPayload: event,
    }
  }

  async refund(req: RefundRequest): Promise<RefundResult> {
    // providerRef is a Checkout Session ID — resolve to PaymentIntent first
    let paymentIntentId = req.providerRef
    if (req.providerRef.startsWith('cs_')) {
      const session = await this.client.checkout.sessions.retrieve(req.providerRef)
      if (!session.payment_intent) throw new Error('No PaymentIntent found for session')
      paymentIntentId = session.payment_intent as string
    }

    const refund = await this.client.refunds.create({
      payment_intent: paymentIntentId,
      amount: req.amountCents,
      reason: 'requested_by_customer',
      ...(req.reason ? { metadata: { internal_reason: req.reason.slice(0, 500) } } : {}),
    })

    const refundStatus = ((): RefundResult['status'] => {
      if (refund.status === 'succeeded') return 'refunded'
      if (refund.status === 'pending') return 'pending'
      return 'failed'
    })()
    return { providerRefundRef: refund.id, status: refundStatus }
  }
}
// registry.ts manages the single StripeAdapter instance — no singleton export here
