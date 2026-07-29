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

// Stripe payment method identifiers mapped from our config method hints
const STRIPE_METHOD_MAP: Record<string, string> = {
  mb_way: 'mb_way',
  multibanco: 'multibanco',
  card: 'card',
  pix: 'pix',
}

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
    const paymentMethodTypes = (req.preferredMethods ?? ['card'])
      .map((m) => STRIPE_METHOD_MAP[m])
      .filter(Boolean) as Stripe.Checkout.SessionCreateParams.PaymentMethodType[]

    const expiryMinutes = 30
    const expiresAt = new Date(Date.now() + expiryMinutes * 60 * 1000)

    const session = await this.client.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: paymentMethodTypes,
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
    })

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

  parseWebhookEvent(
    rawBody: Buffer,
    headers: Record<string, string>,
    secret: string,
  ): PaymentWebhookEvent {
    const event = this.client.webhooks.constructEvent(
      rawBody,
      headers['stripe-signature'] ?? '',
      secret,
    )

    let providerRef: string
    let status: 'paid' | 'failed' | 'expired'

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object
      providerRef = session.id
      status = session.payment_status === 'paid' ? 'paid' : 'failed'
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

    return { providerRef, status, rawPayload: event }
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
