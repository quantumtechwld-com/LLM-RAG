/**
 * Payment cycle integration test — Passo 3 do Protocolo de Auditoria Pré-Implementação.
 *
 * Cobre o ciclo completo: reservar_consulta → pending_payment → webhook → active → refund.
 * Usa MongoDB in-memory real (global-setup/setup.ts). O adapter de pagamento é um stub
 * controlável — sem chamadas reais à API Stripe.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { AppointmentModel } from '@models/appointment.model'
import { PaymentModel } from '@models/payment.model'
import { OperationalCatalogModel } from '@models/operational-catalog.model'
import { agendaTool } from '../../src/tools/agenda.tool'
import {
  handleWebhook,
  refundPayment,
  expireStalePayments,
  cancelPendingPaymentBooking,
} from '../../src/services/payment/payment.service'
import type { TenantConfig, TenantPaymentConfig } from '@shared/types'
import type { ToolCall } from '@shared/types'
import type { PaymentCheckoutResult, PaymentWebhookEvent } from '../../src/services/payment/provider.interface'

// Stub adapter — hoisted so vi.mock can reference them
const mockCreateCheckout = vi.hoisted(() => vi.fn())
const mockVerifySignature = vi.hoisted(() => vi.fn())
const mockParseWebhookEvent = vi.hoisted(() => vi.fn())
const mockRefund = vi.hoisted(() => vi.fn())
const mockSendSmsConfirmation = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock('../../src/services/payment/registry', () => ({
  getPaymentProvider: vi.fn().mockReturnValue({
    name: 'stub',
    createCheckout: mockCreateCheckout,
    verifyWebhookSignature: mockVerifySignature,
    parseWebhookEvent: mockParseWebhookEvent,
    refund: mockRefund,
  }),
}))

vi.mock('../../src/services/notification.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/notification.service')>()
  return { ...actual, sendManualAppointmentConfirmation: mockSendSmsConfirmation }
})

// env mock — payment.service usa NODE_ENV, PORT e STRIPE_WEBHOOK_SECRET
const mockEnv = vi.hoisted(() => ({
  OTP_ENABLED: false,
  NOTIFICATIONS_ENABLED: false,
  STRIPE_SECRET_KEY: '',
  STRIPE_WEBHOOK_SECRET: 'test-whsec',
  NODE_ENV: 'test' as const,
  PORT: 3001,
  HOST: '127.0.0.1',
  MONGODB_URI: '',
  OPENAI_API_KEY: '',
  OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
  OPENAI_CHAT_MODEL: 'gpt-4o-mini',
  CORS_ORIGIN: 'http://localhost:5173',
  CONFIGS_DIR: './configs',
  TWILIO_ACCOUNT_SID: '',
  TWILIO_AUTH_TOKEN: '',
  TWILIO_SMS_FROM: '',
  TWILIO_VERIFY_SERVICE_SID: '',
  RESEND_API_KEY: '',
  EMAIL_FROM: '',
  REMINDER_CRON: '0 18 * * *',
  MONGODB_VECTOR_INDEX: '',
  JWT_ACCESS_SECRET: 'test-secret-access',
  JWT_REFRESH_SECRET: 'test-secret-refresh',
  JWT_ACCESS_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '7d',
  BRAPI_TOKEN: '',
  TWELVE_DATA_API_KEY: '',
  FMP_API_KEY: '',
  LOCAL_SMOKE_ENV_TOKEN: '',
}))

vi.mock('../../src/env', () => ({ env: mockEnv }))

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TENANT = 'payment-cycle-test'
const BOOKING_DATE = '2026-09-01' // Tuesday — valid weekday slot
const BOOKING_TIME = '09:00'
const PROVIDER_REF = 'cs_test_stub_001'
const CHECKOUT_URL = 'https://checkout.stripe.com/pay/cs_test_stub_001'

const paymentConfig: TenantPaymentConfig = {
  enabled: true,
  mandatory: true,
  provider: 'stub',
  currency: 'EUR',
  methods: ['card'],
  expiryMinutes: 30,
  refund: { autoSupported: true },
}

const tenantConfigWithPayment: TenantConfig = {
  slug: TENANT,
  persona: { name: 'Agente Teste', systemPrompt: 'Assistente de teste' },
  llm: { model: 'gpt-4o-mini', temperature: 0.3, maxTokens: 1000 },
  rag: { topK: 5, namespace: TENANT },
  ui: { logo: '', primaryColor: '#0d7188', displayName: 'Teste' },
  payment: paymentConfig,
}

const tenantConfigNoPayment: TenantConfig = {
  ...tenantConfigWithPayment,
  payment: undefined,
}

function call(fn: string, args: Record<string, unknown> = {}, cfg: TenantConfig = tenantConfigWithPayment): ToolCall {
  return { function: fn, arguments: args, tenantSlug: TENANT, tenantConfig: cfg }
}

const OFFER_ARGS = {
  paciente: 'Teste Pagamento',
  telefone: '+351900000099',
  data: BOOKING_DATE,
  hora: BOOKING_TIME,
  unitId: 'uc-pay',
  specialtyId: 'dermatology',
  professionalId: 'dr-pay',
  serviceId: 'first-consultation',
}

async function seedCatalog(): Promise<void> {
  await OperationalCatalogModel.create({
    tenantSlug: TENANT,
    units: [{ id: 'uc-pay', name: 'Unidade Pay', active: true }],
    specialties: [{ id: 'dermatology', name: 'Dermatologia', active: true }],
    professionals: [{ id: 'dr-pay', name: 'Dr. Pay', specialtyId: 'dermatology', unitIds: ['uc-pay'], active: true }],
    services: [{ id: 'first-consultation', name: 'Primeira Consulta', active: true }],
    offers: [{
      id: 'uc-pay-derm-drpay-first',
      unitId: 'uc-pay',
      specialtyId: 'dermatology',
      professionalId: 'dr-pay',
      serviceId: 'first-consultation',
      priceCents: 5000,
      eligibilityRequired: false,
      returnEligibilityRole: 'none',
      active: true,
    }],
    insuranceCoverages: [],
  })
}

beforeEach(async () => {
  await Promise.all([
    AppointmentModel.deleteMany({ tenantSlug: TENANT }),
    PaymentModel.deleteMany({ tenantSlug: TENANT }),
    OperationalCatalogModel.deleteMany({ tenantSlug: TENANT }),
  ])
  await seedCatalog()

  // Default stub behaviour — overridden per test when needed
  mockCreateCheckout.mockResolvedValue({
    providerRef: PROVIDER_REF,
    checkoutUrl: CHECKOUT_URL,
    expiresAt: new Date(Date.now() + 30 * 60 * 1000),
  } satisfies PaymentCheckoutResult)
  mockVerifySignature.mockReturnValue(true)
  mockRefund.mockResolvedValue({ providerRefundRef: 're_stub_001', status: 'refunded' })
})

afterEach(() => {
  vi.clearAllMocks()
})

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('reservar_consulta com pagamento obrigatório', () => {
  it('cria appointment em pending_payment e devolve URL curto de checkout', async () => {
    const result = await agendaTool.handler(call('reservar_consulta', OFFER_ARGS)) as Record<string, unknown>

    expect(result['sucesso']).toBe(true)
    expect(result['status']).toBe('pending_payment')
    // URL exibida ao utilizador é o redirect curto (/payments/:tenant/checkout/:shortCode)
    const checkoutUrl = (result['pagamento'] as Record<string, unknown>)['checkoutUrl'] as string
    expect(checkoutUrl).toContain(`/payments/${TENANT}/checkout/`)
    expect(checkoutUrl).not.toContain('checkout.stripe.com') // URL do Stripe não exposto

    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(appt?.status).toBe('pending_payment')

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('pending')
    expect(payment?.providerRef).toBe(PROVIDER_REF)
    expect(payment?.amountCents).toBe(5000)
  })

  it('cancela o appointment se createCheckout falhar', async () => {
    mockCreateCheckout.mockRejectedValueOnce(new Error('Stripe unavailable'))

    const result = await agendaTool.handler(call('reservar_consulta', OFFER_ARGS)) as Record<string, unknown>

    expect(result['error']).toBe('PAYMENT_UNAVAILABLE')

    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(appt?.status).toBe('cancelled')
  })
})

describe('handleWebhook — confirmação de pagamento', () => {
  let appointmentId: string

  beforeEach(async () => {
    await agendaTool.handler(call('reservar_consulta', OFFER_ARGS))
    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    appointmentId = appt!._id.toString()
  })

  it('paid → appointment active, payment paid', async () => {
    mockParseWebhookEvent.mockReturnValue({
      providerRef: PROVIDER_REF,
      status: 'paid',
      rawPayload: {},
    } satisfies PaymentWebhookEvent)

    await handleWebhook(TENANT, 'stub', Buffer.from('body'), {})

    const appt = await AppointmentModel.findById(appointmentId).lean()
    expect(appt?.status).toBe('active')

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('paid')
    expect(payment?.paidAt).toBeDefined()
  })

  it('paid → SMS de confirmação enviado ao paciente (fire-and-forget)', async () => {
    mockParseWebhookEvent.mockReturnValue({ providerRef: PROVIDER_REF, status: 'paid', rawPayload: {} })
    mockSendSmsConfirmation.mockClear()

    await handleWebhook(TENANT, 'stub', Buffer.from('body'), {})
    // fire-and-forget: aguardar micro-tick para a promise resolver
    await new Promise((r) => setTimeout(r, 50))

    expect(mockSendSmsConfirmation).toHaveBeenCalledOnce()
    const callArgs = mockSendSmsConfirmation.mock.calls[0]?.[0] as Record<string, unknown>
    expect(callArgs['tenantSlug']).toBe(TENANT)
    expect(callArgs['paciente']).toBe('Teste Pagamento')
  })

  it('paid → idempotente (segunda chamada não muda estado)', async () => {
    mockParseWebhookEvent.mockReturnValue({ providerRef: PROVIDER_REF, status: 'paid', rawPayload: {} })

    await handleWebhook(TENANT, 'stub', Buffer.from('body'), {})
    await handleWebhook(TENANT, 'stub', Buffer.from('body'), {})

    const appt = await AppointmentModel.findById(appointmentId).lean()
    expect(appt?.status).toBe('active')
  })

  it('failed → appointment cancelled, payment failed', async () => {
    mockParseWebhookEvent.mockReturnValue({ providerRef: PROVIDER_REF, status: 'failed', rawPayload: {} })

    await handleWebhook(TENANT, 'stub', Buffer.from('body'), {})

    const appt = await AppointmentModel.findById(appointmentId).lean()
    expect(appt?.status).toBe('cancelled')

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('failed')
  })

  it('expired → appointment cancelled, payment expired', async () => {
    mockParseWebhookEvent.mockReturnValue({ providerRef: PROVIDER_REF, status: 'expired', rawPayload: {} })

    await handleWebhook(TENANT, 'stub', Buffer.from('body'), {})

    const appt = await AppointmentModel.findById(appointmentId).lean()
    expect(appt?.status).toBe('cancelled')

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('expired')
  })

  it('assinatura inválida → lança erro, appointment permanece pending_payment', async () => {
    mockVerifySignature.mockReturnValue(false)

    await expect(handleWebhook(TENANT, 'stub', Buffer.from('body'), {})).rejects.toThrow('Invalid webhook signature')

    const appt = await AppointmentModel.findById(appointmentId).lean()
    expect(appt?.status).toBe('pending_payment')
  })
})

describe('refundPayment', () => {
  it('reembolsa um pagamento paid com sucesso', async () => {
    await agendaTool.handler(call('reservar_consulta', OFFER_ARGS))
    mockParseWebhookEvent.mockReturnValue({ providerRef: PROVIDER_REF, status: 'paid', rawPayload: {} })
    await handleWebhook(TENANT, 'stub', Buffer.from('body'), {})

    const result = await refundPayment(TENANT, PROVIDER_REF, 5000, 'Teste reembolso', 'admin-test')

    expect(result.status).toBe('refunded')

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('refunded')
    expect(payment?.refundedAmountCents).toBe(5000)
    expect(payment?.refundedBy).toBe('admin-test')
    expect(payment?.providerRefundRef).toBe('re_stub_001')
  })

  it('falha se payment não está paid', async () => {
    await agendaTool.handler(call('reservar_consulta', OFFER_ARGS))

    await expect(refundPayment(TENANT, PROVIDER_REF, 5000, 'Teste', 'admin')).rejects.toThrow('not in a paid state')
  })
})

describe('expireStalePayments', () => {
  it('cancela appointments cujo prazo de pagamento expirou', async () => {
    await agendaTool.handler(call('reservar_consulta', OFFER_ARGS))

    // Force expiry by setting expiresAt to the past
    await PaymentModel.updateOne({ tenantSlug: TENANT }, { $set: { expiresAt: new Date(0) } })

    await expireStalePayments()

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('expired')

    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(appt?.status).toBe('cancelled')
  })
})

describe('cancelar_consulta com pagamento', () => {
  it('permite cancelar consulta pending_payment — pagamento não foi feito', async () => {
    await agendaTool.handler(call('reservar_consulta', OFFER_ARGS))

    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    const result = await agendaTool.handler(call('cancelar_consulta', { consultaId: appt!.shortCode })) as Record<string, unknown>

    expect(result['sucesso']).toBe(true)
    expect(String(result['mensagem'])).toContain('pagamento não foi processado')

    const updated = await AppointmentModel.findById(appt!._id).lean()
    expect(updated?.status).toBe('cancelled')

    // GAP-07: payment record must also be cancelled
    await vi.waitFor(async () => {
      const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
      expect(payment?.status).toBe('cancelled')
    })
  })

  it('bloqueia cancelamento de consulta active quando tenant tem pagamento', async () => {
    await agendaTool.handler(call('reservar_consulta', OFFER_ARGS))
    mockParseWebhookEvent.mockReturnValue({ providerRef: PROVIDER_REF, status: 'paid', rawPayload: {} })
    await handleWebhook(TENANT, 'stub', Buffer.from('body'), {})

    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    const result = await agendaTool.handler(call('cancelar_consulta', { consultaId: appt!.shortCode })) as Record<string, unknown>

    expect(result['error']).toBe('PAYMENT_CONFIRMED')
    expect(String(result['mensagem'])).toContain('contacte')

    const updated = await AppointmentModel.findById(appt!._id).lean()
    expect(updated?.status).toBe('active') // deve permanecer active
  })

  it('permite cancelar consulta active quando tenant NÃO tem pagamento', async () => {
    // First book without payment config
    await agendaTool.handler(call('reservar_consulta', OFFER_ARGS, tenantConfigNoPayment))

    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(appt?.status).toBe('active')

    const result = await agendaTool.handler(call('cancelar_consulta', { consultaId: appt!.shortCode }, tenantConfigNoPayment)) as Record<string, unknown>
    expect(result['sucesso']).toBe(true)

    const updated = await AppointmentModel.findById(appt!._id).lean()
    expect(updated?.status).toBe('cancelled')
  })
})

describe('cancelPendingPaymentBooking — libertação imediata ao cancelar no Stripe', () => {
  it('cancela pagamento E appointment imediatamente — slot fica disponível', async () => {
    await agendaTool.handler(call('reservar_consulta', OFFER_ARGS))
    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(appt?.status).toBe('pending_payment')

    await cancelPendingPaymentBooking(TENANT, appt!._id.toString())

    const updated = await AppointmentModel.findById(appt!._id).lean()
    expect(updated?.status).toBe('cancelled')

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('cancelled')
  })

  it('idempotente — segunda chamada não falha se já cancelado', async () => {
    await agendaTool.handler(call('reservar_consulta', OFFER_ARGS))
    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()

    await cancelPendingPaymentBooking(TENANT, appt!._id.toString())
    await expect(cancelPendingPaymentBooking(TENANT, appt!._id.toString())).resolves.toBeUndefined()
  })

  it('não afecta appointment já pago (paid)', async () => {
    await agendaTool.handler(call('reservar_consulta', OFFER_ARGS))
    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()

    // Simular pagamento via webhook
    mockParseWebhookEvent.mockReturnValue({ providerRef: PROVIDER_REF, status: 'paid', rawPayload: {} })
    mockVerifySignature.mockReturnValue(true)
    await handleWebhook(TENANT, 'stub', Buffer.from('body'), {})

    await cancelPendingPaymentBooking(TENANT, appt!._id.toString())

    const updated = await AppointmentModel.findById(appt!._id).lean()
    expect(updated?.status).toBe('active') // deve permanecer active
  })
})
