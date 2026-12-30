import { logger } from '../logger'
import type { IAppointmentProposal } from '@models/appointment-proposal.model'
import {
  claimAppointmentProposal,
  claimAppointmentProposalEffect,
  claimStaleAppointmentProposal,
  createAppointmentProposal,
  createAppointmentProposalIdempotent,
  expireAppointmentProposal,
  findAppointmentProposal,
  findActiveAppointmentProposal,
  invalidateAppointmentProposal,
  invalidatePendingAppointmentProposal,
  markAppointmentProposalConfirmed,
  markAppointmentProposalPaymentFailed,
  releaseAppointmentProposalClaim,
  type NewAppointmentProposal,
  type ProposalScope,
} from '@repositories/appointment-proposal.repository'
import {
  cancelAppointment,
  getAppointmentByProposalId,
  updateAppointmentStatus,
} from '@repositories/appointment.repository'
import { promoteWaitlistAfterCancellation } from '@services/waitlist-automatic.service'
import { findPaymentByProposalId } from '@repositories/payment.repository'
import type { ProposalPaymentResult } from '@repositories/appointment-proposal.repository'

const AFFIRMATIVE_TURNS = new Set([
  'sim',
  'confirmo',
  'confirmar',
  'pode confirmar',
  'esta correto',
  'esta certo',
  'aceito',
  'yes',
  'i confirm',
  'please confirm',
])

const EXPLICIT_REFUSAL_TURNS = new Set([
  'nao',
  'nao obrigado',
  'nao obrigada',
  'no',
  'no thanks',
  'no thank you',
])

function normalizeProposalTurn(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-PT')
    .trim()
}

/** Accepts only a complete affirmative utterance; additions such as "mas", questions or changes fail closed. */
export function isUnambiguousProposalAffirmation(text: string | undefined): boolean {
  if (!text) return false
  const normalized = normalizeProposalTurn(text)
    .replace(/[.!…]+$/u, '')
    .trim()
  return AFFIRMATIVE_TURNS.has(normalized)
}

/** Detect an explicit refusal to proceed; hesitation or uncertainty is deliberately excluded. */
export function isUnambiguousProposalRefusal(text: string): boolean {
  const normalized = normalizeProposalTurn(text)
    .replace(/[,.!?…]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()

  if (EXPLICIT_REFUSAL_TURNS.has(normalized)) return true

  return (
    /\bnao\s+(?:quero|vou|pretendo|desejo|aceito)\s+(?:marcar|agendar|reservar|confirmar|prosseguir|avancar)\b/u.test(
      normalized,
    ) ||
    /\b(?:cancelar|cancela|desisto|deixa estar|nao avancar|i decline|cancel the booking|i do not want to|i don't want to)\b/u.test(
      normalized,
    )
  )
}

/** Detect explicit changes to booking selection while leaving informational questions pending. */
export function isProposalSelectionChange(text: string): boolean {
  const normalized = normalizeProposalTurn(text)
  const hasSelectionDimension =
    /\b(?:unidade|clinica|servico|especialidade|profissional|medico|medica|doutor|doutora|data|dia|horario|hora|appointment|unit|clinic|service|specialty|doctor|date|time)\b/u.test(
      normalized,
    )
  const hasConcreteDateOrTime =
    /\b\d{1,2}(?::\d{2}|h\d{0,2})\b/u.test(normalized) ||
    /\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b/u.test(normalized) ||
    /\b(?:segunda|terca|quarta|quinta|sexta|sabado|domingo|hoje|amanha|depois de amanha|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow)\b/u.test(
      normalized,
    )
  const explicitChange =
    /\b(?:mudar|mude|alterar|altere|trocar|troque|substituir|reagendar|remarcar|prefiro|preferia|em vez de|no lugar de|change|switch|reschedule|instead)\b/u.test(
      normalized,
    )
  const explicitAlternative =
    /\b(?:outro|outra|diferente|pode ser|poderia ser|e se fosse|e se for|na verdade|afinal|better|what about)\b/u.test(
      normalized,
    )
  const asksForInformation =
    /\b(?:saber|perguntar|informacao|informar|qual|quais|quanto|porque|por que|what|which|how much)\b/u.test(
      normalized,
    )

  if (explicitAlternative && hasConcreteDateOrTime) return true
  if (asksForInformation && !explicitChange) return false
  return (explicitChange || explicitAlternative) && (hasSelectionDimension || hasConcreteDateOrTime)
}

export async function createProposal(input: NewAppointmentProposal): Promise<IAppointmentProposal> {
  if (!input.sessionId || !input.actorKey || !input.tenantSlug) {
    throw new Error('Uma proposta exige tenant, sessão e actor vinculados.')
  }
  return createAppointmentProposal(input)
}

export async function createIdempotentProposal(
  input: NewAppointmentProposal & { scheduleOfferId: string },
): Promise<IAppointmentProposal> {
  if (!input.sessionId || !input.actorKey || !input.tenantSlug) {
    throw new Error('Uma proposta exige tenant, sessão e actor vinculados.')
  }
  return createAppointmentProposalIdempotent(input)
}

export async function getCurrentProposal(
  scope: ProposalScope,
): Promise<IAppointmentProposal | null> {
  const proposal = await findActiveAppointmentProposal(scope)
  if (!proposal) return null
  if (proposal.status === 'pending' && proposal.expiresAt.getTime() <= Date.now()) {
    await expireAppointmentProposal(scope, proposal.proposalId)
    return null
  }
  return proposal
}

export async function invalidateCurrentProposal(
  scope: ProposalScope,
): Promise<'invalidated' | 'none' | 'confirming'> {
  const current = await findActiveAppointmentProposal(scope)
  if (!current) return 'none'
  if (current.status === 'confirming') return 'confirming'
  if (current.expiresAt.getTime() <= Date.now()) {
    await expireAppointmentProposal(scope, current.proposalId)
    return 'none'
  }
  await invalidateAppointmentProposal(scope, current.proposalId)
  return 'invalidated'
}

export async function invalidateProposal(
  scope: ProposalScope,
  proposalId: string,
): Promise<boolean> {
  const proposal = await findAppointmentProposal(scope, proposalId)
  if (!proposal || !proposal.active || proposal.status !== 'pending') return false
  if (proposal.expiresAt.getTime() <= Date.now()) {
    await expireAppointmentProposal(scope, proposalId)
    return false
  }
  return invalidateAppointmentProposal(scope, proposalId)
}

export interface CreatedProposalAppointment {
  id: string
  shortCode: string
  status: 'active' | 'pending_payment'
  paymentAmountCents?: number
  paymentRequiredAtBooking?: boolean
  unitName?: string
  noShowScore?: number
  noShowRisk?: 'low' | 'medium' | 'high'
  noShowFactors?: string[]
  specialtyName?: string
}

export interface ConfirmProposalCallbacks {
  create: (proposal: IAppointmentProposal) => Promise<CreatedProposalAppointment>
  afterConfirmed?: (
    proposal: IAppointmentProposal,
    appointment: CreatedProposalAppointment,
    claimEffect: (effect: 'reminder' | 'paymentSms') => Promise<boolean>,
  ) => Promise<ProposalPaymentResult | void>
}

export type ConfirmProposalResult =
  | {
      confirmado: true
      consultaId: string
      shortCode: string
      status: 'active' | 'pending_payment'
      checkoutUrl?: string
      instructions?: string
      expiryMinutes?: number
      recovered?: true
    }
  | {
      confirmado: false
      code:
        | 'PROPOSAL_NOT_FOUND'
        | 'PROPOSAL_EXPIRED'
        | 'CONFIRMATION_NOT_EXPLICIT'
        | 'PROPOSAL_CONFIRMATION_IN_PROGRESS'
        | 'PAYMENT_UNAVAILABLE'
        | 'POST_CONFIRMATION_FAILED'
        | 'SLOT_UNAVAILABLE'
        | 'CALENDAR_UNAVAILABLE'
        | 'MISSING_FREEBUSY_SCOPE'
        | 'CALENDAR_RECONNECTION_REQUIRED'
        | 'ELIGIBILITY_REQUIRED'
      mensagem?: string
    }

function toConfirmationResult(
  appointment: CreatedProposalAppointment,
  payment?: ProposalPaymentResult,
  recovered = false,
): ConfirmProposalResult {
  return {
    confirmado: true,
    consultaId: appointment.id,
    shortCode: appointment.shortCode,
    status: appointment.status,
    ...(payment?.checkoutUrl ? { checkoutUrl: payment.checkoutUrl } : {}),
    ...(payment ? { expiryMinutes: payment.expiryMinutes } : {}),
    ...(payment ? { instructions: payment.instructions } : {}),
    ...(recovered ? { recovered: true as const } : {}),
  }
}

async function recoverCreatedAppointment(
  scope: ProposalScope,
  proposal: IAppointmentProposal,
): Promise<CreatedProposalAppointment | null> {
  const appointment = await getAppointmentByProposalId(scope.tenantSlug, proposal.proposalId, {
    sessionId: scope.sessionId,
    actorKey: scope.actorKey,
    channel: scope.channel,
  })
  if (!appointment) return null
  return {
    id: appointment._id.toString(),
    shortCode: appointment.shortCode,
    status: appointment.status === 'pending_payment' ? 'pending_payment' : 'active',
    ...(appointment.commercialSnapshot
      ? { paymentAmountCents: appointment.commercialSnapshot.patientCopaymentCents }
      : {}),
    ...(appointment.paymentRequiredAtBooking !== undefined
      ? { paymentRequiredAtBooking: appointment.paymentRequiredAtBooking }
      : {}),
    ...(appointment.offerSnapshot ? { unitName: appointment.offerSnapshot.unitName } : {}),
    ...(appointment.noShowScore !== undefined ? { noShowScore: appointment.noShowScore } : {}),
    ...(appointment.noShowRisk ? { noShowRisk: appointment.noShowRisk } : {}),
    ...(appointment.noShowFactors ? { noShowFactors: appointment.noShowFactors } : {}),
    ...(appointment.offerSnapshot
      ? { specialtyName: appointment.offerSnapshot.specialtyName }
      : {}),
  }
}

function getErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function getPersistedPayment(proposal: IAppointmentProposal): ProposalPaymentResult | undefined {
  if (proposal.paymentExpiryMinutes === undefined) return undefined
  return {
    ...(proposal.checkoutUrl ? { checkoutUrl: proposal.checkoutUrl } : {}),
    instructions: proposal.paymentInstructions ?? '',
    expiryMinutes: proposal.paymentExpiryMinutes,
  }
}

async function recoverPaymentResult(
  tenantSlug: string,
  proposalId: string,
  shortCode: string,
): Promise<ProposalPaymentResult | undefined> {
  const payment = await findPaymentByProposalId(tenantSlug, proposalId)
  if (!payment || payment.status !== 'pending') return undefined
  const expiryMinutes =
    payment.expiresAt && payment.createdAt
      ? Math.max(1, Math.ceil((payment.expiresAt.getTime() - payment.createdAt.getTime()) / 60_000))
      : 30
  return {
    checkoutUrl: `/payments/${encodeURIComponent(tenantSlug)}/checkout/${encodeURIComponent(shortCode)}`,
    instructions: payment.instructions ?? '',
    expiryMinutes,
  }
}

async function recoverConfirmedProposalResult(
  scope: ProposalScope,
  proposal: IAppointmentProposal,
): Promise<ConfirmProposalResult | null> {
  const appointment = await getAppointmentByProposalId(scope.tenantSlug, proposal.proposalId, {
    sessionId: scope.sessionId,
    actorKey: scope.actorKey,
    channel: scope.channel,
  })
  if (!appointment) return null

  if (appointment.status === 'cancelled') {
    const payment = await findPaymentByProposalId(scope.tenantSlug, proposal.proposalId)
    return {
      confirmado: false,
      code: payment && payment.status !== 'pending' ? 'PAYMENT_UNAVAILABLE' : 'PROPOSAL_NOT_FOUND',
    }
  }

  if (appointment.status === 'pending_payment') {
    const paymentRecord = await findPaymentByProposalId(scope.tenantSlug, proposal.proposalId)
    if (paymentRecord?.status === 'paid') {
      await updateAppointmentStatus(appointment._id.toString(), scope.tenantSlug, 'active')
      return toConfirmationResult(
        {
          id: appointment._id.toString(),
          shortCode: appointment.shortCode,
          status: 'active',
        },
        undefined,
        true,
      )
    }
    if (paymentRecord && paymentRecord.status !== 'pending') {
      return { confirmado: false, code: 'PAYMENT_UNAVAILABLE' }
    }

    const payment = await recoverPaymentResult(
      scope.tenantSlug,
      proposal.proposalId,
      appointment.shortCode,
    )
    return toConfirmationResult(
      {
        id: appointment._id.toString(),
        shortCode: appointment.shortCode,
        status: 'pending_payment',
      },
      payment ?? getPersistedPayment(proposal),
      true,
    )
  }

  return toConfirmationResult(
    {
      id: appointment._id.toString(),
      shortCode: appointment.shortCode,
      status: 'active',
    },
    undefined,
    true,
  )
}

export async function confirmProposal(input: {
  scope: ProposalScope
  proposalId: string
  literalUserTurn?: string
  explicitAction?: boolean
  callbacks: ConfirmProposalCallbacks
}): Promise<ConfirmProposalResult> {
  if (!input.explicitAction && !isUnambiguousProposalAffirmation(input.literalUserTurn)) {
    return { confirmado: false, code: 'CONFIRMATION_NOT_EXPLICIT' }
  }

  const { scope, proposalId } = input
  const now = new Date()
  const proposal = await findAppointmentProposal(scope, proposalId)
  if (!proposal) {
    const appointment = await getAppointmentByProposalId(scope.tenantSlug, proposalId, {
      sessionId: scope.sessionId,
      actorKey: scope.actorKey,
      channel: scope.channel,
    })
    if (appointment) {
      const shortCode = appointment.shortCode
      const payment =
        appointment.status === 'pending_payment'
          ? await recoverPaymentResult(scope.tenantSlug, proposalId, shortCode)
          : undefined
      return toConfirmationResult(
        {
          id: appointment._id.toString(),
          shortCode,
          status: appointment.status === 'pending_payment' ? 'pending_payment' : 'active',
        },
        payment,
        true,
      )
    }
    return { confirmado: false, code: 'PROPOSAL_NOT_FOUND' }
  }

  if (proposal.status === 'payment_failed') {
    return { confirmado: false, code: 'PAYMENT_UNAVAILABLE' }
  }

  if (proposal.status === 'confirmed' && proposal.appointmentId && proposal.shortCode) {
    return (
      (await recoverConfirmedProposalResult(scope, proposal)) ??
      toConfirmationResult(
        {
          id: proposal.appointmentId,
          shortCode: proposal.shortCode,
          status: proposal.appointmentStatus ?? 'active',
        },
        getPersistedPayment(proposal),
        true,
      )
    )
  }

  if (proposal.status === 'pending' && proposal.expiresAt.getTime() <= now.getTime()) {
    await expireAppointmentProposal(scope, proposalId, now)
    return { confirmado: false, code: 'PROPOSAL_EXPIRED' }
  }
  if (!proposal.active || !['pending', 'confirming'].includes(proposal.status)) {
    return { confirmado: false, code: 'PROPOSAL_NOT_FOUND' }
  }

  const claimed =
    proposal.status === 'pending'
      ? await claimAppointmentProposal(scope, proposalId, now)
      : proposal.claimExpiresAt && proposal.claimExpiresAt.getTime() > now.getTime()
        ? null
        : await claimStaleAppointmentProposal(scope, proposalId, now)
  if (!claimed) {
    const current = await findAppointmentProposal(scope, proposalId)
    if (current?.status === 'confirmed' && current.appointmentId && current.shortCode) {
      return (
        (await recoverConfirmedProposalResult(scope, current)) ??
        toConfirmationResult(
          {
            id: current.appointmentId,
            shortCode: current.shortCode,
            status: current.appointmentStatus ?? 'active',
          },
          getPersistedPayment(current),
          true,
        )
      )
    }
    if (current?.status === 'payment_failed') {
      return { confirmado: false, code: 'PAYMENT_UNAVAILABLE' }
    }
    return {
      confirmado: false,
      code: current ? 'PROPOSAL_CONFIRMATION_IN_PROGRESS' : 'PROPOSAL_NOT_FOUND',
    }
  }

  let appointment = await recoverCreatedAppointment(scope, claimed)
  let recovered = appointment !== null
  if (!appointment && claimed.expiresAt.getTime() <= now.getTime()) {
    await expireAppointmentProposal(scope, proposalId, now)
    await releaseAppointmentProposalClaim(scope, proposalId, claimed.claimToken ?? '')
    return { confirmado: false, code: 'PROPOSAL_EXPIRED' }
  }
  try {
    if (!appointment) {
      try {
        appointment = await input.callbacks.create(claimed)
      } catch (createError) {
        appointment = await recoverCreatedAppointment(scope, claimed)
        if (!appointment) throw createError
        recovered = true
      }
    }

    let payment: ProposalPaymentResult | undefined
    if (input.callbacks.afterConfirmed) {
      const effectResult = await input.callbacks.afterConfirmed(
        claimed,
        appointment,
        async (effect) =>
          claimAppointmentProposalEffect(scope, proposalId, claimed.claimToken ?? '', effect),
      )
      if (effectResult) payment = effectResult
    }

    const persisted = await markAppointmentProposalConfirmed(
      scope,
      proposalId,
      appointment,
      claimed.claimToken,
      payment,
    )
    if (!persisted) {
      const current = await findAppointmentProposal(scope, proposalId)
      if (current?.status === 'confirmed' && current.appointmentId && current.shortCode) {
        return (
          (await recoverConfirmedProposalResult(scope, current)) ??
          toConfirmationResult(
            {
              id: current.appointmentId,
              shortCode: current.shortCode,
              status: current.appointmentStatus ?? 'active',
            },
            getPersistedPayment(current),
            true,
          )
        )
      }
      throw new Error('A consulta foi criada mas a proposta não pôde ser finalizada.')
    }
    return toConfirmationResult(appointment, getPersistedPayment(persisted), recovered)
  } catch (error) {
    const failureCode = getErrorCode(error)
    if (appointment && failureCode === 'PAYMENT_UNAVAILABLE') {
      const cancelled = await cancelAppointment(appointment.id, scope.tenantSlug)
      if (cancelled) await promoteWaitlistAfterCancellation(scope.tenantSlug, cancelled)
      const failed = await markAppointmentProposalPaymentFailed(
        scope,
        proposalId,
        appointment,
        claimed.claimToken ?? '',
      )
      if (failed) return { confirmado: false, code: 'PAYMENT_UNAVAILABLE' }
      const current = await findAppointmentProposal(scope, proposalId)
      if (current?.status === 'payment_failed') {
        return { confirmado: false, code: 'PAYMENT_UNAVAILABLE' }
      }
    }

    const currentAppointment = appointment ?? (await recoverCreatedAppointment(scope, claimed))
    await releaseAppointmentProposalClaim(
      scope,
      proposalId,
      claimed.claimToken ?? '',
      currentAppointment !== null,
    )
    logger.error(
      {
        event: 'appointment-proposal.confirmation_work_failed',
        tenantSlug: scope.tenantSlug,
        proposalId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        errorCode: failureCode,
      },
      'Proposal confirmation work failed; retry can resume safely',
    )
    return {
      confirmado: false,
      code:
        failureCode === 'PAYMENT_UNAVAILABLE' ||
        failureCode === 'SLOT_UNAVAILABLE' ||
        failureCode === 'CALENDAR_UNAVAILABLE' ||
        failureCode === 'MISSING_FREEBUSY_SCOPE' ||
        failureCode === 'CALENDAR_RECONNECTION_REQUIRED' ||
        failureCode === 'ELIGIBILITY_REQUIRED'
          ? failureCode
          : 'POST_CONFIRMATION_FAILED',
      ...(error instanceof Error ? { mensagem: error.message } : {}),
    }
  }
}

export async function invalidatePendingForNewUserTurn(
  scope: ProposalScope,
  literalUserTurn: string,
): Promise<'unchanged' | 'invalidated' | 'confirming'> {
  if (isUnambiguousProposalAffirmation(literalUserTurn)) return 'unchanged'
  if (
    !isUnambiguousProposalRefusal(literalUserTurn) &&
    !isProposalSelectionChange(literalUserTurn)
  ) {
    return 'unchanged'
  }
  const state = await invalidateCurrentProposal(scope)
  return state === 'none' ? 'unchanged' : state
}

export { invalidatePendingAppointmentProposal }
