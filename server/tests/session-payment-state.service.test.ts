import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  paymentStateContext,
  paymentStateNotice,
  paymentStateNoticeKey,
  resolveSessionPaymentState,
} from '@services/payment/session-payment-state.service'

const { findAppointmentsBySessionScope, findPaymentByAppointment, retrieveCheckoutStatus } =
  vi.hoisted(() => ({
    findAppointmentsBySessionScope: vi.fn(),
    findPaymentByAppointment: vi.fn(),
    retrieveCheckoutStatus: vi.fn(),
  }))

vi.mock('@repositories/appointment.repository', () => ({
  findAppointmentsBySessionScope,
}))
vi.mock('@repositories/payment.repository', () => ({
  findPaymentByAppointment,
}))
vi.mock('@services/payment/registry', () => ({
  getPaymentProvider: () => ({ retrieveCheckoutStatus }),
}))
vi.mock('@services/payment/stripe-credentials', () => ({
  resolveStripeCredentials: () => ({ secretKey: 'test-only', webhookSecret: 'test-only' }),
}))

function appointment(overrides: Record<string, unknown> = {}) {
  return {
    _id: { toString: () => 'appointment-1' },
    tenantSlug: 'cmp',
    proposalSessionId: 'session-1',
    proposalActorKey: 'actor-1',
    proposalChannel: 'web',
    paciente: 'Test Patient',
    date: '2026-12-28',
    time: '14:00',
    shortCode: 'ABC1234',
    paymentRequiredAtBooking: true,
    status: 'pending_payment',
    createdAt: new Date('2026-12-27T10:00:00Z'),
    ...overrides,
  }
}

const input = {
  tenantSlug: 'cmp',
  sessionId: 'session-1',
  actorKey: 'actor-1',
  channel: 'web' as const,
  tenantConfig: { slug: 'cmp', payment: { provider: 'stripe', stripe: {} } } as never,
}

describe('session payment state', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findAppointmentsBySessionScope.mockResolvedValue([appointment()])
    retrieveCheckoutStatus.mockResolvedValue('pending')
  })

  it('locates paid sessions and does not offer a checkout again', async () => {
    findPaymentByAppointment.mockResolvedValue({ status: 'paid', provider: 'stripe' })

    const state = await resolveSessionPaymentState(input)

    expect(state.kind).toBe('paid')
    expect(paymentStateContext(state)).toContain('Não ofereça checkout')
  })

  it('treats an expired checkout as expired before the worker runs', async () => {
    findPaymentByAppointment.mockResolvedValue({
      status: 'pending',
      provider: 'stripe',
      expiresAt: new Date(Date.now() - 1_000),
    })

    const state = await resolveSessionPaymentState(input)

    expect(state.kind).toBe('expired')
    expect(paymentStateContext(state)).toContain('Nunca ofereça o checkout antigo')
    expect(retrieveCheckoutStatus).not.toHaveBeenCalled()
  })

  it('does not create a second checkout when Stripe cannot be reached', async () => {
    findPaymentByAppointment.mockResolvedValue({
      status: 'pending',
      provider: 'stripe',
      providerRef: 'cs_test_1',
      expiresAt: new Date(Date.now() + 60_000),
    })
    retrieveCheckoutStatus.mockRejectedValue(new Error('provider unavailable'))

    const state = await resolveSessionPaymentState(input)

    expect(state.kind).toBe('stripe_unavailable')
    expect(paymentStateContext(state)).toContain('não crie outro checkout')
  })

  it('does not resurrect a cancelled appointment with a stale pending payment', async () => {
    findAppointmentsBySessionScope.mockResolvedValue([appointment({ status: 'cancelled' })])
    findPaymentByAppointment.mockResolvedValue({ status: 'pending', provider: 'stripe' })

    const state = await resolveSessionPaymentState(input)

    expect(state.kind).toBe('cancelled')
    expect(findPaymentByAppointment).not.toHaveBeenCalled()
  })

  it('keeps an open checkout reusable instead of creating another one', async () => {
    findPaymentByAppointment.mockResolvedValue({
      status: 'pending',
      provider: 'stripe',
      providerRef: 'cs_test_1',
      expiresAt: new Date(Date.now() + 60_000),
    })

    const state = await resolveSessionPaymentState(input)

    expect(state.kind).toBe('pending')
    expect(state.kind === 'pending' && state.checkoutPath).toBe('/payments/cmp/checkout/ABC1234')
  })

  it('does not offer a checkout when Stripe already reports paid but the webhook is late', async () => {
    findPaymentByAppointment.mockResolvedValue({
      status: 'pending',
      provider: 'stripe',
      providerRef: 'cs_test_1',
      expiresAt: new Date(Date.now() + 60_000),
    })
    retrieveCheckoutStatus.mockResolvedValue('paid')

    const state = await resolveSessionPaymentState(input)

    expect(state.kind).toBe('awaiting_confirmation')
    expect(paymentStateContext(state)).toContain('webhook')
    expect(paymentStateContext(state)).not.toContain('/payments/cmp/checkout')
  })

  it('does not inject payment messaging for an appointment without mandatory payment', async () => {
    findAppointmentsBySessionScope.mockResolvedValue([appointment({ paymentRequiredAtBooking: false })])

    const state = await resolveSessionPaymentState(input)

    expect(state).toEqual({ kind: 'none' })
    expect(paymentStateContext(state)).toBe('')
    expect(findPaymentByAppointment).not.toHaveBeenCalled()
  })

  it('provides one server-owned notice key for each terminal payment state', async () => {
    findPaymentByAppointment.mockResolvedValue({ status: 'paid', provider: 'stripe' })

    const state = await resolveSessionPaymentState(input)
    const key = paymentStateNoticeKey(state)

    expect(key).toBe('paid:appointment-1')
    expect(paymentStateNotice(state)).toBe('O pagamento desta consulta já foi confirmado.')
    expect(paymentStateNotice(state)).not.toContain('checkout')
  })

  it('keeps stripe_unavailable ephemeral and server-controlled', async () => {
    findPaymentByAppointment.mockResolvedValue({
      status: 'pending',
      provider: 'stripe',
      providerRef: 'cs_test_1',
      expiresAt: new Date(Date.now() + 60_000),
    })
    retrieveCheckoutStatus.mockRejectedValue(new Error('provider unavailable'))

    const state = await resolveSessionPaymentState(input)

    expect(state.kind).toBe('stripe_unavailable')
    expect(paymentStateNotice(state)).toContain('Não criei outro checkout')
    expect(paymentStateNoticeKey(state)).toBe('stripe_unavailable:appointment-1')
  })
})
