import type { Message, ChatChunk } from '@shared/types'
import { apiFetch } from './http'

export interface BookingProposalSummary {
  servico: string
  profissional: string
  data: string
  hora: string
  unidade?: string
  morada?: string
  especialidade?: string
}

export interface BookingProposal {
  id: string
  resumo: BookingProposalSummary
  expiresAt?: string
}

export type BookingProposalConfirmation =
  | {
      status: 'active'
      consultaId?: string
    }
  | {
      status: 'pending_payment'
      consultaId?: string
      checkoutUrl?: string
      instructions?: string
      expiryMinutes?: number
    }

export type ChatStreamChunk = ChatChunk & {
  proposta?: BookingProposal
  error?: string
}

export type ScheduleOptionAction = {
  tipo: 'selecionar_horario' | 'ver_mais'
  data: string
  hora?: string
  scheduleOfferId?: string
}

export type BookingProposalErrorKind = 'expired' | 'slot-unavailable' | 'generic'

export class BookingProposalError extends Error {
  constructor(readonly kind: BookingProposalErrorKind) {
    super(kind)
    this.name = 'BookingProposalError'
  }
}

export interface PaymentStatus {
  status: 'pending' | 'paid' | 'expired' | 'cancelled' | 'failed' | 'reconciliation_required'
  appointment?: {
    date: string
    time: string
    professional?: string
    service?: string
    unit?: string
  }
}

export async function getPaymentStatus(
  tenant: string,
  appointmentId: string,
  sessionId: string,
  signal?: AbortSignal,
): Promise<PaymentStatus> {
  const res = await apiFetch(
    tenant,
    `/api/payments/${encodeURIComponent(tenant)}/status/${encodeURIComponent(appointmentId)}?sessionId=${encodeURIComponent(sessionId)}`,
    'chat',
    { signal, cache: 'no-store' },
  )
  const body = (await res.text()).trim()
  let parsed: unknown = null
  try { parsed = body ? JSON.parse(body) : null } catch { parsed = null }
  if (!res.ok || !isRecord(parsed) || typeof parsed['status'] !== 'string') {
    throw new Error(`Payment status unavailable: ${res.status}`)
  }
  const status = parsed['status']
  if (!['pending', 'paid', 'expired', 'cancelled', 'failed', 'reconciliation_required'].includes(status)) {
    throw new Error('Invalid payment status')
  }
  const appointment = parsed['appointment']
  return {
    status: status as PaymentStatus['status'],
    ...(isRecord(appointment) && typeof appointment['date'] === 'string' && typeof appointment['time'] === 'string'
      ? {
          appointment: {
            date: appointment['date'],
            time: appointment['time'],
            ...(typeof appointment['professional'] === 'string' ? { professional: appointment['professional'] } : {}),
            ...(typeof appointment['service'] === 'string' ? { service: appointment['service'] } : {}),
            ...(typeof appointment['unit'] === 'string' ? { unit: appointment['unit'] } : {}),
          },
        }
      : {}),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseBookingProposal(value: unknown): BookingProposal | undefined {
  if (!isRecord(value) || typeof value['id'] !== 'string' || !value['id']) return undefined
  const summary = value['resumo']
  if (
    !isRecord(summary) ||
    typeof summary['servico'] !== 'string' ||
    typeof summary['profissional'] !== 'string' ||
    typeof summary['data'] !== 'string' ||
    typeof summary['hora'] !== 'string'
  ) {
    return undefined
  }

  const expiresAt = value['expiresAt']
  if (
    expiresAt !== undefined &&
    (typeof expiresAt !== 'string' || Number.isNaN(Date.parse(expiresAt)))
  ) {
    return undefined
  }

  return {
    id: value['id'],
    resumo: {
      servico: summary['servico'],
      profissional: summary['profissional'],
      data: summary['data'],
      hora: summary['hora'],
      ...(typeof summary['unidade'] === 'string' ? { unidade: summary['unidade'] } : {}),
      ...(typeof summary['morada'] === 'string' ? { morada: summary['morada'] } : {}),
      ...(typeof summary['especialidade'] === 'string'
        ? { especialidade: summary['especialidade'] }
        : {}),
    },
    ...(typeof expiresAt === 'string' ? { expiresAt } : {}),
  }
}

function parseChatChunk(value: unknown): ChatStreamChunk {
  if (!isRecord(value) || typeof value['done'] !== 'boolean') {
    throw new Error('Invalid chat stream event')
  }
  const delta = value['delta']
  if (delta !== undefined && typeof delta !== 'string') {
    throw new Error('Invalid chat stream event')
  }
  const proposalValue = value['proposta']
  const proposta = proposalValue === undefined ? undefined : parseBookingProposal(proposalValue)
  if (proposalValue !== undefined && !proposta) {
    throw new Error('Invalid booking proposal in chat stream')
  }
  const error = value['error']
  if (error !== undefined && typeof error !== 'string') {
    throw new Error('Invalid chat stream event')
  }
  const optionsValue = value['opcoes']
  const opcoes = isRecord(optionsValue) ? (optionsValue as ChatChunk['opcoes']) : undefined

  return {
    delta: typeof delta === 'string' ? delta : '',
    done: value['done'],
    ...(proposta ? { proposta } : {}),
    ...(typeof error === 'string' ? { error } : {}),
    ...(opcoes ? { opcoes } : {}),
  }
}

function getBookingProposalError(status: number, code: unknown): BookingProposalErrorKind {
  if (status === 410 || code === 'PROPOSAL_EXPIRED' || code === 'BOOKING_PROPOSAL_EXPIRED') {
    return 'expired'
  }
  if (code === 'SLOT_UNAVAILABLE') return 'slot-unavailable'
  return 'generic'
}

async function postBookingProposalAction(
  tenant: string,
  proposalId: string,
  action: 'confirm' | 'invalidate',
  payload: { sessionId: string; motivo?: 'alterar' },
): Promise<BookingProposalConfirmation | void> {
  const response = await apiFetch(
    tenant,
    `/api/chat/${tenant}/booking-proposals/${encodeURIComponent(proposalId)}/${action}`,
    'chat',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  )

  if (!response.ok) {
    let code: unknown
    try {
      const body: unknown = await response.json()
      if (isRecord(body) && isRecord(body['error'])) code = body['error']['code']
    } catch {
      // Status codes are sufficient to classify the expected expired/conflict responses.
    }
    throw new BookingProposalError(getBookingProposalError(response.status, code))
  }

  let result: unknown
  try {
    result = await response.json()
  } catch {
    throw new BookingProposalError('generic')
  }
  const expectedFlag = action === 'confirm' ? 'confirmado' : 'invalidada'
  if (!isRecord(result) || result[expectedFlag] !== true) {
    throw new BookingProposalError('generic')
  }
  if (action === 'confirm') {
    const status = result['status']
    if (status !== undefined && status !== 'active' && status !== 'pending_payment') {
      throw new BookingProposalError('generic')
    }
    const consultaId = typeof result['consultaId'] === 'string' ? result['consultaId'] : undefined
    if (status === 'pending_payment') {
      const checkoutUrl = typeof result['checkoutUrl'] === 'string' ? result['checkoutUrl'] : undefined
      const instructions = typeof result['instructions'] === 'string' ? result['instructions'] : undefined
      const expiryMinutes =
        typeof result['expiryMinutes'] === 'number' &&
        Number.isFinite(result['expiryMinutes']) &&
        result['expiryMinutes'] > 0
          ? result['expiryMinutes']
          : undefined
      return {
        status: 'pending_payment',
        ...(consultaId ? { consultaId } : {}),
        ...(checkoutUrl ? { checkoutUrl } : {}),
        ...(instructions ? { instructions } : {}),
        ...(expiryMinutes ? { expiryMinutes } : {}),
      }
    }
    return { status: 'active', ...(consultaId ? { consultaId } : {}) }
  }
}

export async function confirmBookingProposal(
  tenant: string,
  proposalId: string,
  sessionId: string,
): Promise<BookingProposalConfirmation> {
  const result = await postBookingProposalAction(tenant, proposalId, 'confirm', { sessionId })
  if (!result) throw new BookingProposalError('generic')
  return result
}

export async function invalidateBookingProposal(
  tenant: string,
  proposalId: string,
  sessionId: string,
): Promise<void> {
  await postBookingProposalAction(tenant, proposalId, 'invalidate', { sessionId, motivo: 'alterar' })
}

export async function cancelPendingPayment(
  tenant: string,
  appointmentId: string,
  token: string,
): Promise<void> {
  const res = await apiFetch(
    tenant,
    `/api/payments/${tenant}/webhook/${encodeURIComponent(appointmentId)}/cancel`,
    'chat',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    },
  )
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(data?.error?.message ?? `Erro ao encerrar pagamento pendente: ${res.status}`)
  }
}

export interface FeedbackPayload {
  sessionId: string
  rating: 'up' | 'down'
  question: string
  answer: string
  ragChunks?: string[]
}

export async function submitFeedback(tenant: string, payload: FeedbackPayload): Promise<void> {
  await apiFetch(tenant, `/api/feedback/${tenant}`, 'chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  // fire-and-forget — errors are silently ignored to not disrupt chat UX
}

export interface StreamResult {
  sessionId: string
  ragSources: string[]
  stream: AsyncGenerator<ChatStreamChunk>
}

export async function streamMessage(
  tenant: string,
  message: Message,
  sessionId?: string,
  consentGiven = false,
  clientCapabilities: readonly string[] = ['options'],
): Promise<StreamResult> {
  const body: Record<string, unknown> = { messages: [message] }
  if (sessionId !== undefined) body['sessionId'] = sessionId
  if (consentGiven) body['consentGiven'] = true
  body['clientCapabilities'] = clientCapabilities

  const res = await apiFetch(tenant, `/api/chat/${tenant}`, 'chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  const responseSessionId = res.headers.get('x-session-id') ?? ''
  const ragSourcesHeader = res.headers.get('x-rag-sources') ?? ''
  const ragSources = ragSourcesHeader ? ragSourcesHeader.split(',').filter(Boolean) : []

  if (!res.ok || !res.body) {
    const err = (await res.json()) as { error: { message: string } }
    throw new Error(err.error.message)
  }

  const reader = res.body.getReader()

  async function* gen(): AsyncGenerator<ChatStreamChunk> {
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const events = buffer.split('\n\n')
        buffer = events.pop() ?? ''
        for (const event of events) {
          const line = event.replace(/^data: /, '').trim()
          if (!line) continue
          const chunk = parseChatChunk(JSON.parse(line) as unknown)
          yield chunk
        }
      }
    } finally {
      reader.releaseLock()
    }
  }

  return { sessionId: responseSessionId, ragSources, stream: gen() }
}

export async function selectScheduleOption(
  tenant: string,
  sessionId: string,
  action: ScheduleOptionAction,
): Promise<StreamResult> {
  const res = await apiFetch(tenant, `/api/chat/${tenant}/options/select`, 'chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, ...action }),
  })
  const responseSessionId = res.headers.get('x-session-id') ?? sessionId
  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(err?.error?.message ?? `Não foi possível seleccionar o horário (${res.status})`)
  }
  const reader = res.body.getReader()
  async function* gen(): AsyncGenerator<ChatStreamChunk> {
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const events = buffer.split('\n\n')
        buffer = events.pop() ?? ''
        for (const event of events) {
          const line = event.replace(/^data: /, '').trim()
          if (line) yield parseChatChunk(JSON.parse(line) as unknown)
        }
      }
    } finally {
      reader.releaseLock()
    }
  }
  return { sessionId: responseSessionId, ragSources: [], stream: gen() }
}
