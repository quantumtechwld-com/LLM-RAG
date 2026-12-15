import type { TenantPaymentConfig } from '@shared/types'

export class StripeConfigurationError extends Error {
  constructor() {
    super('Stripe credentials are not configured for this tenant')
    this.name = 'StripeConfigurationError'
  }
}

export interface StripeCredentials {
  secretKey: string
  webhookSecret: string
}

function expectedEnvNames(tenantSlug: string): { secretKey: string; webhookSecret: string } {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tenantSlug)) throw new StripeConfigurationError()
  const suffix = tenantSlug.toUpperCase().replace(/-/g, '_')
  return {
    secretKey: `STRIPE_${suffix}_SECRET_KEY`,
    webhookSecret: `STRIPE_${suffix}_WEBHOOK_SECRET`,
  }
}

/** Resolve only the exact tenant-specific variable names; values never enter diagnostics. */
export function resolveStripeCredentials(
  tenantSlug: string,
  payment: TenantPaymentConfig | undefined,
): StripeCredentials {
  const expected = expectedEnvNames(tenantSlug)
  const references = payment?.stripe
  if (
    references?.secretKeyEnv !== expected.secretKey ||
    references.webhookSecretEnv !== expected.webhookSecret
  ) {
    throw new StripeConfigurationError()
  }
  const secretKey = process.env[expected.secretKey]
  const webhookSecret = process.env[expected.webhookSecret]
  if (!secretKey || !webhookSecret) throw new StripeConfigurationError()
  return { secretKey, webhookSecret }
}
