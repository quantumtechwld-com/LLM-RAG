/**
 * Payment webhook route HTTP tests — valida o endpoint POST /payments/:tenant/webhook/:provider.
 *
 * Foco nos cenários críticos para a transição TEST→LIVE: assinatura válida/inválida,
 * provider mismatch, tenant sem pagamento, raw body capturado correctamente.
 * O ciclo completo de negócio (pending→active) já está coberto em payment-cycle.integration.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import { PaymentModel } from '../src/models/payment.model'

// ── Mocks hoisted ─────────────────────────────────────────────────────────────

const mockGetTenant = vi.hoisted(() => vi.fn())
const mockHandleWebhook = vi.hoisted(() => vi.fn())
const mockGetPaymentProvider = vi.hoisted(() => vi.fn())
const mockCancelBooking = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: vi.fn() },
    chat: { completions: { create: vi.fn() } },
  })),
}))
vi.mock('../src/services/tenant.service', () => ({
  getTenant: mockGetTenant,
  evictTenantCache: vi.fn(),
}))
vi.mock('../src/services/payment/payment.service', () => ({
  handleWebhook: mockHandleWebhook,
  refundPayment: vi.fn(),
  cancelPaymentForAppointment: vi.fn(),
  cancelPendingPaymentBooking: mockCancelBooking,
  expireStalePayments: vi.fn(),
  settlePaymentBalance: vi.fn(),
}))
vi.mock('../src/services/payment/registry', () => ({
  getPaymentProvider: mockGetPaymentProvider,
}))

import { createApp } from '../src/app'
import { ok, err } from '../src/core/result'
import type { TenantConfig } from '../../shared/types'

const app = createApp()
const TENANT = 'payment-webhook-route-test'
const WEBHOOK_URL = `/payments/${TENANT}/webhook/stripe`

function makeTenant(overrides: Partial<TenantConfig> = {}): TenantConfig {
  return {
    slug: TENANT,
    persona: { name: 'Bot', systemPrompt: 'test' },
    llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
    rag: { topK: 5, namespace: TENANT },
    ui: { logo: '/l.svg', primaryColor: '#000', displayName: 'Bot' },
    payment: {
      enabled: true,
      provider: 'stripe',
      currency: 'EUR',
      mandatory: true,
      expiryMinutes: 30,
    },
    ...overrides,
  }
}

const STUB_ADAPTER = {
  name: 'stripe',
  createCheckout: vi.fn(),
  verifyWebhookSignature: vi.fn(),
  parseWebhookEvent: vi.fn(),
  refund: vi.fn(),
}

beforeEach(async () => {
  await PaymentModel.deleteMany({ tenantSlug: TENANT })
  vi.clearAllMocks()
  mockGetTenant.mockResolvedValue(ok(makeTenant()))
  mockGetPaymentProvider.mockReturnValue(STUB_ADAPTER)
  mockHandleWebhook.mockResolvedValue(undefined)
})

// ── Cenários de sucesso ───────────────────────────────────────────────────────

describe('POST /payments/:tenant/webhook/:provider', () => {
  it('200 — evento processado com sucesso', async () => {
    const res = await request(app)
      .post(WEBHOOK_URL)
      .set('stripe-signature', 't=1,v1=valid_sig')
      .send('{"type":"checkout.session.completed"}')

    expect(res.status).toBe(200)
    expect(mockHandleWebhook).toHaveBeenCalledWith(
      TENANT,
      'stripe',
      expect.any(Buffer),
      expect.objectContaining({ 'stripe-signature': 't=1,v1=valid_sig' }),
    )
  })

  // ── Cenários de rejeição ─────────────────────────────────────────────────────

  it('400 — assinatura inválida (handleWebhook lança erro com "signature")', async () => {
    mockHandleWebhook.mockRejectedValueOnce(new Error('Invalid webhook signature'))

    const res = await request(app)
      .post(WEBHOOK_URL)
      .set('stripe-signature', 'invalid')
      .send('{}')

    expect(res.status).toBe(400)
  })

  it('200 — erro não relacionado com assinatura → aceitar silenciosamente (idempotência)', async () => {
    mockHandleWebhook.mockRejectedValueOnce(new Error('DB timeout'))

    const res = await request(app)
      .post(WEBHOOK_URL)
      .set('stripe-signature', 't=1,v1=valid')
      .send('{}')

    // Stripe exige 200 para parar de reenviar — erros internos não devem ser 4xx/5xx
    expect(res.status).toBe(200)
  })

  it('200 — tenant não encontrado (não revelar ao Stripe que o tenant não existe)', async () => {
    mockGetTenant.mockResolvedValueOnce(err({ code: 'TENANT_NOT_FOUND' }))

    const res = await request(app)
      .post(WEBHOOK_URL)
      .set('stripe-signature', 't=1,v1=sig')
      .send('{}')

    expect(res.status).toBe(200)
    expect(mockHandleWebhook).not.toHaveBeenCalled()
  })

  it('200 — payment.enabled: false → ignorar silenciosamente', async () => {
    mockGetTenant.mockResolvedValueOnce(
      ok(makeTenant({ payment: { enabled: false, provider: 'stripe', currency: 'EUR' } })),
    )

    const res = await request(app)
      .post(WEBHOOK_URL)
      .set('stripe-signature', 't=1,v1=sig')
      .send('{}')

    expect(res.status).toBe(200)
    expect(mockHandleWebhook).not.toHaveBeenCalled()
  })

  it('400 — provider no URL não corresponde ao tenant config', async () => {
    const res = await request(app)
      .post(`/payments/${TENANT}/webhook/mercado_pago`)
      .set('stripe-signature', 't=1,v1=sig')
      .send('{}')

    expect(res.status).toBe(400)
    expect(mockHandleWebhook).not.toHaveBeenCalled()
  })

  it('400 — provider não registado no registry', async () => {
    mockGetPaymentProvider.mockReturnValueOnce(undefined)

    const res = await request(app)
      .post(WEBHOOK_URL)
      .set('stripe-signature', 't=1,v1=sig')
      .send('{}')

    expect(res.status).toBe(400)
  })

  // ── Parâmetros em falta ──────────────────────────────────────────────────────

  it('400 — tenant vazio na URL', async () => {
    // rota /payments//webhook/stripe não existe → 404
    const res = await request(app)
      .post('/payments//webhook/stripe')
      .send('{}')

    expect([400, 404]).toContain(res.status)
    expect(mockHandleWebhook).not.toHaveBeenCalled()
  })
})

// ── Separação de routers (segurança) ─────────────────────────────────────────

describe('separação webhook vs admin routes', () => {
  it('GET /payments/:tenant/:appointmentId NÃO é o endpoint de webhook (rota admin separada)', async () => {
    // Em test mode, authenticate bypassa quando não há secretHash — a rota admin devolve
    // 404 (payment não encontrado) porque não existe pagamento seedado, o que confirma
    // que é uma rota diferente da de webhook (que sempre devolve 200 ou 400).
    const res = await request(app)
      .get(`/payments/${TENANT}/appt_001`)

    // 404 = rota existe mas payment não encontrado (distinto do webhook que é POST)
    expect(res.status).toBe(404)
    expect(mockHandleWebhook).not.toHaveBeenCalled()
  })

  it('POST /payments/:tenant/webhook/:provider NÃO requer autenticação', async () => {
    // sem Authorization header → deve funcionar (webhook é público)
    const res = await request(app)
      .post(WEBHOOK_URL)
      .set('stripe-signature', 't=1,v1=valid')
      .send('{}')

    // 200 (processado) ou 400 (assinatura) — nunca 401
    expect(res.status).not.toBe(401)
    expect(res.status).not.toBe(403)
  })
})

// ── cancel-booking endpoint ───────────────────────────────────────────────────

describe('POST /payments/:tenant/:appointmentId/cancel-booking', () => {

  it('200 — sempre aceita (fire-and-forget, idempotente)', async () => {
    const res = await request(app)
      .post(`/payments/${TENANT}/webhook/appt_001/cancel`)

    expect(res.status).toBe(200)
  })

  it('200 — sem autenticação (endpoint público)', async () => {
    const res = await request(app)
      .post(`/payments/${TENANT}/webhook/appt_001/cancel`)

    expect(res.status).toBe(200)
    expect(res.status).not.toBe(401)
  })
})
