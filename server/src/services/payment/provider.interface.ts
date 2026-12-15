// PaymentProviderAdapter — engine-level contract, PSP-agnostic

export interface PaymentCheckoutRequest {
  tenantSlug: string
  appointmentId: string
  idempotencyKey: string
  expiryMinutes: number
  amountCents: number
  currency: string // ISO 4217 — from config.payment.currency, never hardcoded
  preferredMethods?: string[] // hints: 'mb_way' | 'multibanco' | 'card' | 'pix'
  customerPhone?: string
  successUrl: string
  cancelUrl: string
  metadata?: Record<string, string>
}

export interface PaymentCheckoutResult {
  providerRef: string // Stripe session/intent ID — used as idempotency key
  checkoutUrl?: string // hosted checkout URL (Stripe Checkout Session)
  instructions?: string // reference-based instructions for agent to relay (Multibanco)
  expiresAt: Date
}

export interface PaymentWebhookEvent {
  providerRef: string
  status: 'paid' | 'failed' | 'expired'
  paymentMethodType?: string // real method used: 'card' | 'mb_way' | 'multibanco' | 'pix' etc.
  rawPayload: unknown
}

export interface RefundRequest {
  providerRef: string
  amountCents: number
  reason?: string
}

export interface RefundResult {
  providerRefundRef: string
  status: 'refunded' | 'pending' | 'failed'
}

export class RefundNotSupportedError extends Error {
  constructor(provider: string) {
    super(`Refund not supported by provider: ${provider}`)
    this.name = 'RefundNotSupportedError'
  }
}

export interface PaymentProviderAdapter {
  readonly name: string
  createCheckout(req: PaymentCheckoutRequest): Promise<PaymentCheckoutResult>
  verifyWebhookSignature(rawBody: Buffer, headers: Record<string, string>, secret: string): boolean
  parseWebhookEvent(
    rawBody: Buffer,
    headers: Record<string, string>,
    secret: string,
  ): PaymentWebhookEvent | Promise<PaymentWebhookEvent>
  /** Throws RefundNotSupportedError if the provider does not expose automatic refunds. */
  refund(req: RefundRequest): Promise<RefundResult>
}
