import Stripe from 'stripe'
import { logger } from '../../logger'
import type {
  PaymentProviderAdapter,
  PaymentCheckoutRequest,
  PaymentCheckoutResult,
  PaymentWebhookEvent,
  RefundRequest,
  RefundResult,
} from './provider.interface'

const STRIPE_METHODS = ['card', 'pix', 'mb_way', 'multibanco'] as const
type StripeMethod = (typeof STRIPE_METHODS)[number]

function isStripeMethod(method: string): method is StripeMethod {
  return (STRIPE_METHODS as readonly string[]).includes(method)
}

export class StripeSignatureError extends Error {
  constructor() {
    super('Invalid Stripe webhook signature')
    this.name = 'StripeSignatureError'
  }
}

export class StripeAdapter implements PaymentProviderAdapter {
  readonly name = 'stripe'

  private client(secretKey?: string): Stripe {
    if (!secretKey) throw new Error('Stripe tenant credentials unavailable')
    return new Stripe(secretKey)
  }

  async createCheckout(req: PaymentCheckoutRequest): Promise<PaymentCheckoutResult> {
    if (!Number.isInteger(req.amountCents) || req.amountCents <= 0) {
      throw new Error('Stripe checkout amount must be a positive integer')
    }
    if (
      !Number.isInteger(req.expiryMinutes) ||
      req.expiryMinutes < 30 ||
      req.expiryMinutes > 1440
    ) {
      throw new Error('Stripe checkout expiry must be between 30 and 1440 minutes')
    }
    const requestedMethods = req.preferredMethods?.length ? req.preferredMethods : ['card']
    if (requestedMethods.some((method) => !isStripeMethod(method))) {
      throw new Error('Unsupported Stripe payment method')
    }
    const methods = requestedMethods.filter(isStripeMethod)
    if (methods.includes('pix') && req.currency.toUpperCase() !== 'BRL') {
      throw new Error('PIX requires BRL currency')
    }

    const client = this.client(req.stripeSecretKey)
    const expiresAt = new Date(Date.now() + req.expiryMinutes * 60 * 1000)
    const parameters: Stripe.Checkout.SessionCreateParams = {
      mode: 'payment',
      payment_method_types: methods,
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
        ...req.metadata,
        tenantSlug: req.tenantSlug,
        appointmentId: req.appointmentId,
      },
      payment_intent_data: {
        metadata: {
          ...req.metadata,
          tenantSlug: req.tenantSlug,
          appointmentId: req.appointmentId,
        },
      },
      ...(methods.includes('pix')
        ? {
            payment_method_options: {
              pix: {
                expires_after_seconds: req.expiryMinutes * 60 + 60,
                ...(req.stripeAmountIncludesIof
                  ? { amount_includes_iof: req.stripeAmountIncludesIof }
                  : {}),
              },
            },
          }
        : {}),
      ...(req.customerPhone ? { customer_creation: 'always' } : {}),
      managed_payments: { enabled: false },
    }

    const session = await client.checkout.sessions.create(parameters, {
      idempotencyKey: req.idempotencyKey,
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

  async retrieveCheckoutStatus(req: {
    providerRef: string
    stripeSecretKey?: string
  }): Promise<'paid' | 'pending' | 'expired'> {
    const session = await this.client(req.stripeSecretKey).checkout.sessions.retrieve(
      req.providerRef,
    )
    if (session.status === 'expired') return 'expired'
    if (session.payment_status === 'paid') return 'paid'
    return 'pending'
  }

  async expireCheckout(req: {
    providerRef: string
    stripeSecretKey?: string
  }): Promise<'expired' | 'paid' | 'pending'> {
    const client = this.client(req.stripeSecretKey)
    const session = await client.checkout.sessions.retrieve(req.providerRef)
    if (session.status === 'expired') return 'expired'
    if (session.status === 'complete' || session.payment_status === 'paid') return 'paid'
    if (session.status !== 'open') return 'pending'
    const expired = await client.checkout.sessions.expire(req.providerRef)
    return expired.status === 'expired' ? 'expired' : 'pending'
  }

  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string>,
    secret: string,
    stripeSecretKey?: string,
  ): boolean {
    try {
      this.client(stripeSecretKey).webhooks.constructEvent(
        rawBody,
        headers['stripe-signature'] ?? '',
        secret,
      )
      return true
    } catch {
      return false
    }
  }

  async parseWebhookEvent(
    rawBody: Buffer,
    headers: Record<string, string>,
    secret: string,
    stripeSecretKey?: string,
  ): Promise<PaymentWebhookEvent> {
    let event: Stripe.Event
    try {
      event = this.client(stripeSecretKey).webhooks.constructEvent(
        rawBody,
        headers['stripe-signature'] ?? '',
        secret,
      )
    } catch {
      throw new StripeSignatureError()
    }

    const data = event.data.object as unknown as {
      id: string
      metadata?: Stripe.Metadata | null
      amount_total?: number | null
      amount_received?: number
      currency?: string | null
    }
    const result: PaymentWebhookEvent = {
      providerRef: data.id,
      eventId: event.id,
      eventType: event.type,
      status: 'ignored',
      ...(data.metadata?.['tenantSlug'] ? { tenantSlug: data.metadata['tenantSlug'] } : {}),
      ...(data.metadata?.['appointmentId']
        ? { appointmentId: data.metadata['appointmentId'] }
        : {}),
      ...(typeof data.amount_total === 'number'
        ? { amountCents: data.amount_total }
        : typeof data.amount_received === 'number'
          ? { amountCents: data.amount_received }
          : {}),
      ...(data.currency ? { currency: data.currency.toUpperCase() } : {}),
      rawPayload: event,
    }

    if (
      event.type === 'checkout.session.completed' ||
      event.type === 'checkout.session.async_payment_succeeded'
    ) {
      const session = event.data.object
      result.providerRef = session.id
      result.status = session.payment_status === 'paid' ? 'paid' : 'pending'
      if (session.amount_total !== null) result.amountCents = session.amount_total
      if (session.currency) result.currency = session.currency.toUpperCase()
      if (session.metadata?.['tenantSlug']) result.tenantSlug = session.metadata['tenantSlug']
      if (session.metadata?.['appointmentId'])
        result.appointmentId = session.metadata['appointmentId']
      if (session.payment_intent) {
        result.paymentIntentId =
          typeof session.payment_intent === 'string'
            ? session.payment_intent
            : session.payment_intent.id
      }
      if (result.status === 'paid' && result.paymentIntentId) {
        const intent = await this.client(stripeSecretKey).paymentIntents.retrieve(
          result.paymentIntentId,
          { expand: ['payment_method'] },
        )
        const paymentMethod = intent.payment_method
        if (paymentMethod && typeof paymentMethod !== 'string') {
          result.paymentMethodType = paymentMethod.type
        } else if (typeof paymentMethod === 'string') {
          const method = await this.client(stripeSecretKey).paymentMethods.retrieve(paymentMethod)
          result.paymentMethodType = method.type
        }
      }
    } else if (event.type === 'checkout.session.expired') {
      const session = event.data.object
      result.providerRef = session.id
      result.status = 'expired'
      if (session.amount_total !== null) result.amountCents = session.amount_total
      if (session.currency) result.currency = session.currency.toUpperCase()
      if (session.metadata?.['tenantSlug']) result.tenantSlug = session.metadata['tenantSlug']
      if (session.metadata?.['appointmentId'])
        result.appointmentId = session.metadata['appointmentId']
    } else if (
      event.type === 'checkout.session.async_payment_failed' ||
      event.type === 'payment_intent.payment_failed'
    ) {
      result.status = 'pending'
      if (event.type === 'payment_intent.payment_failed') {
        const intent = event.data.object
        result.providerRef = intent.metadata?.['checkoutSessionId'] ?? intent.id
        result.paymentIntentId = intent.id
        if (intent.metadata?.['tenantSlug']) result.tenantSlug = intent.metadata['tenantSlug']
        if (intent.metadata?.['appointmentId'])
          result.appointmentId = intent.metadata['appointmentId']
        result.amountCents = intent.amount
        result.currency = intent.currency.toUpperCase()
      } else {
        const session = event.data.object
        result.providerRef = session.id
        if (session.metadata?.['tenantSlug']) result.tenantSlug = session.metadata['tenantSlug']
        if (session.metadata?.['appointmentId'])
          result.appointmentId = session.metadata['appointmentId']
        if (session.amount_total !== null) result.amountCents = session.amount_total
        if (session.currency) result.currency = session.currency.toUpperCase()
      }
    }
    return result
  }

  async refund(req: RefundRequest): Promise<RefundResult> {
    const client = this.client(req.stripeSecretKey)
    let paymentIntentId = req.providerRef
    if (req.providerRef.startsWith('cs_')) {
      const session = await client.checkout.sessions.retrieve(req.providerRef)
      if (!session.payment_intent) throw new Error('No PaymentIntent found for session')
      paymentIntentId =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : session.payment_intent.id
    }
    const refund = await client.refunds.create(
      {
        payment_intent: paymentIntentId,
        amount: req.amountCents,
        reason: 'requested_by_customer',
        ...(req.reason ? { metadata: { internal_reason: req.reason.slice(0, 500) } } : {}),
      },
      { idempotencyKey: `payment-refund:${req.providerRef}:${req.amountCents}` },
    )
    const status: RefundResult['status'] =
      refund.status === 'succeeded'
        ? 'refunded'
        : refund.status === 'pending'
          ? 'pending'
          : 'failed'
    return { providerRefundRef: refund.id, status }
  }
}
