import type { TenantConfig } from '@shared/types'
import {
  findAppointmentsBySessionScope,
  type SessionLinkedAppointment,
} from '@repositories/appointment.repository'
import { findPaymentByAppointment } from '@repositories/payment.repository'
import { getPaymentProvider } from './registry'
import { resolveStripeCredentials } from './stripe-credentials'

export type SessionPaymentState =
  | { kind: 'none' }
  | { kind: 'pending'; appointment: SessionLinkedAppointment; checkoutPath?: string }
  | { kind: 'awaiting_confirmation'; appointment: SessionLinkedAppointment }
  | { kind: 'paid'; appointment: SessionLinkedAppointment }
  | { kind: 'expired'; appointment: SessionLinkedAppointment }
  | { kind: 'cancelled'; appointment: SessionLinkedAppointment }
  | { kind: 'stripe_unavailable'; appointment: SessionLinkedAppointment }

export function paymentStateNoticeKey(state: SessionPaymentState): string | undefined {
  if (state.kind === 'none') return undefined
  return `${state.kind}:${state.appointment._id.toString()}`
}

export function paymentStateNotice(state: SessionPaymentState): string | undefined {
  if (state.kind === 'none') return undefined
  if (state.kind === 'pending') {
    return state.checkoutPath
      ? `Existe uma pré-marcação pendente de pagamento. Pode retomar o checkout aqui: ${state.checkoutPath}`
      : 'Existe uma pré-marcação pendente de pagamento, mas não há um checkout válido para oferecer neste momento.'
  }
  if (state.kind === 'awaiting_confirmation') {
    return 'O pagamento foi detectado e está a aguardar confirmação do sistema. Não criei outro checkout.'
  }
  if (state.kind === 'paid') return 'O pagamento desta consulta já foi confirmado.'
  if (state.kind === 'expired')
    return 'O checkout desta pré-marcação expirou. É necessário iniciar uma nova marcação.'
  if (state.kind === 'cancelled')
    return 'A pré-marcação anterior foi cancelada. É necessário iniciar uma nova marcação.'
  return 'Não consegui confirmar o estado do pagamento neste momento. Não criei outro checkout; tente novamente mais tarde.'
}

function appointmentPriority(appointment: SessionLinkedAppointment): number {
  if (appointment.status === 'pending_payment') return 0
  if (appointment.status === 'active') return 1
  if (appointment.status === 'cancelled') return 2
  return 3
}

function checkoutPath(tenantSlug: string, appointment: SessionLinkedAppointment): string {
  return `/payments/${encodeURIComponent(tenantSlug)}/checkout/${encodeURIComponent(appointment.shortCode)}`
}

/**
 * Rehydrates payment state from the appointment linked to this session. This is deliberately
 * read-only: expiry is enforced here for chat safety, while the worker remains responsible for
 * durable cancellation/reconciliation.
 */
export async function resolveSessionPaymentState(input: {
  tenantSlug: string
  sessionId: string
  actorKey: string
  channel: 'web' | 'whatsapp'
  tenantConfig: TenantConfig
}): Promise<SessionPaymentState> {
  const appointments = await findAppointmentsBySessionScope(input)
  const appointment = [...appointments].sort((a, b) => {
    const priority = appointmentPriority(a) - appointmentPriority(b)
    if (priority !== 0) return priority
    return (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)
  })[0]
  if (!appointment || appointment.paymentRequiredAtBooking !== true) return { kind: 'none' }
  if (appointment.status === 'cancelled') return { kind: 'cancelled', appointment }

  const payment = await findPaymentByAppointment(input.tenantSlug, appointment._id.toString())
  if (!payment) return { kind: 'stripe_unavailable', appointment }
  if (payment.status === 'paid') return { kind: 'paid', appointment }
  if (
    payment.status === 'expired' ||
    (payment.expiresAt && payment.expiresAt.getTime() <= Date.now())
  ) {
    return { kind: 'expired', appointment }
  }
  if (
    payment.status === 'cancelled' ||
    payment.status === 'refunded' ||
    payment.status === 'refund_failed'
  ) {
    return { kind: 'cancelled', appointment }
  }
  if (payment.status !== 'pending' || appointment.status !== 'pending_payment') {
    return { kind: 'awaiting_confirmation', appointment }
  }

  if (payment.provider === 'stripe') {
    try {
      const credentials = resolveStripeCredentials(input.tenantSlug, input.tenantConfig.payment)
      const provider = getPaymentProvider('stripe')
      const status = provider?.retrieveCheckoutStatus
        ? await provider.retrieveCheckoutStatus({
            providerRef: payment.providerRef,
            stripeSecretKey: credentials.secretKey,
          })
        : 'pending'
      if (status === 'paid') return { kind: 'awaiting_confirmation', appointment }
      if (status === 'expired') return { kind: 'expired', appointment }
    } catch {
      return { kind: 'stripe_unavailable', appointment }
    }
  }

  return {
    kind: 'pending',
    appointment,
    ...(payment.expiresAt && payment.expiresAt.getTime() > Date.now()
      ? { checkoutPath: checkoutPath(input.tenantSlug, appointment) }
      : {}),
  }
}

export function paymentStateContext(state: SessionPaymentState): string {
  if (state.kind === 'none') return ''
  if (state.kind === 'pending') {
    return [
      '[Estado de pagamento persistido — não repetir sem necessidade]',
      'Existe uma pré-marcação desta sessão pendente de pagamento.',
      state.checkoutPath
        ? `Se o paciente perguntar pelo pagamento, reutilize este checkout existente: ${state.checkoutPath}`
        : 'Não existe checkout válido para oferecer.',
      'Não crie outro checkout nem outra pré-marcação sem confirmação explícita do paciente para substituir a anterior.',
      'Não repita este aviso em perguntas não relacionadas.',
    ].join('\n')
  }
  if (state.kind === 'awaiting_confirmation') {
    return '[Estado de pagamento persistido]\nO pagamento foi detectado no provedor, mas o webhook ainda não confirmou a consulta. Não crie checkout novo nem diga que está confirmada; informe que está a confirmar quando o paciente perguntar.'
  }
  if (state.kind === 'paid') {
    return '[Estado de pagamento persistido]\nA consulta desta sessão já tem pagamento registado. Não ofereça checkout nem repita a confirmação em toda mensagem; responda apenas se o paciente perguntar pelo estado.'
  }
  if (state.kind === 'expired') {
    return '[Estado de pagamento persistido]\nO checkout/pré-marcação desta sessão expirou. Nunca ofereça o checkout antigo. Uma nova marcação só deve ser criada a partir de um novo pedido explícito.'
  }
  if (state.kind === 'cancelled') {
    return '[Estado de pagamento persistido]\nA pré-marcação/checkout desta sessão foi cancelada. Não ofereça o checkout antigo.'
  }
  return '[Estado de pagamento persistido]\nNão foi possível confirmar o estado no Stripe. Não confirme o pagamento, não ofereça o checkout antigo e não crie outro checkout nesta resposta. Informe a indisponibilidade apenas se o paciente perguntar pelo pagamento.'
}
