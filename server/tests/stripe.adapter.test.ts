/**
 * StripeAdapter unit tests — valida o contrato real com a SDK Stripe sem chamadas à API.
 *
 * Foco nos parâmetros enviados ao Stripe (managed_payments, ausência de payment_method_types,
 * currency lowercase, metadata, expires_at) — garante que mudanças no adaptador não quebram
 * silenciosamente o que a conta Stripe exige, especialmente ao transitar de TEST para LIVE.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type Stripe from 'stripe'
import { StripeAdapter } from '../src/services/payment/stripe.adapter'
import type { PaymentCheckoutRequest } from '../src/services/payment/provider.interface'

// ── Mock Stripe SDK ───────────────────────────────────────────────────────────

const mockSessionCreate = vi.hoisted(() => vi.fn())
const mockSessionExpire = vi.hoisted(() => vi.fn())
const mockSessionRetrieve = vi.hoisted(() => vi.fn())
const mockPaymentIntentRetrieve = vi.hoisted(() => vi.fn())
const mockRefundCreate = vi.hoisted(() => vi.fn())
const mockWebhooksConstruct = vi.hoisted(() => vi.fn())

vi.mock('stripe', () => {
  return {
    default: vi.fn().mockImplementation(() => ({
      checkout: {
        sessions: {
          create: mockSessionCreate,
          expire: mockSessionExpire,
          retrieve: mockSessionRetrieve,
        },
      },
      paymentIntents: { retrieve: mockPaymentIntentRetrieve },
      refunds: { create: mockRefundCreate },
      webhooks: { constructEvent: mockWebhooksConstruct },
    })),
  }
})

vi.mock('../src/env', () => ({
  env: {
    STRIPE_SECRET_KEY: 'sk_test_mock_key_for_unit_tests',
    STRIPE_WEBHOOK_SECRET: 'whsec_mock',
    APP_BASE_URL: 'https://demo.quantumtechwld.com',
    NODE_ENV: 'test' as const,
    PORT: 3001,
  },
}))

vi.mock('../src/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// ── Fixtures ──────────────────────────────────────────────────────────────────

const BASE_REQUEST: PaymentCheckoutRequest = {
  tenantSlug: 'cmp',
  appointmentId: 'appt_test_001',
  idempotencyKey: 'checkout-test-appt_test_001',
  expiryMinutes: 30,
  amountCents: 5000,
  currency: 'EUR',
  preferredMethods: ['card'],
  successUrl: 'https://demo.quantumtechwld.com/cmp?payment=success',
  cancelUrl: 'https://demo.quantumtechwld.com/cmp?payment=cancelled',
  metadata: { appointmentId: 'appt_test_001' },
}

const MOCK_SESSION: Partial<Stripe.Checkout.Session> = {
  id: 'cs_test_mock_001',
  url: 'https://checkout.stripe.com/pay/cs_test_mock_001',
  status: 'open',
  expires_at: Math.floor(Date.now() / 1000) + 1800,
}

function makeAdapter(): StripeAdapter {
  return new StripeAdapter()
}

beforeEach(() => {
  vi.clearAllMocks()
  mockSessionCreate.mockResolvedValue(MOCK_SESSION)
})

// ── createCheckout ────────────────────────────────────────────────────────────

describe('StripeAdapter.createCheckout', () => {
  it('devolve providerRef, checkoutUrl e expiresAt', async () => {
    const adapter = makeAdapter()
    const result = await adapter.createCheckout(BASE_REQUEST)

    expect(result.providerRef).toBe('cs_test_mock_001')
    expect(result.checkoutUrl).toBe('https://checkout.stripe.com/pay/cs_test_mock_001')
    expect(result.expiresAt).toBeInstanceOf(Date)
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now())
  })

  it('NÃO envia payment_method_types (Managed Payments incompatível)', async () => {
    const adapter = makeAdapter()
    await adapter.createCheckout(BASE_REQUEST)

    const callArgs = mockSessionCreate.mock.calls[0]?.[0] as Record<string, unknown>
    expect(callArgs).not.toHaveProperty('payment_method_types')
  })

  it('envia managed_payments: { enabled: false }', async () => {
    const adapter = makeAdapter()
    await adapter.createCheckout(BASE_REQUEST)

    const callArgs = mockSessionCreate.mock.calls[0]?.[0] as Record<string, unknown>
    expect(callArgs['managed_payments']).toEqual({ enabled: false })
  })

  it('converte currency para lowercase antes de enviar ao Stripe', async () => {
    const adapter = makeAdapter()
    await adapter.createCheckout({ ...BASE_REQUEST, currency: 'EUR' })

    const callArgs = mockSessionCreate.mock.calls[0]?.[0] as Record<string, unknown>
    const lineItems = callArgs['line_items'] as Array<{ price_data: { currency: string } }>
    expect(lineItems[0]?.price_data.currency).toBe('eur')
  })

  it('inclui tenantSlug e appointmentId no metadata', async () => {
    const adapter = makeAdapter()
    await adapter.createCheckout(BASE_REQUEST)

    const callArgs = mockSessionCreate.mock.calls[0]?.[0] as Record<string, unknown>
    const metadata = callArgs['metadata'] as Record<string, string>
    expect(metadata['tenantSlug']).toBe('cmp')
    expect(metadata['appointmentId']).toBe('appt_test_001')
  })

  it('define expires_at ~30min no futuro', async () => {
    const adapter = makeAdapter()
    const before = Math.floor(Date.now() / 1000)
    await adapter.createCheckout(BASE_REQUEST)

    const callArgs = mockSessionCreate.mock.calls[0]?.[0] as Record<string, unknown>
    const expiresAt = callArgs['expires_at'] as number
    const after = Math.floor(Date.now() / 1000)
    expect(expiresAt).toBeGreaterThanOrEqual(before + 1800 - 2)
    expect(expiresAt).toBeLessThanOrEqual(after + 1800 + 2)
  })

  it('inclui customer_creation quando customerPhone está presente', async () => {
    const adapter = makeAdapter()
    await adapter.createCheckout({ ...BASE_REQUEST, customerPhone: '+351912000000' })

    const callArgs = mockSessionCreate.mock.calls[0]?.[0] as Record<string, unknown>
    expect(callArgs['customer_creation']).toBe('always')
  })

  it('não inclui customer_creation quando customerPhone está ausente', async () => {
    const adapter = makeAdapter()
    await adapter.createCheckout(BASE_REQUEST)

    const callArgs = mockSessionCreate.mock.calls[0]?.[0] as Record<string, unknown>
    expect(callArgs).not.toHaveProperty('customer_creation')
  })

  it('lança erro quando Stripe rejeita a sessão', async () => {
    mockSessionCreate.mockRejectedValueOnce(new Error('Stripe API error'))
    const adapter = makeAdapter()
    await expect(adapter.createCheckout(BASE_REQUEST)).rejects.toThrow('Stripe API error')
  })

  it('devolve checkoutUrl undefined quando session.url é null', async () => {
    mockSessionCreate.mockResolvedValueOnce({ ...MOCK_SESSION, url: null })
    const adapter = makeAdapter()
    const result = await adapter.createCheckout(BASE_REQUEST)
    expect(result.checkoutUrl).toBeUndefined()
  })
})

// ── verifyWebhookSignature ────────────────────────────────────────────────────

describe('StripeAdapter.verifyWebhookSignature', () => {
  it('retorna true quando constructEvent tem sucesso', () => {
    mockWebhooksConstruct.mockReturnValue({ type: 'checkout.session.completed' })
    const adapter = makeAdapter()
    const valid = adapter.verifyWebhookSignature(
      Buffer.from('body'),
      { 'stripe-signature': 't=1,v1=abc' },
      'whsec_mock',
    )
    expect(valid).toBe(true)
  })

  it('retorna false quando assinatura é inválida', () => {
    mockWebhooksConstruct.mockImplementation(() => { throw new Error('No signatures found') })
    const adapter = makeAdapter()
    const valid = adapter.verifyWebhookSignature(
      Buffer.from('body'),
      { 'stripe-signature': 'invalid' },
      'whsec_mock',
    )
    expect(valid).toBe(false)
  })

  it('usa stripe-signature header (não x-signature)', () => {
    mockWebhooksConstruct.mockReturnValue({ type: 'checkout.session.completed' })
    const adapter = makeAdapter()
    adapter.verifyWebhookSignature(Buffer.from('body'), { 'stripe-signature': 'sig_abc' }, 'whsec')
    const [, sig] = mockWebhooksConstruct.mock.calls[0] ?? []
    expect(sig).toBe('sig_abc')
  })
})

// ── parseWebhookEvent ─────────────────────────────────────────────────────────

describe('StripeAdapter.parseWebhookEvent', () => {
  it('checkout.session.completed com payment_status paid → status paid', async () => {
    mockWebhooksConstruct.mockReturnValue({
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_test_001', payment_status: 'paid', payment_intent: null } },
    })
    const adapter = makeAdapter()
    const event = await adapter.parseWebhookEvent(Buffer.from('body'), { 'stripe-signature': 's' }, 'w')
    expect(event.providerRef).toBe('cs_test_001')
    expect(event.status).toBe('paid')
  })

  it('checkout.session.completed com payment_status unpaid → status failed', async () => {
    mockWebhooksConstruct.mockReturnValue({
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_test_002', payment_status: 'unpaid', payment_intent: null } },
    })
    const adapter = makeAdapter()
    const event = await adapter.parseWebhookEvent(Buffer.from('body'), { 'stripe-signature': 's' }, 'w')
    expect(event.status).toBe('failed')
  })

  it('checkout.session.expired → status expired', async () => {
    mockWebhooksConstruct.mockReturnValue({
      type: 'checkout.session.expired',
      data: { object: { id: 'cs_test_003' } },
    })
    const adapter = makeAdapter()
    const event = await adapter.parseWebhookEvent(Buffer.from('body'), { 'stripe-signature': 's' }, 'w')
    expect(event.providerRef).toBe('cs_test_003')
    expect(event.status).toBe('expired')
  })

  it('checkout.session.completed com pagamento → devolve paymentMethodType', async () => {
    mockWebhooksConstruct.mockReturnValue({
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_test_004', payment_status: 'paid', payment_intent: 'pi_001' } },
    })
    mockPaymentIntentRetrieve.mockResolvedValueOnce({ payment_method: { type: 'mb_way' } })
    const adapter = makeAdapter()
    const event = await adapter.parseWebhookEvent(Buffer.from('body'), { 'stripe-signature': 's' }, 'w')
    expect(event.paymentMethodType).toBe('mb_way')
  })

  it('payment_intent.payment_failed → lança erro (ignorado pelo caller)', async () => {
    mockWebhooksConstruct.mockReturnValue({ type: 'payment_intent.payment_failed', data: { object: {} } })
    const adapter = makeAdapter()
    await expect(
      adapter.parseWebhookEvent(Buffer.from('body'), { 'stripe-signature': 's' }, 'w'),
    ).rejects.toThrow('Unhandled Stripe event type')
  })

  it('evento desconhecido → lança erro', async () => {
    mockWebhooksConstruct.mockReturnValue({ type: 'customer.created', data: { object: {} } })
    const adapter = makeAdapter()
    await expect(
      adapter.parseWebhookEvent(Buffer.from('body'), { 'stripe-signature': 's' }, 'w'),
    ).rejects.toThrow('Unhandled Stripe event type')
  })
})

// ── refund ────────────────────────────────────────────────────────────────────

describe('StripeAdapter.refund', () => {
  it('cs_ session ID → resolve PaymentIntent antes de reembolsar', async () => {
    mockSessionRetrieve.mockResolvedValue({ payment_intent: 'pi_mock_001' })
    mockRefundCreate.mockResolvedValue({ id: 're_mock_001', status: 'succeeded' })
    const adapter = makeAdapter()
    const result = await adapter.refund({ providerRef: 'cs_test_001', amountCents: 1000 })
    expect(mockSessionRetrieve).toHaveBeenCalledWith('cs_test_001')
    expect(mockRefundCreate).toHaveBeenCalledWith(expect.objectContaining({ payment_intent: 'pi_mock_001' }))
    expect(result.status).toBe('refunded')
    expect(result.providerRefundRef).toBe('re_mock_001')
  })

  it('pi_ intent ID → reembolsa directamente sem retrieve', async () => {
    mockRefundCreate.mockResolvedValue({ id: 're_mock_002', status: 'succeeded' })
    const adapter = makeAdapter()
    await adapter.refund({ providerRef: 'pi_mock_002', amountCents: 500 })
    expect(mockSessionRetrieve).not.toHaveBeenCalled()
    expect(mockRefundCreate).toHaveBeenCalledWith(expect.objectContaining({ payment_intent: 'pi_mock_002' }))
  })

  it('refund pending → status pending', async () => {
    mockSessionRetrieve.mockResolvedValue({ payment_intent: 'pi_mock_003' })
    mockRefundCreate.mockResolvedValue({ id: 're_mock_003', status: 'pending' })
    const adapter = makeAdapter()
    const result = await adapter.refund({ providerRef: 'cs_test_003', amountCents: 2000 })
    expect(result.status).toBe('pending')
  })

  it('session sem payment_intent → lança erro', async () => {
    mockSessionRetrieve.mockResolvedValue({ payment_intent: null })
    const adapter = makeAdapter()
    await expect(adapter.refund({ providerRef: 'cs_no_pi', amountCents: 100 })).rejects.toThrow(
      'No PaymentIntent found for session',
    )
  })
})
