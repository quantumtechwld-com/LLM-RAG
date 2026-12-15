import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { TenantPaymentConfig } from '../../shared/types'
import type { PaymentCheckoutRequest, PaymentCheckoutResult, PaymentWebhookEvent, RefundRequest, RefundResult } from '../src/services/payment/provider.interface'
import { RefundNotSupportedError } from '../src/services/payment/provider.interface'
import type { PaymentProviderAdapter } from '../src/services/payment/provider.interface'

// ── Stub adapter ─────────────────────────────────────────────────────────────

function makeStubAdapter(overrides?: Partial<PaymentProviderAdapter>): PaymentProviderAdapter {
  return {
    name: 'stub',
    createCheckout: vi.fn().mockResolvedValue({
      providerRef: 'stub_ref_001',
      checkoutUrl: 'https://pay.example.com/stub_ref_001',
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    } satisfies PaymentCheckoutResult),
    verifyWebhookSignature: vi.fn().mockReturnValue(true),
    parseWebhookEvent: vi.fn().mockReturnValue({
      providerRef: 'stub_ref_001',
      status: 'paid',
      rawPayload: {},
    } satisfies PaymentWebhookEvent),
    refund: vi.fn().mockResolvedValue({ providerRefundRef: 're_001', status: 'refunded' } satisfies RefundResult),
    ...overrides,
  }
}

// ── Provider interface contract tests ────────────────────────────────────────

describe('PaymentProviderAdapter contract', () => {
  it('RefundNotSupportedError carries provider name', () => {
    const err = new RefundNotSupportedError('sibs')
    expect(err.name).toBe('RefundNotSupportedError')
    expect(err.message).toContain('sibs')
    expect(err).toBeInstanceOf(Error)
  })

  it('stub adapter resolves createCheckout with required fields', async () => {
    const adapter = makeStubAdapter()
    const result = await adapter.createCheckout({
      tenantSlug: 'test',
      appointmentId: 'appt_001',
      amountCents: 5000,
      currency: 'EUR',
      preferredMethods: ['card'],
      successUrl: 'https://example.com/ok',
      cancelUrl: 'https://example.com/cancel',
    } satisfies PaymentCheckoutRequest)

    expect(result.providerRef).toBeTruthy()
    expect(result.expiresAt).toBeInstanceOf(Date)
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now())
  })

  it('stub adapter verifyWebhookSignature returns boolean', () => {
    const adapter = makeStubAdapter()
    const valid = adapter.verifyWebhookSignature(Buffer.from('body'), { 'stripe-signature': 't=...' }, 'secret')
    expect(typeof valid).toBe('boolean')
  })

  it('stub adapter parseWebhookEvent returns event with providerRef and status', () => {
    const adapter = makeStubAdapter()
    const event = adapter.parseWebhookEvent(Buffer.from('body'), { 'stripe-signature': 't=...' }, 'secret')
    expect(event.providerRef).toBeTruthy()
    expect(['paid', 'failed', 'expired']).toContain(event.status)
  })

  it('stub adapter refund returns providerRefundRef', async () => {
    const adapter = makeStubAdapter()
    const result = await adapter.refund({ providerRef: 'stub_ref_001', amountCents: 1000 } satisfies RefundRequest)
    expect(result.providerRefundRef).toBeTruthy()
    expect(['refunded', 'pending', 'failed']).toContain(result.status)
  })

  it('adapter that throws RefundNotSupportedError does so correctly', async () => {
    const adapter = makeStubAdapter({
      refund: vi.fn().mockRejectedValue(new RefundNotSupportedError('stub')),
    })
    await expect(adapter.refund({ providerRef: 'ref', amountCents: 100 })).rejects.toThrow(RefundNotSupportedError)
  })
})

// ── TenantPaymentConfig shape tests ──────────────────────────────────────────

describe('TenantPaymentConfig', () => {
  it('minimal valid config compiles correctly', () => {
    const config: TenantPaymentConfig = {
      enabled: true,
      provider: 'stripe',
      currency: 'EUR',
    }
    expect(config.enabled).toBe(true)
    expect(config.mandatory).toBeUndefined()
    expect(config.methods).toBeUndefined()
  })

  it('full config with all optional fields compiles correctly', () => {
    const config: TenantPaymentConfig = {
      enabled: true,
      mandatory: true,
      provider: 'stripe',
      currency: 'BRL',
      methods: ['pix', 'card'],
      expiryMinutes: 30,
      refund: { autoSupported: true },
      stripe: { amountIncludesIof: 'never' },
    }
    expect(config.stripe?.amountIncludesIof).toBe('never')
    expect(config.refund?.autoSupported).toBe(true)
  })

  it('PT tenant uses EUR + MB WAY + Multibanco', () => {
    const config: TenantPaymentConfig = {
      enabled: true,
      mandatory: true,
      provider: 'stripe',
      currency: 'EUR',
      methods: ['mb_way', 'multibanco'],
      expiryMinutes: 30,
      refund: { autoSupported: true },
    }
    expect(config.currency).toBe('EUR')
    expect(config.methods).toContain('mb_way')
  })

  it('BR tenant uses BRL + Pix', () => {
    const config: TenantPaymentConfig = {
      enabled: true,
      mandatory: false,
      provider: 'stripe',
      currency: 'BRL',
      methods: ['pix'],
      stripe: { amountIncludesIof: 'never' },
    }
    expect(config.currency).toBe('BRL')
    expect(config.methods).toContain('pix')
  })
})
