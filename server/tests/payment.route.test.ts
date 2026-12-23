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
const mockVerifyCancelToken = vi.hoisted(() => vi.fn())
const mockGetAppointmentById = vi.hoisted(() => vi.fn())
const mockFindPaymentByAppointment = vi.hoisted(() => vi.fn())
const mockGetSessionActorBinding = vi.hoisted(() => vi.fn())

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
  verifyPaymentCancelToken: mockVerifyCancelToken,
  expireStalePayments: vi.fn(),
  settlePaymentBalance: vi.fn(),
}))
vi.mock('../src/services/payment/registry', () => ({
  getPaymentProvider: mockGetPaymentProvider,
}))
vi.mock('../src/repositories/appointment.repository', () => ({
  findAppointmentByShortCode: vi.fn(),
  getAppointmentById: mockGetAppointmentById,
}))
vi.mock('../src/repositories/payment.repository', () => ({
  findPaymentByAppointment: mockFindPaymentByAppointment,
}))
vi.mock('../src/repositories/session.repository', () => ({
  getSessionActorBinding: mockGetSessionActorBinding,
}))

import { createApp } from '../src/app'
import { ok, err } from '../src/core/result'
import type { TenantConfig } from '../../shared/types'
import { StripeConfigurationError } from '../src/services/payment/stripe-credentials'
import { StripeSignatureError } from '../src/services/payment/stripe.adapter'
import { PaymentWebhookPaymentNotFoundError } from '../src/services/payment/payment.errors'

const app = createApp()
const TENANT = 'payment-webhook-route-test'
const WEBHOOK_URL = `/payments/${TENANT}/webhook/stripe`
const CANONICAL_WEBHOOK_URL = `/webhook/stripe/${TENANT}`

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
  vi.resetAllMocks()
  mockCancelBooking.mockResolvedValue(undefined)
  mockVerifyCancelToken.mockReturnValue(true)
  mockGetTenant.mockResolvedValue(ok(makeTenant()))
  mockGetPaymentProvider.mockReturnValue(STUB_ADAPTER)
  mockHandleWebhook.mockResolvedValue(undefined)
  mockGetAppointmentById.mockResolvedValue(null)
  mockFindPaymentByAppointment.mockResolvedValue(null)
  mockGetSessionActorBinding.mockResolvedValue(null)
})

describe('POST /webhook/stripe/:tenant — endpoint canónico', () => {
  const tenantWithStripeRefs = () =>
    makeTenant({
      payment: {
        enabled: true,
        provider: 'stripe',
        currency: 'EUR',
        mandatory: true,
        expiryMinutes: 30,
        stripe: {
          secretKeyEnv: 'STRIPE_PAYMENT_WEBHOOK_ROUTE_TEST_SECRET_KEY',
          webhookSecretEnv: 'STRIPE_PAYMENT_WEBHOOK_ROUTE_TEST_WEBHOOK_SECRET',
        },
      } as TenantConfig['payment'],
    })

  it('encaminha raw body e configuração do tenant sem expor credenciais', async () => {
    const rawPayload = '{ "type" : "checkout.session.completed", "data" : { "object" : {} } }\n'
    mockGetTenant.mockResolvedValueOnce(ok(tenantWithStripeRefs()))

    const res = await request(app)
      .post(CANONICAL_WEBHOOK_URL)
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1730000000,v1=tenant_signature')
      .send(rawPayload)

    expect(res.status).toBe(200)
    const [tenant, paymentConfig, rawBody, headers] = mockHandleWebhook.mock.calls[0] as [
      string,
      TenantConfig['payment'],
      Buffer,
      Record<string, string>,
    ]
    expect(tenant).toBe(TENANT)
    expect(paymentConfig?.stripe?.webhookSecretEnv).toBe(
      'STRIPE_PAYMENT_WEBHOOK_ROUTE_TEST_WEBHOOK_SECRET',
    )
    expect(rawBody.toString('utf8')).toBe(rawPayload)
    expect(headers['stripe-signature']).toBe('t=1730000000,v1=tenant_signature')
    expect(JSON.stringify(mockHandleWebhook.mock.calls[0])).not.toContain('whsec_')
  })

  it('rejeita assinatura inválida sem aceitar o evento', async () => {
    mockGetTenant.mockResolvedValueOnce(ok(tenantWithStripeRefs()))
    mockHandleWebhook.mockRejectedValueOnce(new StripeSignatureError())

    const res = await request(app)
      .post(CANONICAL_WEBHOOK_URL)
      .set('Content-Type', 'application/json')
      .send('{"type":"checkout.session.completed"}')

    expect(res.status).toBe(400)
    expect(mockHandleWebhook).toHaveBeenCalled()
    expect((mockHandleWebhook.mock.calls[0]?.[2] as Buffer).toString()).toBe(
      '{"type":"checkout.session.completed"}',
    )
  })

  it('não aceita uma configuração sem referências de credenciais tenant-specific', async () => {
    mockGetTenant.mockResolvedValueOnce(ok(makeTenant()))
    mockHandleWebhook.mockRejectedValueOnce(new StripeConfigurationError())

    const res = await request(app)
      .post(CANONICAL_WEBHOOK_URL)
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1,v1=signature')
      .send('{"type":"checkout.session.completed"}')

    expect(res.status).not.toBe(200)
    expect(mockHandleWebhook).toHaveBeenCalled()
  })

  it('responde 503 quando a assinatura é válida mas o pagamento ainda não foi persistido', async () => {
    mockGetTenant.mockResolvedValueOnce(ok(tenantWithStripeRefs()))
    mockHandleWebhook.mockRejectedValueOnce(new PaymentWebhookPaymentNotFoundError())

    const res = await request(app)
      .post(CANONICAL_WEBHOOK_URL)
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1,v1=valid')
      .send('{"type":"checkout.session.completed"}')

    expect(res.status).toBe(503)
    expect(mockHandleWebhook).toHaveBeenCalledOnce()
  })

  it('falha fechado quando a configuração do tenant não está disponível', async () => {
    mockGetTenant.mockResolvedValueOnce(err({ code: 'TENANT_NOT_FOUND' }))

    const res = await request(app)
      .post(CANONICAL_WEBHOOK_URL)
      .set('Content-Type', 'application/json')
      .send('{}')

    expect(res.status).toBe(503)
    expect(mockHandleWebhook).not.toHaveBeenCalled()
  })
})

describe('POST /payments/:tenant/webhook/:provider — rota antiga retirada', () => {
  it('responde 410 e não encaminha payload sem validação para o serviço', async () => {
    const res = await request(app)
      .post(WEBHOOK_URL)
      .set('Content-Type', 'application/json')
      .send('{"type":"checkout.session.completed"}')

    expect(res.status).toBe(410)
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

  it('POST /payments/:tenant/webhook/:provider está retirado e nunca processa eventos', async () => {
    const res = await request(app)
      .post(WEBHOOK_URL)
      .set('stripe-signature', 't=1,v1=valid')
      .send('{}')

    expect(res.status).toBe(410)
    expect(mockHandleWebhook).not.toHaveBeenCalled()
  })
})

describe('GET /payments/:tenant/status/:appointmentId', () => {
  const statusUrl = `/payments/${TENANT}/status/appt_status?sessionId=11111111-1111-4111-8111-111111111111`

  it('returns 401 with no-store and no ETag before authentication', async () => {
    mockGetTenant.mockResolvedValueOnce(ok({ ...makeTenant(), secretHash: 'test-only-hash' }))

    const res = await request(app).get(statusUrl)

    expect(res.status).toBe(401)
    expect(res.headers['cache-control']).toContain('no-store')
    expect(res.headers.etag).toBeUndefined()
  })

  it('returns a safe paid status bound to the originating session', async () => {
    mockGetAppointmentById.mockResolvedValueOnce({
      proposalSessionId: '11111111-1111-4111-8111-111111111111',
      proposalActorKey: 'web:actor-1',
      status: 'active',
      date: '2026-12-24',
      time: '10:30',
      paciente: 'Should not be returned',
      telefone: '+351900000000',
      offerSnapshot: {
        professionalName: 'Dra. Teste',
        serviceName: 'Consulta',
        unitName: 'Unidade Central',
      },
    })
    mockGetSessionActorBinding.mockResolvedValueOnce({ actorKey: 'web:actor-1' })
    mockFindPaymentByAppointment.mockResolvedValueOnce({
      status: 'paid',
      humanFollowUpRequired: false,
      providerRef: 'cs_test_redacted',
    })

    const res = await request(app).get(statusUrl)

    expect(res.status).toBe(200)
    expect(res.headers['cache-control']).toContain('no-store')
    expect(res.headers.etag).toBeUndefined()
    expect(res.body).toEqual({
      status: 'paid',
      appointment: {
        date: '2026-12-24',
        time: '10:30',
        professional: 'Dra. Teste',
        service: 'Consulta',
        unit: 'Unidade Central',
      },
    })
    expect(JSON.stringify(res.body)).not.toContain('Should not be returned')
    expect(JSON.stringify(res.body)).not.toContain('+351')
  })

  it('does not disclose status when the session binding does not match', async () => {
    mockGetAppointmentById.mockResolvedValueOnce({
      proposalSessionId: '11111111-1111-4111-8111-111111111111',
      proposalActorKey: 'web:owner',
      status: 'active',
    })
    mockGetSessionActorBinding.mockResolvedValueOnce({ actorKey: 'web:other' })

    const res = await request(app).get(statusUrl)

    expect(res.status).toBe(404)
    expect(mockFindPaymentByAppointment).not.toHaveBeenCalled()
  })

  it('maps a paid appointment requiring human reconciliation without claiming confirmation', async () => {
    mockGetAppointmentById.mockResolvedValueOnce({
      proposalSessionId: '11111111-1111-4111-8111-111111111111',
      proposalActorKey: 'web:actor-1',
      status: 'active',
    })
    mockGetSessionActorBinding.mockResolvedValueOnce({ actorKey: 'web:actor-1' })
    mockFindPaymentByAppointment.mockResolvedValueOnce({ status: 'paid', humanFollowUpRequired: true })

    const res = await request(app).get(statusUrl)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'reconciliation_required' })
  })
})

// ── cancel-booking endpoint ───────────────────────────────────────────────────

describe('POST /payments/:tenant/:appointmentId/cancel-booking', () => {
  it('400 — rejeita cancelamento sem token de cancelamento assinado', async () => {
    const res = await request(app)
      .post(`/payments/${TENANT}/webhook/appt_001/cancel`)
      .send({})

    expect(res.status).toBe(400)
    expect(mockCancelBooking).not.toHaveBeenCalled()
  })

  it('200 — aceita token válido e cancela a reserva pendente', async () => {
    const res = await request(app)
      .post(`/payments/${TENANT}/webhook/appt_001/cancel`)
      .send({ token: 'signed-cancel-token-fixture' })

    expect(res.status).toBe(200)
    expect(mockVerifyCancelToken).toHaveBeenCalledWith(
      'signed-cancel-token-fixture',
      TENANT,
      'appt_001',
    )
    expect(mockCancelBooking).toHaveBeenCalledWith(TENANT, 'appt_001')
  })
})
