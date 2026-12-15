import type { PaymentProviderAdapter } from './provider.interface'
import { StripeAdapter } from './stripe.adapter'

const registry: Record<string, PaymentProviderAdapter> = {}
registry['stripe'] = new StripeAdapter()

export function getPaymentProvider(name: string): PaymentProviderAdapter | undefined {
  return registry[name]
}
