export class PaymentWebhookConfigurationError extends Error {
  constructor() {
    super('Payment webhook is not configured for this tenant')
    this.name = 'PaymentWebhookConfigurationError'
  }
}

export class PaymentWebhookMetadataError extends Error {
  constructor() {
    super('Webhook metadata does not match the stored payment')
    this.name = 'PaymentWebhookMetadataError'
  }
}

export class PaymentWebhookPaymentNotFoundError extends Error {
  constructor() {
    super('No persisted payment matched the signed Stripe event')
    this.name = 'PaymentWebhookPaymentNotFoundError'
  }
}
