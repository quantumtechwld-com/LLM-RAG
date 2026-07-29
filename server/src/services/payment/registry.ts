import type { PaymentProviderAdapter } from './provider.interface'
import { StripeAdapter } from './stripe.adapter'

const registry: Record<string, PaymentProviderAdapter> = {}

// Register Stripe only when the secret key is configured
try {
  registry['stripe'] = new StripeAdapter()
} catch {
  /* STRIPE_SECRET_KEY not set in this environment */
}

export function getPaymentProvider(name: string): PaymentProviderAdapter | undefined {
  return registry[name]
}
