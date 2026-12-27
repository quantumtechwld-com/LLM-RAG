/**
 * Payment cycle integration test — Passo 3 do Protocolo de Auditoria Pré-Implementação.
 *
 * Cobre o ciclo completo: reservar_consulta → pending_payment → webhook → active → refund.
 * Usa MongoDB in-memory real (global-setup/setup.ts). O adapter de pagamento é um stub
 * controlável — sem chamadas reais à API Stripe.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createHash } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { AppointmentModel } from '@models/appointment.model'
import { PaymentModel } from '@models/payment.model'
import { AuditLogModel } from '@models/audit-log.model'
import { OperationalCatalogModel } from '@models/operational-catalog.model'
import { AppointmentProposalModel } from '@models/appointment-proposal.model'
import { OtpSessionVerificationModel } from '@models/otp-session-verification.model'
import { SessionModel } from '@models/session.model'
import { ReturnGrantModel } from '@models/return-grant.model'
import { cancelAppointment } from '@repositories/appointment.repository'
import { agendaTool } from '../../src/tools/agenda.tool'
import { Types } from 'mongoose'
import {
  handleWebhook,
  refundPayment,
  expireStalePayments,
  cancelPendingPaymentBooking,
} from '../../src/services/payment/payment.service'
import type { TenantConfig, TenantPaymentConfig } from '@shared/types'
import type { ToolCall } from '@shared/types'
import type { PaymentCheckoutResult, PaymentWebhookEvent } from '../../src/services/payment/provider.interface'
import { StripeSignatureError } from '../../src/services/payment/stripe.adapter'
import { PaymentWebhookPaymentNotFoundError } from '../../src/services/payment/payment.errors'

// Stub adapter — hoisted so vi.mock can reference them
const mockCreateCheckout = vi.hoisted(() => vi.fn())
const mockParseWebhookEvent = vi.hoisted(() => vi.fn())
const mockRefund = vi.hoisted(() => vi.fn())
const mockExpireCheckout = vi.hoisted(() => vi.fn())
const mockSendSmsConfirmation = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const mockSendPaymentLinkSms = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const mockSendWhatsAppMessage = vi.hoisted(() => vi.fn().mockResolvedValue({ messageSids: ['SM-fixture'] }))

vi.mock('../../src/services/payment/registry', () => ({
  getPaymentProvider: vi.fn().mockReturnValue({
    name: 'stub',
    createCheckout: mockCreateCheckout,
    expireCheckout: mockExpireCheckout,
    parseWebhookEvent: mockParseWebhookEvent,
    refund: mockRefund,
  }),
}))

vi.mock('../../src/services/notification.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/notification.service')>()
  return {
    ...actual,
    sendManualAppointmentConfirmation: mockSendSmsConfirmation,
    sendPaymentLinkSms: mockSendPaymentLinkSms,
  }
})

vi.mock('../../src/services/whatsapp-outbound.service', () => ({
  sendTenantWhatsAppMessage: mockSendWhatsAppMessage,
}))

// env mock — payment.service usa NODE_ENV, PORT e STRIPE_WEBHOOK_SECRET
const mockEnv = vi.hoisted(() => ({
  OTP_ENABLED: false,
  NOTIFICATIONS_ENABLED: false,
  STRIPE_SECRET_KEY: 'sk_test_global_fallback_fixture',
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
  WHATSAPP_ENABLED: false,
}))

vi.mock('../../src/env', () => ({ env: mockEnv }))

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TENANT = 'payment-cycle-test'
const BOOKING_DATE = '2026-09-01' // Tuesday — valid weekday slot
const BOOKING_TIME = '09:00'
const PROVIDER_REF = 'cs_test_stub_001'
const CHECKOUT_URL = 'https://checkout.stripe.com/pay/cs_test_stub_001'
const SESSION_ID = 'payment-cycle-session'
const ACTOR_KEY = 'patient:payment-cycle-test'
let webhookAppointmentId = ''

const paymentConfig: TenantPaymentConfig = {
  enabled: true,
  mandatory: true,
  provider: 'stripe',
  currency: 'EUR',
  methods: ['card'],
  expiryMinutes: 30,
  refund: { autoSupported: true },
  stripe: {
    amountIncludesIof: 'never',
    secretKeyEnv: 'STRIPE_PAYMENT_CYCLE_TEST_SECRET_KEY',
    webhookSecretEnv: 'STRIPE_PAYMENT_CYCLE_TEST_WEBHOOK_SECRET',
  } as TenantPaymentConfig['stripe'],
}

const tenantConfigWithPayment: TenantConfig = {
  slug: TENANT,
  timezone: 'Europe/Lisbon',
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
  return {
    function: fn,
    arguments: args,
    tenantSlug: TENANT,
    tenantConfig: cfg,
    sessionId: SESSION_ID,
    actorKey: ACTOR_KEY,
    channel: 'web',
  }
}

async function confirmProposal(proposalId: string, cfg: TenantConfig = tenantConfigWithPayment): Promise<unknown> {
  return agendaTool.handler({
    ...call('confirmar_proposta_consulta', { propostaId: proposalId, confirmacao: 'sim' }, cfg),
    userTurnText: 'sim',
    pendingProposalIdAtTurnStart: proposalId,
  })
}

async function reserveAndConfirm(
  args: Record<string, unknown> = OFFER_ARGS,
  cfg: TenantConfig = tenantConfigWithPayment,
): Promise<unknown> {
  const pending = await agendaTool.handler(call('reservar_consulta', args, cfg))
  if (!pending || typeof pending !== 'object') return pending
  const proposalId = (pending as { propostaId?: unknown }).propostaId
  if (typeof proposalId !== 'string') return pending
  const confirmed = await confirmProposal(proposalId, cfg)
  const appointment = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
  webhookAppointmentId = appointment?._id.toString() ?? ''
  return confirmed
}

function makeWebhookEvent(overrides: Partial<PaymentWebhookEvent> = {}): PaymentWebhookEvent {
  return {
    providerRef: PROVIDER_REF,
    status: 'paid',
    eventId: 'evt_payment_cycle_fixture',
    eventType: 'checkout.session.completed',
    tenantSlug: TENANT,
    appointmentId: webhookAppointmentId,
    amountCents: 5000,
    currency: 'EUR',
    rawPayload: {},
    ...overrides,
  }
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

async function seedVerifiedSessionPhone(): Promise<void> {
  await OtpSessionVerificationModel.create({
    tenantSlug: TENANT,
    sessionKey: createHash('sha256').update(SESSION_ID).digest('hex'),
    normalizedPhone: '351900000099',
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  })
}

beforeEach(async () => {
  webhookAppointmentId = ''
  mockEnv.WHATSAPP_ENABLED = false
  vi.stubEnv('STRIPE_PAYMENT_CYCLE_TEST_SECRET_KEY', 'sk_test_payment_cycle_fixture')
  vi.stubEnv('STRIPE_PAYMENT_CYCLE_TEST_WEBHOOK_SECRET', 'whsec_payment_cycle_fixture')
  await Promise.all([
    AppointmentModel.deleteMany({ tenantSlug: TENANT }),
    PaymentModel.deleteMany({ tenantSlug: TENANT }),
    PaymentModel.deleteMany({ tenantSlug: 'other-payment-tenant' }),
    AuditLogModel.deleteMany({ tenant: TENANT }),
    AppointmentProposalModel.deleteMany({ tenantSlug: TENANT }),
    OtpSessionVerificationModel.deleteMany({ tenantSlug: TENANT }),
    SessionModel.deleteMany({ tenantSlug: TENANT }),
    ReturnGrantModel.deleteMany({ tenantSlug: TENANT }),
    OperationalCatalogModel.deleteMany({ tenantSlug: TENANT }),
  ])
  await seedCatalog()
  await SessionModel.create({
    sessionId: SESSION_ID,
    tenantSlug: TENANT,
    actorKey: ACTOR_KEY,
    channel: 'web',
    consentGiven: true,
    consentAt: new Date(),
    messages: [],
  })

  // Default stub behaviour — overridden per test when needed
  mockCreateCheckout.mockResolvedValue({
    providerRef: PROVIDER_REF,
    checkoutUrl: CHECKOUT_URL,
    expiresAt: new Date(Date.now() + 30 * 60 * 1000),
  } satisfies PaymentCheckoutResult)
  mockExpireCheckout.mockReset().mockResolvedValue('expired')
  mockRefund.mockResolvedValue({ providerRefundRef: 're_stub_001', status: 'refunded' })
  mockSendPaymentLinkSms.mockReset().mockResolvedValue(undefined)
  mockSendWhatsAppMessage.mockReset().mockResolvedValue({ messageSids: ['SM-fixture'] })
})

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
})

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('reservar_consulta com pagamento obrigatório', () => {
  it('assina cancelToken por toda a janela de checkout e restringe tenant/appointment/audience', async () => {
    const longWindowConfig: TenantConfig = {
      ...tenantConfigWithPayment,
      payment: { ...paymentConfig, expiryMinutes: 90 },
    }
    await reserveAndConfirm(OFFER_ARGS, longWindowConfig)

    const checkoutRequest = mockCreateCheckout.mock.calls[0]?.[0] as PaymentCheckoutRequest
    const cancelUrl = new URL(checkoutRequest.cancelUrl)
    const cancelToken = cancelUrl.searchParams.get('cancelToken')
    expect(cancelToken).toBeTruthy()
    if (!cancelToken) throw new Error('Expected signed cancel token')

    const claims = jwt.verify(cancelToken, mockEnv.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      audience: 'payment-cancel',
    }) as jwt.JwtPayload & { tenantSlug: string; appointmentId: string }
    expect(claims.tenantSlug).toBe(TENANT)
    expect(claims.appointmentId).toBe(webhookAppointmentId)
    expect(claims.exp! - claims.iat!).toBe(90 * 60)
  })
  it('cria apenas proposta antes da confirmação e depois devolve dados do checkout', async () => {
    const pending = await agendaTool.handler(call('reservar_consulta', OFFER_ARGS)) as Record<string, unknown>
    expect(pending['propostaId']).toEqual(expect.any(String))
    expect(await AppointmentModel.countDocuments({ tenantSlug: TENANT })).toBe(0)
    expect(await PaymentModel.countDocuments({ tenantSlug: TENANT })).toBe(0)

    const result = await confirmProposal(pending['propostaId'] as string) as Record<string, unknown>
    expect(result['sucesso']).toBe(true)
    expect(result['confirmado']).toBe(true)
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
    expect(mockCreateCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ stripeSecretKey: 'sk_test_payment_cycle_fixture' }),
    )
    expect(JSON.stringify(result)).not.toContain('sk_test_payment_cycle_fixture')
    expect(JSON.stringify(result)).not.toContain('whsec_payment_cycle_fixture')
    const proposalId = pending['propostaId'] as string
    // Simulate process death after the provider/payment DB write but before proposal finalization.
    await AppointmentProposalModel.updateOne(
      { tenantSlug: TENANT, proposalId },
      {
        $set: { status: 'confirming', active: true, claimExpiresAt: new Date(0) },
        $unset: {
          claimToken: '',
          appointmentId: '',
          shortCode: '',
          appointmentStatus: '',
          checkoutUrl: '',
          paymentInstructions: '',
          paymentExpiryMinutes: '',
        },
      },
    )
    const retry = await confirmProposal(proposalId) as Record<string, unknown>
    expect(retry['confirmado']).toBe(true)
    expect((retry['pagamento'] as Record<string, unknown>)['checkoutUrl']).toBe(checkoutUrl)
    expect(mockCreateCheckout).toHaveBeenCalledOnce()
  })

  it('mantém checkout e slot após falha do SMS e retry reflete pagamento liquidado pelo webhook', async () => {
    await seedVerifiedSessionPhone()
    mockSendPaymentLinkSms.mockRejectedValueOnce(new Error('SMS provider unavailable'))

    const pending = await agendaTool.handler(call('reservar_consulta', OFFER_ARGS)) as Record<string, unknown>
    const proposalId = pending['propostaId']
    if (typeof proposalId !== 'string') throw new Error('Expected booking proposal')

    const confirmed = await confirmProposal(proposalId) as Record<string, unknown>
    expect(confirmed['confirmado']).toBe(true)
    expect(confirmed['status']).toBe('pending_payment')
    expect(mockSendPaymentLinkSms).toHaveBeenCalledOnce()
    expect((await AppointmentModel.findOne({ tenantSlug: TENANT }).lean())?.status).toBe('pending_payment')
    expect((await PaymentModel.findOne({ tenantSlug: TENANT }).lean())?.status).toBe('pending')
    expect((await AppointmentProposalModel.findOne({ tenantSlug: TENANT, proposalId }).lean())?.status).toBe(
      'confirmed',
    )

    webhookAppointmentId = (await AppointmentModel.findOne({ tenantSlug: TENANT }).lean())!._id.toString()
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent())
    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})
    expect((await AppointmentModel.findOne({ tenantSlug: TENANT }).lean())?.status).toBe('active')
    expect((await PaymentModel.findOne({ tenantSlug: TENANT }).lean())?.status).toBe('paid')

    const retry = await confirmProposal(proposalId) as Record<string, unknown>
    expect(retry['confirmado']).toBe(true)
    expect(retry['status']).not.toBe('pending_payment')
    expect(retry['checkoutUrl']).toBeUndefined()
    expect(retry['pagamento']).toBeUndefined()
    expect(retry['mensagem']).toContain('Consulta confirmada')
  })

  describe('retorno gratuito elegível com pagamento obrigatório no tenant', () => {
    it('cria retorno gratuito activo, consome a grant uma vez e não inicia pagamento', async () => {
      await OtpSessionVerificationModel.create({
        tenantSlug: TENANT,
        sessionKey: createHash('sha256').update(SESSION_ID).digest('hex'),
        normalizedPhone: '351900000099',
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      })
      await OperationalCatalogModel.updateOne(
        { tenantSlug: TENANT, 'offers.id': 'uc-pay-derm-drpay-first' },
        {
          $set: {
            'offers.$.eligibilityRequired': true,
            'offers.$.returnEligibilityRole': 'eligible_return',
          },
        },
      )
      await ReturnGrantModel.create({
        tenantSlug: TENANT,
        originAppointmentId: new Types.ObjectId(),
        normalizedPhone: '351900000099',
        professionalId: 'dr-pay',
        specialtyId: 'dermatology',
        attendedAt: new Date(`${BOOKING_DATE}T00:00:00.000Z`),
        status: 'available',
      })

      const pending = await agendaTool.handler(call('reservar_consulta', OFFER_ARGS)) as Record<string, unknown>
      const proposalId = pending['propostaId']
      expect(typeof proposalId).toBe('string')
      if (typeof proposalId !== 'string') throw new Error('Expected booking proposal')

      const confirmed = await confirmProposal(proposalId) as Record<string, unknown>
      const retry = await confirmProposal(proposalId) as Record<string, unknown>
      expect(confirmed['confirmado']).toBe(true)
      expect(retry['confirmado']).toBe(true)

      const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
      expect(appt?.status).toBe('active')
      expect(appt?.commercialSnapshot?.patientCopaymentCents).toBe(0)
      expect(await ReturnGrantModel.countDocuments({ tenantSlug: TENANT, status: 'consumed' })).toBe(1)
      expect(await PaymentModel.countDocuments({ tenantSlug: TENANT })).toBe(0)
      expect(mockCreateCheckout).not.toHaveBeenCalled()
    })
  })

  it('não confirma a proposta quando createCheckout falha e persiste falha idempotente', async () => {
    mockCreateCheckout.mockRejectedValueOnce(new Error('Stripe unavailable'))

    const pending = await agendaTool.handler(call('reservar_consulta', OFFER_ARGS)) as Record<string, unknown>
    const result = await confirmProposal(pending['propostaId'] as string) as Record<string, unknown>

    expect(result['error']).toBe('PAYMENT_UNAVAILABLE')
    expect(result['confirmado']).toBe(false)

    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(appt?.status).toBe('cancelled')
    const failedResult = await confirmProposal(pending['propostaId'] as string) as Record<string, unknown>
    expect(failedResult['error']).toBe('PAYMENT_UNAVAILABLE')
    expect(failedResult['confirmado']).toBe(false)
    expect(mockCreateCheckout).toHaveBeenCalledOnce()
  })
})

describe('handleWebhook — confirmação de pagamento', () => {
  let appointmentId: string

  beforeEach(async () => {
    await OtpSessionVerificationModel.create({
      tenantSlug: TENANT,
      sessionKey: createHash('sha256').update(SESSION_ID).digest('hex'),
      normalizedPhone: '351900000099',
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    })
    await reserveAndConfirm()
    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    appointmentId = appt!._id.toString()
  })

  it('paid → appointment active, payment paid', async () => {
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent())

    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})

    const appt = await AppointmentModel.findById(appointmentId).lean()
    expect(appt?.status).toBe('active')

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('paid')
    expect(payment?.paidAt).toBeDefined()
  })

  it('grava o método realmente usado no evento, não o primeiro método preferido', async () => {
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent({ paymentMethodType: 'pix' }))

    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.method).toBe('pix')
  })

  it('não altera um pagamento de outro tenant com o mesmo providerRef', async () => {
    await PaymentModel.create({
      tenantSlug: 'other-payment-tenant',
      appointmentId: 'other-tenant-appt',
      provider: 'stub',
      method: 'card',
      providerRef: PROVIDER_REF,
      amountCents: 5000,
      currency: 'EUR',
      status: 'pending',
    })
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent())

    await handleWebhook(TENANT, paymentConfig, Buffer.from('tenant-a-event'), {})

    expect(
      (
        await PaymentModel.findOne({
          tenantSlug: 'other-payment-tenant',
          providerRef: PROVIDER_REF,
        }).lean()
      )?.status,
    ).toBe('pending')
    expect(
      (await PaymentModel.findOne({ tenantSlug: TENANT, providerRef: PROVIDER_REF }).lean())
        ?.status,
    ).toBe('paid')
  })

  it('paid → SMS de confirmação enviado ao paciente (fire-and-forget)', async () => {
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent())
    mockSendSmsConfirmation.mockClear()

    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})
    // fire-and-forget: aguardar micro-tick para a promise resolver
    await new Promise((r) => setTimeout(r, 50))

    expect(mockSendSmsConfirmation).toHaveBeenCalledOnce()
    const callArgs = mockSendSmsConfirmation.mock.calls[0]?.[0] as Record<string, unknown>
    expect(callArgs['tenantSlug']).toBe(TENANT)
    expect(callArgs['paciente']).toBe('Teste Pagamento')
  })

  it('paid → envia confirmação no WhatsApp uma vez e persiste a confirmação na sessão', async () => {
    mockEnv.WHATSAPP_ENABLED = true
    await AppointmentModel.updateOne(
      { _id: appointmentId },
      { $set: { proposalChannel: 'whatsapp', proposalSessionId: SESSION_ID, proposalActorKey: 'whatsapp:351900000099' } },
    )
    await SessionModel.updateOne(
      { sessionId: SESSION_ID, tenantSlug: TENANT },
      { $set: { channel: 'whatsapp', actorKey: 'whatsapp:351900000099' } },
    )
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent())

    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})

    expect(mockSendWhatsAppMessage).toHaveBeenCalledOnce()
    expect(mockSendWhatsAppMessage).toHaveBeenCalledWith(
      TENANT,
      '+351900000099',
      expect.stringContaining('Pagamento confirmado!'),
    )
    const session = await SessionModel.findOne({ sessionId: SESSION_ID, tenantSlug: TENANT }).lean()
    expect(session?.messages.filter((message) => message.paymentConfirmationKey?.startsWith('payment-confirmed:'))).toHaveLength(1)
    expect((await PaymentModel.findOne({ tenantSlug: TENANT }).lean())?.confirmationNotificationStatus).toBe('sent')
  })

  it('paid → idempotente (segunda chamada não muda estado)', async () => {
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent())

    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})
    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})

    const appt = await AppointmentModel.findById(appointmentId).lean()
    expect(appt?.status).toBe('active')
  })

  it('lança erro retryable se o webhook chega antes de o pagamento ser persistido', async () => {
    await PaymentModel.deleteOne({ tenantSlug: TENANT, providerRef: PROVIDER_REF })
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent({
      eventId: 'evt_checkout_persist_race_fixture',
    }))

    await expect(
      handleWebhook(TENANT, paymentConfig, Buffer.from('checkout-persist-race'), {}),
    ).rejects.toBeInstanceOf(PaymentWebhookPaymentNotFoundError)
    const retryableAudit = await AuditLogModel.findOne({
      tenant: TENANT,
      action: 'payment_webhook_processed',
      source: 'evt_checkout_persist_race_fixture',
    }).lean()
    expect(retryableAudit?.details['outcome']).toBe('payment_not_found_retryable')
    expect((await AppointmentModel.findById(appointmentId).lean())?.status).toBe('pending_payment')
  })

  it('evento que ainda não confirma pagamento mantém consulta e pagamento pending', async () => {
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent({
      status: 'pending',
      eventId: 'evt_async_failed_cycle_fixture',
      eventType: 'checkout.session.async_payment_failed',
    }))

    await handleWebhook(TENANT, paymentConfig, Buffer.from('pending-event'), {})

    expect((await AppointmentModel.findById(appointmentId).lean())?.status).toBe('pending_payment')
    expect((await PaymentModel.findOne({ tenantSlug: TENANT }).lean())?.status).toBe('pending')
  })

  it('não reativa uma consulta cancelada antes de chegar o webhook pago', async () => {
    mockSendSmsConfirmation.mockClear()
    await cancelAppointment(appointmentId, TENANT)
    const auditCountBeforeLateEvent = await AuditLogModel.countDocuments({ tenant: TENANT })
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent())

    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})

    expect((await AppointmentModel.findById(appointmentId).lean())?.status).toBe('cancelled')
    expect((await PaymentModel.findOne({ tenantSlug: TENANT }).lean())?.status).toBe('refunded')
    expect(mockRefund).toHaveBeenCalledWith(expect.objectContaining({ providerRef: PROVIDER_REF }))
    expect(await AuditLogModel.countDocuments({ tenant: TENANT })).toBeGreaterThan(
      auditCountBeforeLateEvent,
    )
    expect(mockSendSmsConfirmation).not.toHaveBeenCalled()
  })

  it('async_payment_failed mantém appointment e payment pending', async () => {
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent({
      status: 'pending',
      eventId: 'evt_async_failed_cycle_fixture',
      eventType: 'checkout.session.async_payment_failed',
    }))

    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})

    const appt = await AppointmentModel.findById(appointmentId).lean()
    expect(appt?.status).toBe('pending_payment')

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('pending')
  })

  it('expired → appointment cancelled, payment expired', async () => {
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent({
      status: 'expired',
      eventId: 'evt_expired_cycle_fixture',
      eventType: 'checkout.session.expired',
    }))

    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})

    const appt = await AppointmentModel.findById(appointmentId).lean()
    expect(appt?.status).toBe('cancelled')

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('expired')
  })

  it('assinatura inválida → lança erro, appointment permanece pending_payment', async () => {
    mockParseWebhookEvent.mockRejectedValueOnce(new StripeSignatureError())

    await expect(
      handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {}),
    ).rejects.toThrow(StripeSignatureError)

    const appt = await AppointmentModel.findById(appointmentId).lean()
    expect(appt?.status).toBe('pending_payment')
  })

  it('usa o webhook secret referenciado pelo tenant, sem fallback para o segredo global', async () => {
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent())
    const body = Buffer.from('raw-tenant-webhook-body')

    await handleWebhook(TENANT, paymentConfig, body, { 'stripe-signature': 'sig_tenant' })

    expect(mockParseWebhookEvent).toHaveBeenCalledWith(
      body,
      { 'stripe-signature': 'sig_tenant' },
      'whsec_payment_cycle_fixture',
      'sk_test_payment_cycle_fixture',
    )
  })

  it('falha fechado quando falta o segredo referenciado, mesmo existindo segredo global', async () => {
    vi.stubEnv('STRIPE_PAYMENT_CYCLE_TEST_WEBHOOK_SECRET', '')

    await expect(
      handleWebhook(TENANT, paymentConfig, Buffer.from('raw-body'), { 'stripe-signature': 'sig' }),
    ).rejects.toThrow(/secret|config/i)
    expect(mockParseWebhookEvent).not.toHaveBeenCalled()
  })

  it('pagamento confirmado depois da expiração fica cancelado, é auditado e só tenta auto-refund se suportado', async () => {
    await PaymentModel.updateOne(
      { tenantSlug: TENANT, providerRef: PROVIDER_REF },
      { $set: { expiresAt: new Date(0) } },
    )
    await expireStalePayments()
    const auditCountBeforeLateEvent = await AuditLogModel.countDocuments({ tenant: TENANT })

    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent({
      eventId: 'evt_late_payment_cycle_fixture',
      eventType: 'checkout.session.async_payment_succeeded',
    }))
    await handleWebhook(TENANT, paymentConfig, Buffer.from('late-success'), {})

    expect((await AppointmentModel.findById(appointmentId).lean())?.status).toBe('cancelled')
    expect((await PaymentModel.findOne({ tenantSlug: TENANT }).lean())?.status).toBe('refunded')
    expect(mockRefund).toHaveBeenCalledWith(expect.objectContaining({ providerRef: PROVIDER_REF }))
    expect(await AuditLogModel.countDocuments({ tenant: TENANT })).toBeGreaterThan(
      auditCountBeforeLateEvent,
    )
  })

  it('pagamento tardio sem autoSupported não chama refund e deixa follow-up auditável', async () => {
    await PaymentModel.updateOne(
      { tenantSlug: TENANT, providerRef: PROVIDER_REF },
      { $set: { expiresAt: new Date(0) } },
    )
    await expireStalePayments()
    const auditCountBeforeLateEvent = await AuditLogModel.countDocuments({ tenant: TENANT })
    const configWithoutAutoRefund: TenantPaymentConfig = {
      ...paymentConfig,
      refund: { autoSupported: false },
    }
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent({
      eventId: 'evt_late_payment_no_auto_refund_fixture',
      eventType: 'checkout.session.async_payment_succeeded',
    }))

    await handleWebhook(TENANT, configWithoutAutoRefund, Buffer.from('late-success-no-refund'), {})

    expect((await AppointmentModel.findById(appointmentId).lean())?.status).toBe('cancelled')
    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('refund_pending')
    expect(payment?.humanFollowUpRequired).toBe(true)
    expect(mockRefund).not.toHaveBeenCalled()
    expect(await AuditLogModel.countDocuments({ tenant: TENANT })).toBeGreaterThan(
      auditCountBeforeLateEvent,
    )
  })
})

describe('refundPayment', () => {
  it('reembolsa um pagamento paid com sucesso', async () => {
    await reserveAndConfirm()
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent())
    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})

    const result = await refundPayment(
      TENANT,
      PROVIDER_REF,
      5000,
      'Teste reembolso',
      'admin-test',
      paymentConfig,
    )

    expect(result.status).toBe('refunded')

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('refunded')
    expect(payment?.refundedAmountCents).toBe(5000)
    expect(payment?.refundedBy).toBe('admin-test')
    expect(payment?.providerRefundRef).toBe('re_stub_001')
  })

  it('falha se payment não está paid', async () => {
    await reserveAndConfirm()

    await expect(refundPayment(TENANT, PROVIDER_REF, 5000, 'Teste', 'admin')).rejects.toThrow('not in a paid state')
  })
})

describe('expireStalePayments', () => {
  it('cancela appointments cujo prazo de pagamento expirou', async () => {
    await reserveAndConfirm()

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
    await reserveAndConfirm()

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
    await reserveAndConfirm()
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent())
    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})

    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    const result = await agendaTool.handler(call('cancelar_consulta', { consultaId: appt!.shortCode })) as Record<string, unknown>

    expect(result['error']).toBe('PAYMENT_CONFIRMED')
    expect(String(result['mensagem'])).toContain('contacte')

    const updated = await AppointmentModel.findById(appt!._id).lean()
    expect(updated?.status).toBe('active') // deve permanecer active
  })

  it('permite cancelar consulta active quando tenant NÃO tem pagamento', async () => {
    // First book without payment config
    await reserveAndConfirm(OFFER_ARGS, tenantConfigNoPayment)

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
    await reserveAndConfirm()
    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(appt?.status).toBe('pending_payment')

    await cancelPendingPaymentBooking(TENANT, appt!._id.toString(), paymentConfig)

    const updated = await AppointmentModel.findById(appt!._id).lean()
    expect(updated?.status).toBe('cancelled')

    const payment = await PaymentModel.findOne({ tenantSlug: TENANT }).lean()
    expect(payment?.status).toBe('cancelled')
    expect(mockExpireCheckout).toHaveBeenCalledWith({
      providerRef: PROVIDER_REF,
      stripeSecretKey: 'sk_test_payment_cycle_fixture',
    })
  })

  it('não cancela localmente se o checkout já foi concluído no Stripe', async () => {
    await reserveAndConfirm()
    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    mockExpireCheckout.mockResolvedValueOnce('paid')

    await cancelPendingPaymentBooking(TENANT, appt!._id.toString(), paymentConfig)

    expect((await AppointmentModel.findById(appt!._id).lean())?.status).toBe('pending_payment')
    expect((await PaymentModel.findOne({ tenantSlug: TENANT }).lean())?.status).toBe('pending')
  })

  it('mantém a reserva quando o Stripe falha ao expirar o checkout', async () => {
    await reserveAndConfirm()
    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()
    mockExpireCheckout.mockRejectedValueOnce(new Error('Stripe unavailable'))

    await expect(cancelPendingPaymentBooking(TENANT, appt!._id.toString(), paymentConfig)).rejects.toThrow(
      'Stripe unavailable',
    )
    expect((await AppointmentModel.findById(appt!._id).lean())?.status).toBe('pending_payment')
    expect((await PaymentModel.findOne({ tenantSlug: TENANT }).lean())?.status).toBe('pending')
  })

  it('idempotente — segunda chamada não falha se já cancelado', async () => {
    await reserveAndConfirm()
    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()

    await cancelPendingPaymentBooking(TENANT, appt!._id.toString(), paymentConfig)
    await expect(cancelPendingPaymentBooking(TENANT, appt!._id.toString(), paymentConfig)).resolves.toBeUndefined()
  })

  it('não afecta appointment já pago (paid)', async () => {
    await reserveAndConfirm()
    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT }).lean()

    // Simular pagamento via webhook
    mockParseWebhookEvent.mockReturnValue(makeWebhookEvent())
    await handleWebhook(TENANT, paymentConfig, Buffer.from('body'), {})

    await cancelPendingPaymentBooking(TENANT, appt!._id.toString(), paymentConfig)

    const updated = await AppointmentModel.findById(appt!._id).lean()
    expect(updated?.status).toBe('active') // deve permanecer active
  })
})
