import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { v4 as uuidv4 } from 'uuid'
import { getTenant } from '@services/tenant.service'
import {
  evaluateOperationalResponse,
  extractExplicitCatalogIntent,
} from '@services/operational-catalog.service'
import { getOperationalCatalog } from '@repositories/operational-catalog.repository'
import { streamChat } from '@services/llm.service'
import { isAbortError } from '@core/abort'
import { detectSessionLanguage } from '@services/language.service'
import { assembleContext } from '@services/context-assembly.service'
import {
  getSessionActorBinding,
  getHistory,
  appendMessage,
  getSessionChannel,
  getSessionConsent,
  recordSessionConsent,
  getSessionJourney,
  updateSessionJourney,
  claimPendingAppointmentTime,
  type SessionJourneyState,
} from '@repositories/session.repository'
import { getTools } from '../tools/registry'
import { routeMessage } from '@core/agent-router'
import { logger } from '../logger'
import { asyncRoute } from '@core/async-route'
import type { ChatChunk, Message, TenantConfig, ToolCall } from '@shared/types'
import {
  getCurrentProposal,
  invalidateCurrentProposal,
  invalidateProposal,
  invalidatePendingForNewUserTurn,
} from '@services/appointment-proposal.service'
import type { ProposalScope } from '@repositories/appointment-proposal.repository'
import { isUnambiguousProposalAffirmation } from '@services/appointment-proposal.service'
import { calcularDataFn, confirmProposalAtTransportBoundary } from '../tools/agenda.tool'
import {
  extractNaturalTimeSelection,
  extractStrictTimeSelection,
  normalizeAppointmentTime,
} from '@utils/appointment-time'
import { env } from '../env'
import { agendaTool } from '../tools/agenda.tool'
import { buildClickableScheduleOptions } from '@services/clickable-options.service'
import {
  paymentStateContext,
  paymentStateNotice,
  paymentStateNoticeKey,
  resolveSessionPaymentState,
  type SessionPaymentState,
} from '@services/payment/session-payment-state.service'
import { cancelPendingPaymentBooking } from '@services/payment/payment.service'
import { getPatientProfile } from '@repositories/patient-profile.repository'
import { extractStandalonePatientName, patientNamesMatch } from '@services/patient-identity.service'
import {
  bookingOrchestratorEnabled,
  resolveDeterministicCatalogSelection,
  logBookingOrchestratorResult,
  resolveBookingContext,
  persistBookingScheduleOffer,
  getBookingScheduleOffer,
  classifyBookingToolResult,
  nextBookingFailureCount,
  type BookingOrchestratorCode,
} from '@services/booking-orchestrator.service'

// SEC-016: mergeParams exposes req.params['tenant'] set by app.use('/chat/:tenant', ...)
const router = Router({ mergeParams: true })

const ChatBodySchema = z.object({
  messages: z
    .array(
      z.object({
        // SEC-022: only 'user' accepted — clients never send assistant turns; eliminates history poisoning vector
        role: z.enum(['user']),
        content: z.string().min(1).max(4000),
      }),
    )
    .min(1)
    .max(50),
  sessionId: z.string().uuid().optional(),
  consentGiven: z.literal(true).optional(),
  clientCapabilities: z
    .array(z.enum(['options']))
    .max(10)
    .optional(),
})

const ScheduleOptionActionSchema = z.discriminatedUnion('tipo', [
  z
    .object({
      sessionId: z.string().uuid(),
      tipo: z.literal('selecionar_horario'),
      data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      hora: z.string().regex(/^\d{2}:\d{2}$/),
      scheduleOfferId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().uuid(),
      tipo: z.literal('ver_mais'),
      data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      scheduleOfferId: z.string().uuid().optional(),
    })
    .strict(),
])

const ProposalConfirmBodySchema = z
  .object({
    sessionId: z.string().uuid(),
  })
  .strict()
const ProposalInvalidateBodySchema = z
  .object({
    sessionId: z.string().uuid(),
    motivo: z.enum(['alterar', 'cancelar']).optional(),
  })
  .strict()
const ProposalIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

type ChatRequestData = z.infer<typeof ChatBodySchema>

interface PreparedChatRequest {
  tenantSlug: string
  requestData: ChatRequestData
  sessionId: string
  actorKey: string
}

interface ChatContextResult {
  history: Message[]
  turnMessages: Message[]
  allMessages: Message[]
  context: string
  ragSources: string[]
  injectionDetected: boolean
}

interface StreamSuccessContext {
  config: TenantConfig
  sessionId: string
  turnMessages: Message[]
  context: string
  ragSources: string[]
  allMessages: Message[]
}

function resolveActorKey(
  _req: Request,
  res: Response,
  tenantSlug: string,
  sessionId: string,
): string {
  const actorKey = resLocalsActorKey(res.locals)
  if (actorKey) return actorKey
  return `public-legacy:${tenantSlug}:${sessionId}`
}

function isAdminActor(res: Response): boolean {
  return (
    res.locals['actorType'] === 'admin' ||
    (typeof res.locals['actorKey'] === 'string' && res.locals['actorKey'].startsWith('admin:'))
  )
}

function resLocalsActorKey(locals: Record<string, unknown>): string | undefined {
  const actorKey = locals['actorKey']
  return typeof actorKey === 'string' ? actorKey : undefined
}

function sameMessage(left: Message, right: Message): boolean {
  return left.role === right.role && left.content === right.content
}

function startsWithHistory(messages: Message[], history: Message[]): boolean {
  return history.every((message, index) => sameMessage(message, messages[index]!))
}

function resolveTurnMessages(messages: Message[], history: Message[]): Message[] {
  if (history.length === 0 || messages.length === 1) return messages

  if (messages.length > history.length && startsWithHistory(messages, history)) {
    return messages.slice(history.length)
  }

  const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user')
  return lastUserMessage ? [lastUserMessage] : messages
}

function getLastUserMessage(messages: Message[]): Message | undefined {
  return [...messages].reverse().find((message) => message.role === 'user')
}

function extractPendingOtpCode(
  text: string | undefined,
  journey: Awaited<ReturnType<typeof getSessionJourney>>,
): string | null {
  if (
    !text ||
    !journey ||
    journey.currentStage !== 'otp_pending' ||
    journey.isPhoneVerified === true ||
    !journey.normalizedPhone
  ) {
    return null
  }
  const candidate = text.trim()
  return /^\d{6}$/.test(candidate) ? candidate : null
}

function otpTransportMessage(result: unknown, verified: boolean): string {
  if (verified) {
    const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : null
    if (record?.nomeConflito === true && typeof record.mensagem === 'string') return record.mensagem
    return 'Identidade verificada com sucesso. Vou retomar a sua marcação.'
  }
  const motivoValue =
    result && typeof result === 'object' ? (result as Record<string, unknown>).motivo : undefined
  const motivo = typeof motivoValue === 'string' ? motivoValue : null
  return motivo
    ? `Não foi possível validar o código. ${motivo}`
    : 'Não foi possível validar o código. Confirme o código recebido ou peça um novo código.'
}

export function otpResumeMissingScheduleMessage(
  journey: { resolvedDate?: string | null; resolvedTime?: string | null } | null,
): string {
  const missingDate = !journey?.resolvedDate
  const missingTime = !journey?.resolvedTime
  if (missingDate && missingTime)
    return 'Identidade verificada com sucesso. Para continuar, indique a data e o horário que prefere para a consulta.'
  if (missingDate)
    return 'Identidade verificada com sucesso. Para continuar, indique a data que prefere para a consulta.'
  if (missingTime)
    return 'Identidade verificada com sucesso. Para continuar, indique o horário que prefere para a consulta.'
  return 'Identidade verificada com sucesso. Vou retomar a sua marcação.'
}

function getLastAssistantMessage(messages: Message[]): Message | undefined {
  return [...messages].reverse().find((message) => message.role === 'assistant')
}

function assistantRequestedBookingConfirmation(messages: Message[]): boolean {
  const content = getLastAssistantMessage(messages)?.content ?? ''
  return /(?:confirma(?:r)?\s+(?:a\s+)?marca[cç][aã]o|confirma(?:r)?\s+proposta|proposta\s+(?:expirou|pendente|foi invalidada))/i.test(
    content,
  )
}

function assistantRequestedCatalogInput(messages: Message[]): boolean {
  const content = getLastAssistantMessage(messages)?.content ?? ''
  return /qual servi[cç]o|em que unidade|qual unidade/i.test(content)
}

function isClarificationQuestion(text: string): boolean {
  return /\bpor\s+qu[eê]\b|\bporque\b|\bcomo\b|\bquais?\s+hor[aá]rios?\b/i.test(text)
}

function isAmbiguousCatalogAnswer(text: string): boolean {
  return /\b(?:n[aã]o\s+sei|n[aã]o\s+consigo\s+escolher|tanto\s+faz|qualquer\s+um|qualquer\s+uma|indiferente|n[aã]o\s+importa)\b/i.test(
    text,
  )
}

function assistantRepeatedProposalGuard(messages: Message[]): boolean {
  return /Não foi possível preparar uma proposta real para esse horário/i.test(
    getLastAssistantMessage(messages)?.content ?? '',
  )
}

function extractDateReference(text: string | undefined): string | undefined {
  if (!text) return undefined
  // JavaScript's `\b` is ASCII-word based. It therefore does not recognize the
  // boundary after the accented final character in `amanhã`/`terça`, causing
  // valid Portuguese date phrases to fall through to the LLM. Normalize only
  // for extraction; the date calculator accepts the accent-free references.
  const normalized = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
  const match = normalized.match(
    /(?:^|[^a-z0-9])(depois de amanha|hoje|amanha|proxima semana|semana que vem|segunda(?:-feira)?|terca(?:-feira)?|quarta(?:-feira)?|quinta(?:-feira)?|sexta(?:-feira)?|sabado|domingo|\d{4}-\d{2}-\d{2})(?=$|[^a-z0-9])/i,
  )
  return match?.[1]
}

function respondBadRequest(res: Response, message: string): void {
  res.status(400).json({ error: { code: 'BAD_REQUEST', message } })
}

function respondSessionForbidden(res: Response): void {
  res
    .status(403)
    .json({ error: { code: 'FORBIDDEN', message: 'sessionId não pertence ao actor autenticado' } })
}

type ScheduleOptionJourneyIds = {
  resolvedUnitId?: string | null | undefined
  resolvedSpecialtyId?: string | null | undefined
  resolvedProfessionalId?: string | null | undefined
  resolvedServiceId?: string | null | undefined
  pendingUnitId?: string | null | undefined
  pendingSpecialtyId?: string | null | undefined
  pendingProfessionalId?: string | null | undefined
  pendingServiceId?: string | null | undefined
}

type ScheduleOptionJourneyState = ScheduleOptionJourneyIds & {
  patientName?: string | null | undefined
  resolvedDate?: string | null | undefined
  resolvedTime?: string | null | undefined
}

function scheduleOptionTraceId(req: Request): string {
  return (req as Request & { id?: string }).id ?? 'unknown'
}

function scheduleOptionJourneyIds(journey: ScheduleOptionJourneyIds): ScheduleOptionJourneyIds {
  return {
    resolvedUnitId: journey.resolvedUnitId,
    resolvedSpecialtyId: journey.resolvedSpecialtyId,
    resolvedProfessionalId: journey.resolvedProfessionalId,
    resolvedServiceId: journey.resolvedServiceId,
    pendingUnitId: journey.pendingUnitId,
    pendingSpecialtyId: journey.pendingSpecialtyId,
    pendingProfessionalId: journey.pendingProfessionalId,
    pendingServiceId: journey.pendingServiceId,
  }
}

function scheduleOptionMissingFields(journey: ScheduleOptionJourneyState): string[] {
  const missing: string[] = []
  if (!journey.patientName) missing.push('patientName')
  if (!journey.resolvedUnitId) missing.push('resolvedUnitId')
  if (!journey.resolvedSpecialtyId) missing.push('resolvedSpecialtyId')
  if (!journey.resolvedProfessionalId) missing.push('resolvedProfessionalId')
  if (!journey.resolvedServiceId) missing.push('resolvedServiceId')
  if (!journey.resolvedDate) missing.push('resolvedDate')
  if (!journey.resolvedTime) missing.push('resolvedTime')
  return missing
}

function safeScheduleOptionReason(result: Record<string, unknown>): string {
  const candidate = result.resultCode ?? result.code ?? result.error ?? result.motivo
  if (typeof candidate !== 'string') return 'tool_rejected_without_reason'
  return candidate.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 120) || 'tool_rejected_without_reason'
}

function scheduleOptionDiagnostic(
  req: Request,
  tenantSlug: string,
  sessionId: string,
  journeyIds: ScheduleOptionJourneyIds,
  journeyState: ScheduleOptionJourneyState,
  result: Record<string, unknown>,
): Record<string, unknown> {
  const proposalCreated = typeof result.propostaId === 'string' && result.propostaId.length > 0
  return {
    event: 'chat.schedule_option.reserve_result',
    traceId: scheduleOptionTraceId(req),
    release: process.env.RELEASE_SHA ?? 'unknown',
    stage: 'schedule_option.reserve',
    tenantSlug,
    sessionId,
    journeyIdsBeforeCall: scheduleOptionJourneyIds(journeyIds),
    resultCode: proposalCreated ? 'OK' : safeScheduleOptionReason(result),
    reason: proposalCreated ? 'proposal_created' : safeScheduleOptionReason(result),
    missingFields: scheduleOptionMissingFields(journeyState),
    ...(typeof result.calendarStatus === 'string' ? { calendarStatus: result.calendarStatus } : {}),
  }
}

function prepareChatRequest(req: Request, res: Response): PreparedChatRequest | null {
  const tenantSlug = req.params['tenant']
  if (!tenantSlug) {
    respondBadRequest(res, 'Tenant slug is required')
    return null
  }

  const parsed = ChatBodySchema.safeParse(req.body)
  if (!parsed.success) {
    respondBadRequest(res, parsed.error.issues.map((issue) => issue.message).join('; '))
    return null
  }

  const sessionId = parsed.data.sessionId ?? uuidv4()
  const actorKey = resolveActorKey(req, res, tenantSlug, sessionId)

  return {
    tenantSlug,
    requestData: parsed.data,
    sessionId,
    actorKey,
  }
}

async function validateSessionBinding(
  res: Response,
  sessionId: string,
  tenantSlug: string,
  actorKey: string,
): Promise<boolean> {
  const binding = await getSessionActorBinding(sessionId, tenantSlug)
  if (binding && binding.actorKey !== actorKey) {
    respondSessionForbidden(res)
    return false
  }

  return true
}

async function buildChatContext(
  sessionId: string,
  tenantSlug: string,
  actorKey: string,
  config: StreamSuccessContext['config'],
  messages: Message[],
): Promise<ChatContextResult | null> {
  const history = await getHistory(sessionId, tenantSlug, actorKey)
  const turnMessages = resolveTurnMessages(messages, history)
  if (turnMessages.length === 0) return null

  const lastUserMessage = getLastUserMessage(turnMessages)
  if (!lastUserMessage) {
    return {
      history,
      turnMessages,
      allMessages: [...history, ...turnMessages],
      context: '',
      ragSources: [],
      injectionDetected: false,
    }
  }

  const assembly = await assembleContext(lastUserMessage.content, tenantSlug, config)
  return {
    history,
    turnMessages,
    allMessages: [...history, ...turnMessages],
    context: assembly.context,
    ragSources: assembly.ragSources,
    injectionDetected: assembly.injectionDetected,
  }
}

/**
 * Captures only catalog entities explicitly present in the current user turn. Identity/OTP turns
 * produce an empty intent and therefore leave this state untouched. The state is deliberately
 * persisted before the LLM runs so a post-OTP tool call cannot lose the professional selected by
 * the patient or inherit a specialty from an older session message.
 */
export async function capturePendingCatalogIntent(
  sessionId: string,
  tenantSlug: string,
  userTurn: string | undefined,
): Promise<ReturnType<typeof extractExplicitCatalogIntent> | null> {
  if (!userTurn) return null
  const catalog = await getOperationalCatalog(tenantSlug)
  if (!catalog) return null
  const intent = extractExplicitCatalogIntent(catalog, userTurn)
  if (!intent.professionalId && !intent.specialtyId && !intent.unitId && !intent.serviceId)
    return null

  const existing = await getSessionJourney(sessionId, tenantSlug)
  const hasNewProfessional = Boolean(intent.professionalId)
  await updateSessionJourney(sessionId, tenantSlug, undefined, {
    ...(hasNewProfessional ? { pendingProfessionalId: intent.professionalId } : {}),
    ...(intent.specialtyId ? { pendingSpecialtyId: intent.specialtyId } : {}),
    ...(intent.unitId ? { pendingUnitId: intent.unitId } : {}),
    ...(intent.serviceId ? { pendingServiceId: intent.serviceId } : {}),
    ...(hasNewProfessional && !intent.specialtyId ? { pendingSpecialtyId: null } : {}),
    ...(hasNewProfessional && !intent.unitId ? { pendingUnitId: null } : {}),
    ...(hasNewProfessional && !intent.serviceId ? { pendingServiceId: null } : {}),
    ...(hasNewProfessional
      ? {
          pendingTime: null,
          pendingTimeDate: null,
          pendingTimeExpiresAt: null,
          pendingTimeAttempts: null,
          resolvedDate: null,
          resolvedTime: null,
          pendingPaymentReplacementAppointmentId: null,
          pendingPaymentReplacementDate: null,
          pendingPaymentReplacementTime: null,
          pendingPaymentReplacementExpiresAt: null,
        }
      : {}),
    ...(hasNewProfessional
      ? {
          resolvedProfessionalId: null,
          resolvedSpecialtyId: null,
          resolvedUnitId: null,
          resolvedServiceId: null,
        }
      : {}),
    ...(intent.specialtyId && !hasNewProfessional && !existing?.pendingProfessionalId
      ? { pendingProfessionalId: null }
      : {}),
    pendingCatalogIntentUpdatedAt: new Date(),
  })
  return intent
}

type PendingBookingResolution =
  | { kind: 'ready'; journey: NonNullable<Awaited<ReturnType<typeof getSessionJourney>>> }
  | { kind: 'needs-input'; message: string }

/** Resolve the explicit professional path without allowing the LLM to invent a fallback doctor. */
export function resolvePendingBookingContext(
  catalog: NonNullable<Awaited<ReturnType<typeof getOperationalCatalog>>>,
  journey: NonNullable<Awaited<ReturnType<typeof getSessionJourney>>>,
): PendingBookingResolution | null {
  const professionalId = journey.pendingProfessionalId ?? journey.resolvedProfessionalId
  if (!professionalId) return null
  const professional = catalog.professionals.find(
    (candidate) => candidate.id === professionalId && candidate.active,
  )
  if (!professional) {
    return {
      kind: 'needs-input',
      message:
        'Não encontrei esse profissional ativo no catálogo. Posso encaminhar para a clínica.',
    }
  }

  const specialty = catalog.specialties.find(
    (candidate) => candidate.id === professional.specialtyId && candidate.active,
  )
  if (!specialty) {
    return {
      kind: 'needs-input',
      message:
        'A especialidade desse profissional não está ativa no catálogo. Posso encaminhar para a clínica.',
    }
  }

  const units = professional.unitIds
    .map((id) => catalog.units.find((candidate) => candidate.id === id && candidate.active))
    .filter((unit): unit is NonNullable<typeof unit> => Boolean(unit))
  const selectedUnitId = journey.pendingUnitId ?? journey.resolvedUnitId
  const selectedUnit = selectedUnitId
    ? units.find((unit) => unit.id === selectedUnitId)
    : units.length === 1
      ? units[0]
      : undefined
  if (!selectedUnit) {
    return {
      kind: 'needs-input',
      message:
        units.length > 0
          ? `Em que unidade pretende marcar com ${professional.name}? Opções: ${units.map((unit) => unit.name).join('; ')}.`
          : 'Esse profissional não tem uma unidade ativa no catálogo. Posso encaminhar para a clínica.',
    }
  }

  const offers = catalog.offers.filter(
    (offer) =>
      offer.active &&
      !offer.eligibilityRequired &&
      offer.professionalId === professional.id &&
      offer.specialtyId === specialty.id &&
      offer.unitId === selectedUnit.id,
  )
  const serviceIds = [...new Set(offers.map((offer) => offer.serviceId))]
  const requestedServiceId = journey.pendingServiceId ?? journey.resolvedServiceId
  const selectedServiceId =
    requestedServiceId && serviceIds.includes(requestedServiceId)
      ? requestedServiceId
      : serviceIds.length === 1
        ? serviceIds[0]
        : undefined
  if (!selectedServiceId) {
    const serviceNames = serviceIds
      .map((id) => catalog.services.find((service) => service.id === id)?.name)
      .filter((name): name is string => Boolean(name))
    return {
      kind: 'needs-input',
      message:
        serviceNames.length > 0
          ? `Qual serviço pretende marcar com ${professional.name}: ${serviceNames.join(' ou ')}?`
          : `Não encontrei um serviço elegível para ${professional.name} nessa unidade. Posso encaminhar para a clínica.`,
    }
  }

  const resolved = {
    resolvedProfessionalId: professional.id,
    resolvedSpecialtyId: specialty.id,
    resolvedUnitId: selectedUnit.id,
    resolvedServiceId: selectedServiceId,
  }
  return { kind: 'ready', journey: { ...journey, ...resolved } }
}

function setSseHeaders(res: Response, sessionId: string, ragSources: string[]): void {
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Session-Id', sessionId)

  if (ragSources.length > 0) {
    const sanitizedSources = ragSources
      .map((source) => source.replace(/[^\x21-\x7E]/g, '').slice(0, 100))
      .filter(Boolean)
    if (sanitizedSources.length > 0) {
      res.setHeader('X-Rag-Sources', sanitizedSources.join(','))
    }
  }

  res.flushHeaders()
}

async function persistConversation(
  sessionId: string,
  tenantSlug: string,
  actorKey: string,
  turnMessages: Message[],
  assistantContent: string,
): Promise<boolean> {
  let conflictInTurn = false
  for (const message of turnMessages) {
    // SEC-021: never persist assistant messages originating from the client
    if (message.role !== 'user') continue
    const result = await appendMessage(sessionId, tenantSlug, actorKey, message)
    if (result === 'conflict') {
      conflictInTurn = true
      break
    }
  }

  if (!assistantContent) {
    return conflictInTurn
  }

  const result = await appendMessage(sessionId, tenantSlug, actorKey, {
    role: 'assistant',
    content: assistantContent,
  })

  return conflictInTurn || result === 'conflict'
}

function writeSessionConflictEvent(res: Response): void {
  res.write(`data: ${JSON.stringify({ done: true, error: 'SESSION_CONFLICT' })}\n\n`)
}

function proposalConfirmationText(result: unknown): string {
  if (result && typeof result === 'object') {
    const data = result as Record<string, unknown>
    if (data['confirmado'] === true) {
      if (typeof data['mensagem'] === 'string') return data['mensagem']
      if (data['status'] === 'pending_payment') {
        return 'A pré-marcação foi criada e está pendente de pagamento. A consulta ainda não está confirmada.'
      }
      const code = data['consultaId']
      return typeof code === 'string'
        ? `Consulta confirmada. Código: ${code}.`
        : 'Consulta confirmada.'
    }
    if (data['code'] === 'PROPOSAL_EXPIRED')
      return 'A proposta expirou. Podemos preparar uma nova opção.'
    if (data['code'] === 'PROPOSAL_CONFIRMATION_IN_PROGRESS')
      return 'A confirmação ainda está a ser processada.'
  }
  return 'Não foi possível confirmar a proposta. Podemos preparar uma nova opção.'
}

function bookingHumanFallbackText(config: StreamSuccessContext['config']): string {
  const contact = config.agent?.humanHandoff?.fallbackContact
  return contact
    ? `Não consegui validar esta marcação após duas tentativas. Contacte a clínica através de ${contact}.`
    : 'Não consegui validar esta marcação após duas tentativas. Contacte directamente a clínica.'
}

function writeOptionSseResponse(
  res: Response,
  sessionId: string,
  message: string,
  options?: ReturnType<typeof buildClickableScheduleOptions>,
  proposal?: Record<string, unknown>,
  bookingCode?: string,
): void {
  setSseHeaders(res, sessionId, [])
  res.write(
    `data: ${JSON.stringify({ delta: message, done: false, ...(options ? { opcoes: options } : {}), ...(proposal ? { proposta: proposal } : {}), ...(bookingCode ? { bookingCode } : {}) })}\n\n`,
  )
  res.write(`data: ${JSON.stringify({ delta: '', done: true })}\n\n`)
  res.end()
}

interface OrchestratedAvailability {
  record: Record<string, unknown>
  slots: string[]
  offer?: Awaited<ReturnType<typeof persistBookingScheduleOffer>>
  code: BookingOrchestratorCode
}

async function resolveOrchestratedAvailability(input: {
  tenantSlug: string
  tenantConfig: TenantConfig
  sessionId: string
  actorKey: string
  journey: SessionJourneyState
  date: string
  scheduleOfferId?: string
  requestedTime?: string
}): Promise<OrchestratedAvailability> {
  const availability = await agendaTool.handler({
    function: 'buscar_disponibilidade',
    arguments: {
      data: input.date,
      professionalId: input.journey.resolvedProfessionalId,
      forceFresh: true,
      allowIncompleteContext: true,
    },
    tenantSlug: input.tenantSlug,
    tenantConfig: input.tenantConfig,
    sessionId: input.sessionId,
    actorKey: input.actorKey,
    channel: 'web',
    userTurnText: '',
  })
  const record =
    availability && typeof availability === 'object'
      ? (availability as Record<string, unknown>)
      : {}
  const outcome = classifyBookingToolResult(record)
  if (outcome.code === 'EXTERNAL_SERVICE_ERROR' || outcome.code === 'TIME_SLOT_UNAVAILABLE') {
    return { record, slots: [], code: outcome.code }
  }
  const slots = Array.isArray(record.horarios)
    ? record.horarios
        .map((item) =>
          item && typeof item === 'object' ? (item as Record<string, unknown>).horario : undefined,
        )
        .filter((value): value is string => typeof value === 'string')
    : []
  if (input.requestedTime && slots.length === 0) {
    return { record, slots, code: 'TIME_SLOT_UNAVAILABLE' }
  }
  const existingOffer = input.scheduleOfferId
    ? await getBookingScheduleOffer(input.tenantSlug, input.sessionId, input.scheduleOfferId)
    : null
  if (
    existingOffer &&
    existingOffer.date === input.date &&
    existingOffer.unitId === input.journey.resolvedUnitId &&
    existingOffer.specialtyId === input.journey.resolvedSpecialtyId &&
    existingOffer.professionalId === input.journey.resolvedProfessionalId &&
    existingOffer.serviceId === input.journey.resolvedServiceId
  ) {
    return { record, slots, offer: existingOffer, code: outcome.code }
  }
  const offer = await persistBookingScheduleOffer({
    tenantSlug: input.tenantSlug,
    sessionId: input.sessionId,
    unitId: input.journey.resolvedUnitId!,
    specialtyId: input.journey.resolvedSpecialtyId!,
    professionalId: input.journey.resolvedProfessionalId!,
    serviceId: input.journey.resolvedServiceId!,
    date: input.date,
    slots,
    origin: typeof record.calendarStatus === 'string' ? 'google_calendar' : 'catalog',
    timezone: input.tenantConfig.timezone ?? 'UTC',
  })
  logger.info(
    {
      event: 'booking_orchestrator.availability_result',
      tenantSlug: input.tenantSlug,
      sessionId: input.sessionId,
      bookingOrchestratorEnabled: true,
      scheduleOfferId: offer.scheduleOfferId,
      resultCode: outcome.code,
      reason: outcome.reason,
      optionsCount: slots.length,
      origin: typeof record.calendarStatus === 'string' ? 'google_calendar' : 'catalog',
    },
    'Booking availability resolved by server',
  )
  return { record, slots, offer, code: outcome.code }
}

function orchestratedAvailabilityText(
  journey: SessionJourneyState,
  slots: string[],
  clickable: boolean,
): string {
  if (slots.length === 0) {
    return 'Não há horários disponíveis para essa data. Indique outra data para continuar.'
  }
  if (clickable) {
    return 'Os horários disponíveis estão apresentados abaixo. Escolha uma das opções.'
  }
  return `Para a consulta com o profissional seleccionado em ${journey.resolvedDate}, os horários disponíveis são: ${slots.join(', ')}.`
}

export function scheduleOptionRequiresOtp(
  otpEnabled: boolean,
  journey: { isPhoneVerified?: boolean } | null,
): boolean {
  return otpEnabled && (!journey || journey.isPhoneVerified !== true)
}

async function handleScheduleOptionAction(req: Request, res: Response): Promise<void> {
  const parsed = ScheduleOptionActionSchema.safeParse(req.body)
  const tenant = z.string().min(1).max(100).safeParse(req.params['tenant'])
  if (!parsed.success || !tenant.success) {
    res
      .status(400)
      .json({ error: { code: 'BAD_REQUEST', message: 'Invalid schedule option action' } })
    return
  }
  const { sessionId, tipo, data } = parsed.data
  const tenantSlug = tenant.data
  const actorKey = resolveActorKey(req, res, tenantSlug, sessionId)
  if (isAdminActor(res)) {
    res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Admin sessions cannot select booking options' },
    })
    return
  }
  if (!(await validateSessionBinding(res, sessionId, tenantSlug, actorKey))) return
  if (!(await getSessionConsent(sessionId, tenantSlug, actorKey))) {
    res.status(403).json({
      error: { code: 'CONSENT_REQUIRED', message: 'Consent is required before booking actions' },
    })
    return
  }
  if ((await getSessionChannel(sessionId, tenantSlug)) !== 'web') {
    res
      .status(404)
      .json({ error: { code: 'OPTION_NOT_FOUND', message: 'Schedule option not found' } })
    return
  }
  const tenantResult = await getTenant(tenantSlug)
  if (!tenantResult.ok) {
    res
      .status(tenantResult.error.statusHttp)
      .json({ error: { code: tenantResult.error.code, message: tenantResult.error.message } })
    return
  }
  if (tenantResult.value.agent?.clickableOptions !== true) {
    res.status(404).json({
      error: { code: 'OPTIONS_DISABLED', message: 'Clickable schedule options are disabled' },
    })
    return
  }
  let journey = await getSessionJourney(sessionId, tenantSlug, actorKey)
  if (!journey || scheduleOptionRequiresOtp(env.OTP_ENABLED, journey)) {
    const preservedTime =
      tipo === 'selecionar_horario' ? normalizeAppointmentTime(parsed.data.hora) : null
    if (preservedTime?.ok) {
      await updateSessionJourney(sessionId, tenantSlug, actorKey, {
        pendingTime: preservedTime.time,
        pendingTimeDate: data,
        pendingTimeExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
        pendingTimeAttempts: 0,
        ...(parsed.data.scheduleOfferId ? { scheduleOfferId: parsed.data.scheduleOfferId } : {}),
      })
      journey = await getSessionJourney(sessionId, tenantSlug, actorKey)
    }
    writeOptionSseResponse(
      res,
      sessionId,
      'Para continuar, indique o seu número de telemóvel com indicativo do país. Depois de confirmar o código, retomo o horário escolhido.',
      undefined,
      undefined,
      'OTP_REQUIRED',
    )
    return
  }
  const catalog = await getOperationalCatalog(tenantSlug)
  const orchestrated =
    catalog && journey && bookingOrchestratorEnabled(tenantResult.value)
      ? resolveBookingContext({
          catalog,
          journey: { ...journey, resolvedDate: journey.resolvedDate ?? data },
          tenantSlug,
          channel: 'web',
          tenantConfig: tenantResult.value,
        })
      : null
  if (orchestrated) {
    logBookingOrchestratorResult(tenantSlug, orchestrated, {
      traceId: scheduleOptionTraceId(req),
      sessionId,
      bookingOrchestratorEnabled: bookingOrchestratorEnabled(tenantResult.value),
      ...(parsed.data.scheduleOfferId ? { scheduleOfferId: parsed.data.scheduleOfferId } : {}),
    })
    if (orchestrated.code === 'CONTEXT_INCOMPLETE') {
      const missing = orchestrated.missing[0]
      const question =
        missing === 'service'
          ? 'Qual serviço pretende marcar?'
          : missing === 'unit'
            ? 'Em que unidade pretende marcar?'
            : missing === 'date'
              ? 'Qual data prefere para a consulta?'
              : 'Indique o profissional, a especialidade ou a unidade que pretende.'
      writeOptionSseResponse(res, sessionId, question)
      return
    }
    journey = orchestrated.journey
    await updateSessionJourney(sessionId, tenantSlug, actorKey, {
      resolvedProfessionalId: journey.resolvedProfessionalId!,
      resolvedSpecialtyId: journey.resolvedSpecialtyId!,
      resolvedUnitId: journey.resolvedUnitId!,
      resolvedServiceId: journey.resolvedServiceId!,
      ...(journey.resolvedDate ? { resolvedDate: journey.resolvedDate } : {}),
    })
  }
  const pendingResolution = orchestrated
    ? null
    : catalog && journey
      ? resolvePendingBookingContext(catalog, journey)
      : null
  if (pendingResolution?.kind === 'ready') {
    journey = pendingResolution.journey
    await updateSessionJourney(sessionId, tenantSlug, actorKey, {
      resolvedProfessionalId: journey.resolvedProfessionalId!,
      resolvedSpecialtyId: journey.resolvedSpecialtyId!,
      resolvedUnitId: journey.resolvedUnitId!,
      resolvedServiceId: journey.resolvedServiceId!,
    })
  }
  const effectiveProfessionalId = journey.resolvedProfessionalId ?? journey.pendingProfessionalId
  if (pendingResolution?.kind === 'needs-input' && !effectiveProfessionalId) {
    writeOptionSseResponse(res, sessionId, pendingResolution.message)
    return
  }
  const availabilityDate = journey.resolvedDate ?? data
  const requestedTime =
    tipo === 'selecionar_horario' ? normalizeAppointmentTime(parsed.data.hora) : null
  const persistedOffer = parsed.data.scheduleOfferId
    ? await getBookingScheduleOffer(tenantSlug, sessionId, parsed.data.scheduleOfferId)
    : null
  const matchingPersistedOffer =
    !orchestrated &&
    persistedOffer &&
    persistedOffer.date === availabilityDate &&
    persistedOffer.unitId === journey.resolvedUnitId &&
    persistedOffer.specialtyId === journey.resolvedSpecialtyId &&
    persistedOffer.professionalId === effectiveProfessionalId &&
    persistedOffer.serviceId === journey.resolvedServiceId
      ? persistedOffer
      : null
  const orchestratedAvailability =
    orchestrated &&
    journey.resolvedUnitId &&
    journey.resolvedSpecialtyId &&
    effectiveProfessionalId &&
    journey.resolvedServiceId
      ? await resolveOrchestratedAvailability({
          tenantSlug,
          tenantConfig: tenantResult.value,
          sessionId,
          actorKey,
          journey: { ...journey, resolvedProfessionalId: effectiveProfessionalId },
          date: availabilityDate,
          ...(parsed.data.scheduleOfferId ? { scheduleOfferId: parsed.data.scheduleOfferId } : {}),
          ...(requestedTime?.ok ? { requestedTime: requestedTime.time } : {}),
        })
      : null
  const availability = orchestratedAvailability
    ? orchestratedAvailability.record
    : matchingPersistedOffer
      ? {
          data: matchingPersistedOffer.date,
          horarios: matchingPersistedOffer.slots.map((horario) => ({ horario })),
          origin: matchingPersistedOffer.origin,
          timezone: matchingPersistedOffer.timezone,
        }
      : await agendaTool.handler({
          function: 'buscar_disponibilidade',
          arguments: {
            data: availabilityDate,
            professionalId: effectiveProfessionalId,
            forceFresh: true,
            allowIncompleteContext: true,
          },
          tenantSlug,
          tenantConfig: tenantResult.value,
          sessionId,
          actorKey,
          channel: 'web',
          userTurnText: '',
        })
  const availabilityRecord =
    availability && typeof availability === 'object'
      ? (availability as Record<string, unknown>)
      : {}
  const availabilityOutcomeCode = orchestrated
    ? (orchestratedAvailability?.code ?? classifyBookingToolResult(availabilityRecord).code)
    : null
  if (orchestrated && availabilityOutcomeCode === 'EXTERNAL_SERVICE_ERROR') {
    const failureCount = nextBookingFailureCount(
      journey.bookingFailureCount,
      availabilityOutcomeCode,
    )
    await updateSessionJourney(sessionId, tenantSlug, actorKey, {
      bookingFailureCount: failureCount,
    })
    if (failureCount >= 2) {
      writeOptionSseResponse(
        res,
        sessionId,
        bookingHumanFallbackText(tenantResult.value),
        undefined,
        undefined,
        'HANDOFF_ESCALATE_AFTER_RETRIES',
      )
      return
    }
    writeOptionSseResponse(
      res,
      sessionId,
      'Não foi possível validar a disponibilidade neste momento. Tente novamente mais tarde.',
      undefined,
      undefined,
      availabilityOutcomeCode,
    )
    return
  }
  const orchestratedOffer =
    orchestrated &&
    journey.resolvedUnitId &&
    journey.resolvedSpecialtyId &&
    journey.resolvedProfessionalId &&
    journey.resolvedServiceId
      ? (orchestratedAvailability?.offer ??
        (parsed.data.scheduleOfferId
          ? await getBookingScheduleOffer(tenantSlug, sessionId, parsed.data.scheduleOfferId)
          : null))
      : null
  const history = await getHistory(sessionId, tenantSlug, actorKey)
  const language = detectSessionLanguage(history)
  if (journey.resolvedDate !== data) {
    const options = buildClickableScheduleOptions(
      availabilityRecord,
      language,
      0,
      orchestratedOffer?.scheduleOfferId,
    )
    writeOptionSseResponse(
      res,
      sessionId,
      'Esta lista de horários já não é válida. Veja a disponibilidade actualizada.',
      options ?? undefined,
    )
    return
  }
  if (tipo === 'ver_mais') {
    const options = buildClickableScheduleOptions(
      availabilityRecord,
      language,
      12,
      orchestratedOffer?.scheduleOfferId,
    )
    writeOptionSseResponse(
      res,
      sessionId,
      options ? 'Mais horários disponíveis:' : 'Não existem mais horários disponíveis.',
      options ?? undefined,
    )
    return
  }
  const hora = parsed.data.hora
  if (!hora) {
    res
      .status(400)
      .json({ error: { code: 'BAD_REQUEST', message: 'hora is required for schedule selection' } })
    return
  }
  const normalized = normalizeAppointmentTime(hora)
  const availableTimes = Array.isArray(availabilityRecord.horarios)
    ? availabilityRecord.horarios
        .map((item) =>
          item && typeof item === 'object' ? (item as Record<string, unknown>).horario : undefined,
        )
        .filter((value): value is string => typeof value === 'string')
    : []
  if (orchestrated) {
    logger.info(
      {
        event: 'booking_orchestrator.availability_result',
        tenantSlug,
        horarios: availableTimes,
        origin:
          typeof availabilityRecord.origin === 'string'
            ? availabilityRecord.origin
            : typeof availabilityRecord.calendarStatus === 'string'
              ? 'google_calendar'
              : 'catalog',
        rejectionReason:
          typeof availabilityRecord.error === 'string' ? availabilityRecord.error : undefined,
      },
      'Booking availability result',
    )
  }
  if (
    orchestrated &&
    orchestratedOffer &&
    parsed.data.scheduleOfferId !== orchestratedOffer.scheduleOfferId
  ) {
    const options = buildClickableScheduleOptions(
      availabilityRecord,
      language,
      0,
      orchestratedOffer.scheduleOfferId,
    )
    writeOptionSseResponse(
      res,
      sessionId,
      'Esta lista de horários já não é válida. Veja a disponibilidade actualizada.',
      options ?? undefined,
    )
    return
  }
  if (!normalized.ok || !availableTimes.includes(normalized.time)) {
    const options = buildClickableScheduleOptions(
      availabilityRecord,
      language,
      0,
      orchestratedOffer?.scheduleOfferId,
    )
    if (orchestrated) {
      const failureCount = nextBookingFailureCount(
        journey.bookingFailureCount,
        'TIME_SLOT_UNAVAILABLE',
      )
      await updateSessionJourney(sessionId, tenantSlug, actorKey, {
        bookingFailureCount: failureCount,
      })
      if (failureCount >= 2) {
        writeOptionSseResponse(
          res,
          sessionId,
          bookingHumanFallbackText(tenantResult.value),
          undefined,
          undefined,
          'HANDOFF_ESCALATE_AFTER_RETRIES',
        )
        return
      }
    }
    writeOptionSseResponse(
      res,
      sessionId,
      'Esse horário já não está disponível. Escolha um dos horários actualizados.',
      options ?? undefined,
      undefined,
      orchestrated ? 'TIME_SLOT_UNAVAILABLE' : undefined,
    )
    return
  }
  const missing = !journey.resolvedServiceId
    ? 'serviço'
    : !journey.resolvedUnitId
      ? 'unidade'
      : null
  const selectedMessage = `Horário escolhido: ${normalized.time}`
  const proposalState = await invalidatePendingForNewUserTurn(
    { tenantSlug, sessionId, actorKey, channel: 'web' },
    selectedMessage,
  )
  if (proposalState === 'confirming') {
    writeOptionSseResponse(
      res,
      sessionId,
      'A confirmação anterior ainda está a ser processada. Não iniciei outra alteração.',
    )
    return
  }
  if (missing) {
    await updateSessionJourney(sessionId, tenantSlug, actorKey, {
      pendingTime: normalized.time,
      pendingTimeDate: data,
      pendingTimeExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
      pendingTimeAttempts: 0,
    })
    const question =
      pendingResolution?.kind === 'needs-input'
        ? pendingResolution.message
        : missing === 'serviço'
          ? 'Qual serviço pretende marcar?'
          : 'Em que unidade pretende marcar?'
    await persistConversation(
      sessionId,
      tenantSlug,
      actorKey,
      [{ role: 'user', content: selectedMessage }],
      question,
    )
    writeOptionSseResponse(res, sessionId, question)
    return
  }
  if (orchestrated && !journey.patientName && orchestratedOffer) {
    await updateSessionJourney(sessionId, tenantSlug, actorKey, {
      scheduleOfferId: orchestratedOffer.scheduleOfferId,
    })
    writeOptionSseResponse(
      res,
      sessionId,
      'Para preparar a proposta, indique o seu nome completo.',
      undefined,
      undefined,
      'CONTEXT_INCOMPLETE',
    )
    return
  }
  const journeyIdsBeforeCall = scheduleOptionJourneyIds(journey)
  let result: unknown
  try {
    result = await agendaTool.handler({
      function: 'reservar_consulta',
      arguments: {
        paciente: journey.patientName,
        unitId: journey.resolvedUnitId,
        specialtyId: journey.resolvedSpecialtyId,
        professionalId: journey.resolvedProfessionalId,
        serviceId: journey.resolvedServiceId,
        data,
        hora: normalized.time,
        ...(orchestratedOffer ? { scheduleOfferId: orchestratedOffer.scheduleOfferId } : {}),
      },
      tenantSlug,
      tenantConfig: tenantResult.value,
      sessionId,
      actorKey,
      channel: 'web',
      userTurnText: selectedMessage,
    })
  } catch (error) {
    logger.error(
      {
        event: 'chat.schedule_option.reserve_exception',
        traceId: scheduleOptionTraceId(req),
        release: process.env.RELEASE_SHA ?? 'unknown',
        stage: 'schedule_option.reserve',
        tenantSlug,
        sessionId,
        journeyIdsBeforeCall,
        resultCode: 'RESERVATION_TOOL_EXCEPTION',
        reason: 'reservation_tool_exception',
        missingFields: scheduleOptionMissingFields(journey),
        exceptionType: error instanceof Error ? error.name : 'unknown',
      },
      'Schedule option reservation tool threw an exception',
    )
    throw error
  }
  const resultRecord =
    result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
  const message =
    typeof resultRecord.mensagem === 'string'
      ? resultRecord.mensagem
      : 'Não foi possível preparar a proposta para esse horário.'
  const proposal =
    resultRecord.proposta && typeof resultRecord.proposta === 'object'
      ? (resultRecord.proposta as Record<string, unknown>)
      : null
  const proposalId =
    typeof resultRecord.propostaId === 'string' ? resultRecord.propostaId : undefined
  const summary =
    proposal?.resumo && typeof proposal.resumo === 'object'
      ? (proposal.resumo as Record<string, unknown>)
      : null
  const options =
    proposalId && summary
      ? {
          id: proposalId,
          resumo: summary,
          ...(typeof proposal?.expiresAt === 'string' ? { expiresAt: proposal.expiresAt } : {}),
        }
      : undefined
  const bookingOutcome = orchestrated ? classifyBookingToolResult(result) : null
  if (orchestrated && bookingOutcome) {
    const failureCount = nextBookingFailureCount(journey.bookingFailureCount, bookingOutcome.code)
    await updateSessionJourney(sessionId, tenantSlug, actorKey, {
      bookingFailureCount: failureCount,
    })
    if (
      failureCount >= 2 &&
      (bookingOutcome.code === 'TIME_SLOT_UNAVAILABLE' ||
        bookingOutcome.code === 'EXTERNAL_SERVICE_ERROR')
    ) {
      const fallback = bookingHumanFallbackText(tenantResult.value)
      await persistConversation(
        sessionId,
        tenantSlug,
        actorKey,
        [{ role: 'user', content: selectedMessage }],
        fallback,
      )
      writeOptionSseResponse(
        res,
        sessionId,
        fallback,
        undefined,
        undefined,
        'HANDOFF_ESCALATE_AFTER_RETRIES',
      )
      return
    }
  }
  logger.info(
    scheduleOptionDiagnostic(
      req,
      tenantSlug,
      sessionId,
      journeyIdsBeforeCall,
      journey,
      resultRecord,
    ),
    'Schedule option reservation result',
  )
  await persistConversation(
    sessionId,
    tenantSlug,
    actorKey,
    [{ role: 'user', content: selectedMessage }],
    message,
  )
  logger.info(
    {
      event: 'chat.schedule_option.selected',
      tenantSlug,
      sessionId,
      date: data,
      time: normalized.time,
      result: options ? 'proposal_created' : 'rejected',
    },
    'Schedule option processed',
  )
  writeOptionSseResponse(res, sessionId, message, undefined, options, bookingOutcome?.code)
}

router.post('/options/select', asyncRoute(handleScheduleOptionAction))

async function writeOperationalFallback(
  res: Response,
  sessionId: string,
  tenantSlug: string,
  actorKey: string,
  turnMessages: Message[],
  ragSources: string[],
  message: string,
  bookingCode?: string,
  options?: ReturnType<typeof buildClickableScheduleOptions>,
): Promise<void> {
  setSseHeaders(res, sessionId, ragSources)
  res.write(
    `data: ${JSON.stringify({ delta: message, done: false, ...(bookingCode ? { bookingCode } : {}), ...(options ? { opcoes: options } : {}) })}\n\n`,
  )
  res.write(`data: ${JSON.stringify({ delta: '', done: true })}\n\n`)

  try {
    const hasSessionConflict = await persistConversation(
      sessionId,
      tenantSlug,
      actorKey,
      turnMessages,
      message,
    )
    if (hasSessionConflict) {
      writeSessionConflictEvent(res)
    }
  } catch (saveErr) {
    logger.error({ saveErr, sessionId, tenantSlug }, 'Failed to save operational fallback')
  }
  res.end()
}

async function resolveOperationalContext(
  res: Response,
  tenantSlug: string,
  sessionId: string,
  actorKey: string,
  chatContext: ChatContextResult,
  allowSchedulingTools: boolean,
): Promise<{ handled: true } | { handled: false; context: string }> {
  const lastUserMessage = getLastUserMessage(chatContext.turnMessages)
  const operationalGuardrail = lastUserMessage
    ? await evaluateOperationalResponse(tenantSlug, lastUserMessage.content, {
        allowAvailabilityToolDeferral: allowSchedulingTools,
      })
    : { kind: 'not-operational' as const }

  if (operationalGuardrail.kind === 'fallback') {
    await writeOperationalFallback(
      res,
      sessionId,
      tenantSlug,
      actorKey,
      chatContext.turnMessages,
      chatContext.ragSources,
      operationalGuardrail.message,
    )
    return { handled: true }
  }

  const guardrailContext =
    operationalGuardrail.kind === 'ambiguous' ||
    operationalGuardrail.kind === 'confirmed' ||
    operationalGuardrail.kind === 'deferred-to-tool'
      ? operationalGuardrail.context
      : undefined

  return {
    handled: false,
    context: [guardrailContext, chatContext.context].filter(Boolean).join('\n\n'),
  }
}

router.post(
  '/booking-proposals/:proposalId/confirm',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const parsed = ProposalConfirmBodySchema.safeParse(req.body)
    const tenantSlug = z.string().min(1).max(100).safeParse(req.params['tenant'])
    const proposalId = ProposalIdSchema.safeParse(req.params['proposalId'])
    if (!parsed.success || !tenantSlug.success || !proposalId.success) {
      res
        .status(400)
        .json({ error: { code: 'BAD_REQUEST', message: 'Invalid proposal action input' } })
      return
    }
    const actorKey = resolveActorKey(req, res, tenantSlug.data, parsed.data.sessionId)
    if (isAdminActor(res)) {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'Admin sessions cannot create patient booking proposals',
        },
      })
      return
    }
    if (!(await validateSessionBinding(res, parsed.data.sessionId, tenantSlug.data, actorKey)))
      return
    if (!(await getSessionConsent(parsed.data.sessionId, tenantSlug.data, actorKey))) {
      res.status(403).json({
        error: { code: 'CONSENT_REQUIRED', message: 'Consent is required before booking actions' },
      })
      return
    }
    const existingChannel = await getSessionChannel(parsed.data.sessionId, tenantSlug.data)
    if (existingChannel === 'whatsapp') {
      res.status(404).json({ error: { code: 'PROPOSAL_NOT_FOUND', message: 'Proposal not found' } })
      return
    }
    const tenantResult = await getTenant(tenantSlug.data)
    if (!tenantResult.ok) {
      res.status(tenantResult.error.statusHttp).json({
        error: { code: tenantResult.error.code, message: tenantResult.error.message },
      })
      return
    }
    const result = await confirmProposalAtTransportBoundary(
      {
        function: 'confirmar_proposta_consulta',
        arguments: { propostaId: proposalId.data, confirmacao: 'structured-action' },
        tenantSlug: tenantSlug.data,
        tenantConfig: tenantResult.value,
        sessionId: parsed.data.sessionId,
        actorKey,
        channel: 'web',
      },
      proposalId.data,
      true,
    )
    const data = result as {
      confirmado?: boolean
      code?: string
      error?: string
      status?: string
      mensagem?: string
      consultaId?: string
      checkoutUrl?: string
      instructions?: string
      expiryMinutes?: number
    }
    if (data.confirmado) {
      res.status(200).json({
        confirmado: true,
        ...(data.status === 'pending_payment'
          ? { status: 'pending_payment' }
          : { status: 'active' }),
        ...(typeof data.consultaId === 'string' ? { consultaId: data.consultaId } : {}),
        ...(data.status === 'pending_payment' && typeof data.checkoutUrl === 'string'
          ? { checkoutUrl: data.checkoutUrl }
          : {}),
        ...(data.status === 'pending_payment' && typeof data.instructions === 'string'
          ? { instructions: data.instructions }
          : {}),
        ...(data.status === 'pending_payment' && typeof data.expiryMinutes === 'number'
          ? { expiryMinutes: data.expiryMinutes }
          : {}),
      })
      return
    }
    const code = data.code ?? data.error ?? 'PROPOSAL_CONFIRMATION_FAILED'
    const status =
      code === 'PROPOSAL_EXPIRED'
        ? 410
        : code === 'PAYMENT_UNAVAILABLE' || code === 'POST_CONFIRMATION_FAILED'
          ? 503
          : code === 'PROPOSAL_CONFIRMATION_IN_PROGRESS' || code === 'SLOT_UNAVAILABLE'
            ? 409
            : code === 'PROPOSAL_NOT_FOUND'
              ? 404
              : 422
    res.status(status).json({
      error: { code, message: data.mensagem ?? 'Proposal could not be confirmed' },
    })
  }),
)

router.post(
  '/booking-proposals/:proposalId/invalidate',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const parsed = ProposalInvalidateBodySchema.safeParse(req.body)
    const tenantSlug = z.string().min(1).max(100).safeParse(req.params['tenant'])
    const proposalId = ProposalIdSchema.safeParse(req.params['proposalId'])
    if (!parsed.success || !tenantSlug.success || !proposalId.success) {
      res
        .status(400)
        .json({ error: { code: 'BAD_REQUEST', message: 'Invalid proposal action input' } })
      return
    }
    const actorKey = resolveActorKey(req, res, tenantSlug.data, parsed.data.sessionId)
    if (isAdminActor(res)) {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'Admin sessions cannot create patient booking proposals',
        },
      })
      return
    }
    if (!(await validateSessionBinding(res, parsed.data.sessionId, tenantSlug.data, actorKey)))
      return
    if (!(await getSessionConsent(parsed.data.sessionId, tenantSlug.data, actorKey))) {
      res.status(403).json({
        error: { code: 'CONSENT_REQUIRED', message: 'Consent is required before booking actions' },
      })
      return
    }
    const scope: ProposalScope = {
      tenantSlug: tenantSlug.data,
      sessionId: parsed.data.sessionId,
      actorKey,
      channel: 'web',
    }
    const current = await getCurrentProposal(scope)
    if (!current || current.proposalId !== proposalId.data) {
      res.status(404).json({ error: { code: 'PROPOSAL_NOT_FOUND', message: 'Proposal not found' } })
      return
    }
    if (current.status === 'confirming') {
      res.status(409).json({
        error: {
          code: 'PROPOSAL_CONFIRMATION_IN_PROGRESS',
          message: 'Proposal confirmation is in progress',
        },
      })
      return
    }
    const invalidated = await invalidateProposal(scope, proposalId.data)
    if (!invalidated) {
      res.status(409).json({
        error: {
          code: 'PROPOSAL_CONFIRMATION_IN_PROGRESS',
          message: 'Proposal could not be invalidated',
        },
      })
      return
    }
    res.status(200).json({ invalidada: true })
  }),
)

router.post(
  '/',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const prepared = prepareChatRequest(req, res)
    if (!prepared) {
      return
    }

    const { tenantSlug, requestData, sessionId, actorKey } = prepared
    const abortController = new AbortController()
    const onClose = (): void => {
      if (!res.writableEnded) abortController.abort()
      cleanupCloseListener()
    }
    const cleanupCloseListener = (): void => {
      res.off('close', onClose)
    }
    res.on('close', onClose)
    res.once('finish', cleanupCloseListener)

    const tenantResult = await getTenant(tenantSlug)
    if (!tenantResult.ok) {
      res.status(tenantResult.error.statusHttp).json({
        error: { code: tenantResult.error.code, message: tenantResult.error.message },
      })
      return
    }

    if (!(await validateSessionBinding(res, sessionId, tenantSlug, actorKey))) {
      return
    }
    if (isAdminActor(res)) {
      respondSessionForbidden(res)
      return
    }
    if (requestData.consentGiven === true) {
      const consent = await recordSessionConsent({
        sessionId,
        tenantSlug,
        actorKey,
        channel: 'web',
      })
      if (consent === 'conflict') {
        respondSessionForbidden(res)
        return
      }
    }
    const chatContext = await buildChatContext(
      sessionId,
      tenantSlug,
      actorKey,
      tenantResult.value,
      requestData.messages,
    )
    if (!chatContext) {
      respondBadRequest(res, 'At least one new message is required')
      return
    }

    if (chatContext.injectionDetected) {
      res.status(422).json({
        error: { code: 'CONTENT_REJECTED', message: 'Mensagem contém conteúdo não permitido' },
      })
      return
    }

    const lastUserTurn = getLastUserMessage(chatContext.turnMessages)?.content
    let capturedCatalogIntent: ReturnType<typeof extractExplicitCatalogIntent> | null = null
    try {
      capturedCatalogIntent = await capturePendingCatalogIntent(sessionId, tenantSlug, lastUserTurn)
    } catch (intentError) {
      logger.warn(
        { event: 'session.catalog_intent.capture_failed', tenantSlug, sessionId, intentError },
        'Falha ao persistir intenção explícita de catálogo — a manter fluxo normal',
      )
    }
    // Resolve explicit professional context independently of the optional catalog-memory flag.
    // This only persists a complete, unambiguous selection; missing service/unit remains a
    // question for the patient and never causes a silent fallback to another professional.
    let journeyAfterIntent = await getSessionJourney(sessionId, tenantSlug, actorKey)

    if (bookingOrchestratorEnabled(tenantResult.value) && lastUserTurn && journeyAfterIntent) {
      const previousAssistantText = [
        ...chatContext.history,
        ...chatContext.turnMessages.slice(0, -1),
      ]
        .reverse()
        .find((message) => message.role === 'assistant')?.content
      const selectionCatalog = await getOperationalCatalog(tenantSlug)
      const deterministicSelection = selectionCatalog
        ? resolveDeterministicCatalogSelection(
            selectionCatalog,
            journeyAfterIntent,
            previousAssistantText,
            lastUserTurn,
          )
        : null
      if (deterministicSelection) {
        await updateSessionJourney(
          sessionId,
          tenantSlug,
          actorKey,
          deterministicSelection.patch ?? {},
        )
        journeyAfterIntent = await getSessionJourney(sessionId, tenantSlug, actorKey)
        logger.info(
          {
            event: 'booking_orchestrator.catalog_selection',
            tenantSlug,
            sessionId,
            bookingOrchestratorEnabled: true,
            selectionType: deterministicSelection.kind,
            optionsCount: deterministicSelection.options.length,
            resolved: Boolean(
              deterministicSelection.patch?.pendingUnitId ||
              deterministicSelection.patch?.pendingServiceId,
            ),
            resultCode:
              deterministicSelection.patch?.pendingUnitId ||
              deterministicSelection.patch?.pendingServiceId
                ? 'CATALOG_SELECTION_RESOLVED'
                : 'CATALOG_SELECTION_UNRESOLVED',
            reason: 'server_catalog_resolution_before_llm',
          },
          'Deterministic booking catalogue selection',
        )
      }
    }

    const currentDate = calcularDataFn('hoje', tenantResult.value.timezone).data
    const hasNewDateReference = Boolean(extractDateReference(lastUserTurn))
    if (
      journeyAfterIntent?.resolvedDate &&
      journeyAfterIntent.resolvedDate < currentDate &&
      !hasNewDateReference
    ) {
      await updateSessionJourney(sessionId, tenantSlug, actorKey, {
        resolvedUnitId: null,
        resolvedSpecialtyId: null,
        resolvedProfessionalId: null,
        resolvedServiceId: null,
        pendingProfessionalId: null,
        pendingSpecialtyId: null,
        pendingUnitId: null,
        pendingServiceId: null,
        pendingCatalogIntentUpdatedAt: null,
        resolvedDate: null,
        resolvedTime: null,
        pendingTime: null,
        pendingTimeDate: null,
        pendingTimeExpiresAt: null,
        pendingTimeAttempts: null,
      })
    }

    if (capturedCatalogIntent?.professionalId) {
      await invalidateCurrentProposal({ tenantSlug, sessionId, actorKey, channel: 'web' })
    }

    // OTP is a transport concern, never an LLM decision. Consume the code here and keep a
    // redacted history entry so the code is not sent to the model, logs, or conversation history.
    // A valid code immediately resumes the original scheduling intent and creates the normal
    // booking proposal when the context is already complete.
    const pendingOtpCode = env.OTP_ENABLED
      ? extractPendingOtpCode(lastUserTurn, journeyAfterIntent)
      : null
    if (pendingOtpCode) {
      const otpResult = await agendaTool.handler({
        function: 'verificar_otp',
        arguments: {
          telefone: journeyAfterIntent!.normalizedPhone,
          codigo: pendingOtpCode,
        },
        tenantSlug,
        tenantConfig: tenantResult.value,
        sessionId,
        actorKey,
        channel: 'web',
        userTurnText: '',
      })
      const verified =
        otpResult !== null &&
        typeof otpResult === 'object' &&
        (otpResult as Record<string, unknown>).valido === true
      let response = otpTransportMessage(otpResult, verified)

      if (verified) {
        let resumedJourney = await getSessionJourney(sessionId, tenantSlug, actorKey)
        const catalog = resumedJourney ? await getOperationalCatalog(tenantSlug) : null
        const resolved =
          resumedJourney && catalog ? resolvePendingBookingContext(catalog, resumedJourney) : null
        if (resolved?.kind === 'ready') {
          resumedJourney = resolved.journey
          await updateSessionJourney(sessionId, tenantSlug, actorKey, {
            resolvedProfessionalId: resumedJourney.resolvedProfessionalId!,
            resolvedSpecialtyId: resumedJourney.resolvedSpecialtyId!,
            resolvedUnitId: resumedJourney.resolvedUnitId!,
            resolvedServiceId: resumedJourney.resolvedServiceId!,
          })
        }
        const complete = Boolean(
          resumedJourney?.patientName &&
          resumedJourney.resolvedUnitId &&
          resumedJourney.resolvedSpecialtyId &&
          resumedJourney.resolvedProfessionalId &&
          resumedJourney.resolvedServiceId &&
          resumedJourney.resolvedDate &&
          resumedJourney.resolvedTime,
        )
        if (complete && tenantResult.value.tools?.includes('agenda')) {
          const proposalResult = await agendaTool.handler({
            function: 'reservar_consulta',
            arguments: {
              paciente: resumedJourney!.patientName,
              unitId: resumedJourney!.resolvedUnitId,
              specialtyId: resumedJourney!.resolvedSpecialtyId,
              professionalId: resumedJourney!.resolvedProfessionalId,
              serviceId: resumedJourney!.resolvedServiceId,
              data: resumedJourney!.resolvedDate,
              hora: resumedJourney!.resolvedTime,
            },
            tenantSlug,
            tenantConfig: tenantResult.value,
            sessionId,
            actorKey,
            channel: 'web',
            userTurnText: '',
          })
          if (proposalResult && typeof proposalResult === 'object') {
            const proposalMessage = (proposalResult as Record<string, unknown>).mensagem
            if (typeof proposalMessage === 'string' && proposalMessage.trim())
              response = proposalMessage
          }
        } else if (resolved?.kind === 'needs-input') {
          response = `Identidade verificada com sucesso. ${resolved.message}`
        } else if (tenantResult.value.tools?.includes('agenda')) {
          response = otpResumeMissingScheduleMessage(resumedJourney)
        }
      }

      await writeOperationalFallback(
        res,
        sessionId,
        tenantSlug,
        actorKey,
        [{ role: 'user', content: '[código de verificação]' }],
        chatContext.ragSources,
        response,
      )
      return
    }

    let persistedPaymentState: SessionPaymentState = { kind: 'none' }
    if (journeyAfterIntent?.isPhoneVerified === true) {
      persistedPaymentState = await resolveSessionPaymentState({
        tenantSlug,
        sessionId,
        actorKey,
        channel: 'web',
        tenantConfig: tenantResult.value,
      })
    }
    const paymentQuestion =
      /\b(pagamento|pagar|paguei|pago|checkout|link|stripe|cart[aã]o|cobran[cç]a)\b/i.test(
        lastUserTurn ?? '',
      )
    const noticeKey = paymentStateNoticeKey(persistedPaymentState)
    if (paymentQuestion && noticeKey && journeyAfterIntent?.paymentStateNoticeKey !== noticeKey) {
      const notice = paymentStateNotice(persistedPaymentState)
      if (notice) {
        await updateSessionJourney(sessionId, tenantSlug, actorKey, {
          paymentStateNoticeKey: noticeKey,
        })
        await writeOperationalFallback(
          res,
          sessionId,
          tenantSlug,
          actorKey,
          chatContext.turnMessages,
          chatContext.ragSources,
          notice,
        )
        return
      }
    }
    const catalogAfterIntent = journeyAfterIntent ? await getOperationalCatalog(tenantSlug) : null
    const resolvedAfterIntent =
      journeyAfterIntent && catalogAfterIntent
        ? resolvePendingBookingContext(catalogAfterIntent, journeyAfterIntent)
        : null
    if (resolvedAfterIntent?.kind === 'ready') {
      await updateSessionJourney(sessionId, tenantSlug, actorKey, {
        resolvedProfessionalId: resolvedAfterIntent.journey.resolvedProfessionalId!,
        resolvedSpecialtyId: resolvedAfterIntent.journey.resolvedSpecialtyId!,
        resolvedUnitId: resolvedAfterIntent.journey.resolvedUnitId!,
        resolvedServiceId: resolvedAfterIntent.journey.resolvedServiceId!,
      })
    }
    let journeyAfterPendingTime = await getSessionJourney(sessionId, tenantSlug, actorKey)
    if (journeyAfterPendingTime?.pendingTimeExpiresAt) {
      if (journeyAfterPendingTime.pendingTimeExpiresAt.getTime() <= Date.now()) {
        await updateSessionJourney(sessionId, tenantSlug, actorKey, {
          pendingTime: null,
          pendingTimeDate: null,
          pendingTimeExpiresAt: null,
          pendingTimeAttempts: null,
        })
        journeyAfterPendingTime = {
          ...journeyAfterPendingTime,
          pendingTime: null,
          pendingTimeDate: null,
          pendingTimeExpiresAt: null,
          pendingTimeAttempts: null,
        }
      }
    }
    const journeyForLog =
      resolvedAfterIntent?.kind === 'ready' ? resolvedAfterIntent.journey : journeyAfterIntent
    if (journeyForLog) {
      logger.info(
        {
          event: 'session.journey.presence',
          tenantSlug,
          hasPendingProfessional: Boolean(journeyForLog.pendingProfessionalId),
          hasPendingSpecialty: Boolean(journeyForLog.pendingSpecialtyId),
          hasPendingUnit: Boolean(journeyForLog.pendingUnitId),
          hasPendingService: Boolean(journeyForLog.pendingServiceId),
          hasResolvedProfessional: Boolean(journeyForLog.resolvedProfessionalId),
          hasResolvedSpecialty: Boolean(journeyForLog.resolvedSpecialtyId),
          hasResolvedUnit: Boolean(journeyForLog.resolvedUnitId),
          hasResolvedService: Boolean(journeyForLog.resolvedServiceId),
          hasResolvedDate: Boolean(journeyForLog.resolvedDate),
          hasResolvedTime: Boolean(journeyForLog.resolvedTime),
          hasPendingTime: Boolean(journeyForLog.pendingTime),
        },
        'Session journey field presence',
      )
    }
    const proposalScope: ProposalScope = {
      tenantSlug,
      sessionId,
      actorKey,
      channel: 'web',
    }
    let pendingProposal = await getCurrentProposal(proposalScope)
    if (pendingProposal && lastUserTurn) {
      const proposalCall = {
        function: 'confirmar_proposta_consulta',
        arguments: { propostaId: pendingProposal.proposalId },
        tenantSlug,
        tenantConfig: tenantResult.value,
        sessionId,
        actorKey,
        channel: 'web' as const,
        userTurnText: lastUserTurn,
        pendingProposalIdAtTurnStart: pendingProposal.proposalId,
      }
      if (isUnambiguousProposalAffirmation(lastUserTurn)) {
        const result = await confirmProposalAtTransportBoundary(
          proposalCall,
          pendingProposal.proposalId,
        )
        const response = proposalConfirmationText(result)
        await writeOperationalFallback(
          res,
          sessionId,
          tenantSlug,
          actorKey,
          chatContext.turnMessages,
          chatContext.ragSources,
          response,
        )
        return
      }
      const state = await invalidatePendingForNewUserTurn(proposalScope, lastUserTurn)
      if (state === 'confirming') {
        await writeOperationalFallback(
          res,
          sessionId,
          tenantSlug,
          actorKey,
          chatContext.turnMessages,
          chatContext.ragSources,
          'A confirmação anterior ainda está a ser processada. Não iniciei outra alteração.',
        )
        return
      }
      if (state === 'invalidated') pendingProposal = null
    }

    let forceToolName: string | undefined
    let forcedToolArguments: Record<string, unknown> | undefined
    const strictTimeSelection = extractStrictTimeSelection(lastUserTurn)
    const naturalTimeSelection = strictTimeSelection ?? extractNaturalTimeSelection(lastUserTurn)
    const timeSelection = naturalTimeSelection
    let timeJourney = await getSessionJourney(sessionId, tenantSlug, actorKey)
    let patientNameCapturedThisTurn = false
    const explicitDateReference = extractDateReference(lastUserTurn)
    if (explicitDateReference && timeJourney) {
      const resolvedDate = calcularDataFn(explicitDateReference, tenantResult.value.timezone).data
      if (resolvedDate && resolvedDate !== timeJourney.resolvedDate) {
        await updateSessionJourney(sessionId, tenantSlug, actorKey, {
          resolvedDate,
          resolvedTime: null,
        })
        timeJourney = { ...timeJourney, resolvedDate, resolvedTime: null }
      }
    }
    if (timeSelection?.ok && timeJourney) {
      const dateReference = extractDateReference(lastUserTurn)
      const resolvedDate = dateReference
        ? calcularDataFn(dateReference, tenantResult.value.timezone).data
        : timeJourney.resolvedDate
      await updateSessionJourney(sessionId, tenantSlug, actorKey, {
        resolvedTime: timeSelection.time,
        ...(resolvedDate ? { resolvedDate } : {}),
      })
      timeJourney = {
        ...timeJourney,
        resolvedTime: timeSelection.time,
        ...(resolvedDate ? { resolvedDate } : {}),
      }
    } else if (
      !timeSelection?.ok &&
      timeJourney?.resolvedTime &&
      !extractStandalonePatientName(lastUserTurn)
    ) {
      await updateSessionJourney(sessionId, tenantSlug, actorKey, { resolvedTime: null })
      timeJourney = { ...timeJourney, resolvedTime: null }
    }
    let selectedTime = timeSelection?.ok ? timeSelection.time : undefined
    let selectedDate = timeJourney?.resolvedDate ?? undefined
    if (timeSelection?.ok) {
      const dateReference = extractDateReference(lastUserTurn)
      selectedDate = dateReference
        ? calcularDataFn(dateReference, tenantResult.value.timezone).data
        : selectedDate
    }

    // Legacy sessions may already be OTP-verified but have no patient name because older
    // versions did not persist it before sending the code. Capture a standalone name only
    // after OTP and never overwrite a conflicting patient profile silently.
    if (timeJourney?.isPhoneVerified === true && !timeJourney.patientName) {
      const candidate = extractStandalonePatientName(lastUserTurn)
      if (candidate && timeJourney.normalizedPhone) {
        const existingProfile = await getPatientProfile(timeJourney.normalizedPhone, tenantSlug)
        if (existingProfile?.nome && !patientNamesMatch(existingProfile.nome, candidate)) {
          await writeOperationalFallback(
            res,
            sessionId,
            tenantSlug,
            actorKey,
            chatContext.turnMessages,
            chatContext.ragSources,
            'Este número já está associado a outro nome cadastrado. Para proteger os seus dados, confirme o nome usado no cadastro ou contacte a receção da clínica para atualizar o registo.',
          )
          return
        }
        await updateSessionJourney(sessionId, tenantSlug, actorKey, {
          patientName: candidate,
          pendingPatientName: null,
        })
        timeJourney = { ...timeJourney, patientName: candidate }
        patientNameCapturedThisTurn = true
      }
    }

    if (
      timeJourney?.isPhoneVerified === true &&
      !timeJourney.patientName &&
      (selectedTime || (timeSelection?.ok === true && selectedDate))
    ) {
      await writeOperationalFallback(
        res,
        sessionId,
        tenantSlug,
        actorKey,
        chatContext.turnMessages,
        chatContext.ragSources,
        'Para continuar com a marcação, indique o seu nome completo.',
      )
      return
    }
    const replacementExpiresAt = timeJourney?.pendingPaymentReplacementExpiresAt
    const replacementActive = Boolean(
      timeJourney?.pendingPaymentReplacementAppointmentId &&
      timeJourney.pendingPaymentReplacementDate &&
      timeJourney.pendingPaymentReplacementTime &&
      replacementExpiresAt &&
      replacementExpiresAt.getTime() > Date.now(),
    )
    if (timeJourney?.pendingPaymentReplacementAppointmentId && !replacementActive) {
      await updateSessionJourney(sessionId, tenantSlug, actorKey, {
        pendingPaymentReplacementAppointmentId: null,
        pendingPaymentReplacementDate: null,
        pendingPaymentReplacementTime: null,
        pendingPaymentReplacementExpiresAt: null,
      })
      timeJourney = {
        ...timeJourney,
        pendingPaymentReplacementAppointmentId: null,
        pendingPaymentReplacementDate: null,
        pendingPaymentReplacementTime: null,
        pendingPaymentReplacementExpiresAt: null,
      }
    }
    if (
      replacementActive &&
      lastUserTurn &&
      isUnambiguousProposalAffirmation(lastUserTurn) &&
      persistedPaymentState.kind === 'pending'
    ) {
      await cancelPendingPaymentBooking(
        tenantSlug,
        timeJourney!.pendingPaymentReplacementAppointmentId!,
        tenantResult.value.payment,
      )
      selectedTime = timeJourney!.pendingPaymentReplacementTime!
      selectedDate = timeJourney!.pendingPaymentReplacementDate!
      await updateSessionJourney(sessionId, tenantSlug, actorKey, {
        resolvedDate: selectedDate,
        resolvedTime: selectedTime,
        pendingPaymentReplacementAppointmentId: null,
        pendingPaymentReplacementDate: null,
        pendingPaymentReplacementTime: null,
        pendingPaymentReplacementExpiresAt: null,
      })
      timeJourney = {
        ...timeJourney!,
        resolvedDate: selectedDate,
        resolvedTime: selectedTime,
        pendingPaymentReplacementAppointmentId: null,
        pendingPaymentReplacementDate: null,
        pendingPaymentReplacementTime: null,
        pendingPaymentReplacementExpiresAt: null,
      }
      persistedPaymentState = { kind: 'none' }
    }
    if (selectedTime && persistedPaymentState.kind === 'pending' && !replacementActive) {
      const oldAppointment = persistedPaymentState.appointment
      const selectedAppointmentDate = selectedDate ?? timeJourney?.resolvedDate
      if (oldAppointment.date !== selectedAppointmentDate || oldAppointment.time !== selectedTime) {
        await updateSessionJourney(sessionId, tenantSlug, actorKey, {
          pendingPaymentReplacementAppointmentId: oldAppointment._id.toString(),
          pendingPaymentReplacementDate: selectedAppointmentDate ?? null,
          pendingPaymentReplacementTime: selectedTime,
          pendingPaymentReplacementExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
        })
        await writeOperationalFallback(
          res,
          sessionId,
          tenantSlug,
          actorKey,
          chatContext.turnMessages,
          chatContext.ragSources,
          'Já existe uma pré-marcação pendente de pagamento. Deseja substituí-la por este novo horário?',
        )
        return
      }
      await writeOperationalFallback(
        res,
        sessionId,
        tenantSlug,
        actorKey,
        chatContext.turnMessages,
        chatContext.ragSources,
        'Esta pré-marcação ainda aguarda pagamento. Posso ajudar com outra informação ou pode retomar o checkout existente.',
      )
      return
    }
    if (selectedTime && timeJourney?.pendingTime) {
      await updateSessionJourney(sessionId, tenantSlug, actorKey, {
        pendingTime: null,
        pendingTimeDate: null,
        pendingTimeExpiresAt: null,
        pendingTimeAttempts: null,
      })
      timeJourney = {
        ...timeJourney,
        pendingTime: null,
        pendingTimeDate: null,
        pendingTimeExpiresAt: null,
        pendingTimeAttempts: null,
      }
    }
    if (selectedTime) {
      const pendingCatalog = timeJourney ? await getOperationalCatalog(tenantSlug) : null
      if (pendingCatalog && timeJourney && bookingOrchestratorEnabled(tenantResult.value)) {
        const orchestrated = resolveBookingContext({
          catalog: pendingCatalog,
          journey: {
            ...timeJourney,
            ...(selectedDate ? { resolvedDate: selectedDate } : {}),
          },
          tenantSlug,
          channel: 'web',
          tenantConfig: tenantResult.value,
        })
        logBookingOrchestratorResult(tenantSlug, orchestrated, {
          sessionId,
          bookingOrchestratorEnabled: bookingOrchestratorEnabled(tenantResult.value),
          ...(timeJourney.scheduleOfferId ? { scheduleOfferId: timeJourney.scheduleOfferId } : {}),
        })
        if (orchestrated.code === 'CONTEXT_INCOMPLETE') {
          await updateSessionJourney(sessionId, tenantSlug, actorKey, {
            pendingTime: selectedTime,
            pendingTimeDate: selectedDate ?? timeJourney.resolvedDate ?? null,
            pendingTimeExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
            pendingTimeAttempts: 0,
          })
          const missing = orchestrated.missing[0]
          const question =
            missing === 'service'
              ? 'Qual serviço pretende marcar?'
              : missing === 'unit'
                ? 'Em que unidade pretende marcar?'
                : missing === 'date'
                  ? 'Qual data prefere para a consulta?'
                  : 'Indique o profissional, a especialidade ou a unidade que pretende.'
          await writeOperationalFallback(
            res,
            sessionId,
            tenantSlug,
            actorKey,
            chatContext.turnMessages,
            chatContext.ragSources,
            question,
          )
          return
        }
        await updateSessionJourney(sessionId, tenantSlug, actorKey, {
          resolvedProfessionalId: orchestrated.journey.resolvedProfessionalId!,
          resolvedSpecialtyId: orchestrated.journey.resolvedSpecialtyId!,
          resolvedUnitId: orchestrated.journey.resolvedUnitId!,
          resolvedServiceId: orchestrated.journey.resolvedServiceId!,
          ...(selectedDate ? { resolvedDate: selectedDate } : {}),
        })
        timeJourney = {
          ...orchestrated.journey,
          ...(selectedDate ? { resolvedDate: selectedDate } : {}),
        }
      }
      const pendingResolution =
        timeJourney && pendingCatalog
          ? resolvePendingBookingContext(pendingCatalog, timeJourney)
          : null
      if (pendingResolution?.kind === 'needs-input') {
        const pendingDate = timeJourney?.resolvedDate
        if (
          (timeJourney?.resolvedProfessionalId || timeJourney?.pendingProfessionalId) &&
          pendingDate
        ) {
          await updateSessionJourney(sessionId, tenantSlug, actorKey, {
            pendingTime: selectedTime,
            pendingTimeDate: pendingDate,
            pendingTimeExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
            pendingTimeAttempts: 0,
          })
        }
        await writeOperationalFallback(
          res,
          sessionId,
          tenantSlug,
          actorKey,
          chatContext.turnMessages,
          chatContext.ragSources,
          pendingResolution.message,
        )
        return
      }
      const journey = pendingResolution?.kind === 'ready' ? pendingResolution.journey : timeJourney
      if (pendingResolution?.kind === 'ready' && timeJourney) {
        await updateSessionJourney(sessionId, tenantSlug, actorKey, {
          resolvedProfessionalId: pendingResolution.journey.resolvedProfessionalId!,
          resolvedSpecialtyId: pendingResolution.journey.resolvedSpecialtyId!,
          resolvedUnitId: pendingResolution.journey.resolvedUnitId!,
          resolvedServiceId: pendingResolution.journey.resolvedServiceId!,
        })
        timeJourney = journey
      }
      const otpSatisfied = !env.OTP_ENABLED || journey?.isPhoneVerified === true
      const contextComplete = Boolean(
        journey?.patientName &&
        journey?.resolvedUnitId &&
        journey.resolvedSpecialtyId &&
        journey.resolvedProfessionalId &&
        journey.resolvedServiceId &&
        journey.resolvedDate,
      )
      if (
        !pendingProposal &&
        tenantResult.value.tools?.includes('agenda') &&
        otpSatisfied &&
        contextComplete
      ) {
        if (bookingOrchestratorEnabled(tenantResult.value) && journey) {
          const offerAvailability = await agendaTool.handler({
            function: 'buscar_disponibilidade',
            arguments: {
              data: selectedDate ?? journey.resolvedDate,
              professionalId: journey.resolvedProfessionalId,
              forceFresh: true,
              allowIncompleteContext: true,
            },
            tenantSlug,
            tenantConfig: tenantResult.value,
            sessionId,
            actorKey,
            channel: 'web',
            userTurnText: selectedTime,
          })
          const availabilityForOffer =
            offerAvailability && typeof offerAvailability === 'object'
              ? (offerAvailability as Record<string, unknown>)
              : {}
          const slots = Array.isArray(availabilityForOffer.horarios)
            ? availabilityForOffer.horarios
                .map((item) =>
                  item && typeof item === 'object'
                    ? (item as Record<string, unknown>).horario
                    : undefined,
                )
                .filter((value): value is string => typeof value === 'string')
            : []
          const currentOffer = await getBookingScheduleOffer(tenantSlug, sessionId)
          const offer =
            currentOffer &&
            currentOffer.date === (selectedDate ?? journey.resolvedDate) &&
            currentOffer.professionalId === journey.resolvedProfessionalId
              ? currentOffer
              : await persistBookingScheduleOffer({
                  tenantSlug,
                  sessionId,
                  unitId: journey.resolvedUnitId!,
                  specialtyId: journey.resolvedSpecialtyId!,
                  professionalId: journey.resolvedProfessionalId!,
                  serviceId: journey.resolvedServiceId!,
                  date: selectedDate ?? journey.resolvedDate!,
                  slots,
                  origin:
                    typeof availabilityForOffer.calendarStatus === 'string'
                      ? 'google_calendar'
                      : 'catalog',
                  timezone: tenantResult.value.timezone ?? 'UTC',
                })
          if (!journey.patientName) {
            await writeOperationalFallback(
              res,
              sessionId,
              tenantSlug,
              actorKey,
              chatContext.turnMessages,
              chatContext.ragSources,
              'Para preparar a proposta, indique o seu nome completo.',
            )
            return
          }
          if (!slots.includes(selectedTime)) {
            await writeOperationalFallback(
              res,
              sessionId,
              tenantSlug,
              actorKey,
              chatContext.turnMessages,
              chatContext.ragSources,
              'Esse horário não está disponível na oferta actual. Escolha um dos horários apresentados.',
              'TIME_SLOT_UNAVAILABLE',
            )
            return
          }
          await updateSessionJourney(sessionId, tenantSlug, actorKey, {
            scheduleOfferId: offer.scheduleOfferId,
          })
          timeJourney = { ...journey, scheduleOfferId: offer.scheduleOfferId }
        }
        forceToolName = 'reservar_consulta'
        forcedToolArguments = {
          paciente: journey?.patientName,
          unitId: journey?.resolvedUnitId,
          specialtyId: journey?.resolvedSpecialtyId,
          professionalId: journey?.resolvedProfessionalId,
          serviceId: journey?.resolvedServiceId,
          data: selectedDate ?? journey?.resolvedDate,
          hora: selectedTime,
          ...(timeJourney?.scheduleOfferId ? { scheduleOfferId: timeJourney.scheduleOfferId } : {}),
        }
      }
    }

    // A previous turn may have selected a time while the server was still asking for a
    // service/unit. Reuse it only after the missing catalog field is now resolved, and claim
    // it atomically before forcing the reservation tool.
    if (!selectedTime && !pendingProposal && journeyAfterPendingTime?.pendingTime) {
      const pendingDate = journeyAfterPendingTime.pendingTimeDate
      const pendingTime = journeyAfterPendingTime.pendingTime
      const currentDateReference = extractDateReference(lastUserTurn)
      const currentDate = currentDateReference
        ? calcularDataFn(currentDateReference, tenantResult.value.timezone).data
        : journeyAfterPendingTime.resolvedDate
      if (currentDateReference && currentDate !== pendingDate) {
        await updateSessionJourney(sessionId, tenantSlug, actorKey, {
          pendingTime: null,
          pendingTimeDate: null,
          pendingTimeExpiresAt: null,
          pendingTimeAttempts: null,
        })
        journeyAfterPendingTime = {
          ...journeyAfterPendingTime,
          pendingTime: null,
          pendingTimeDate: null,
          pendingTimeExpiresAt: null,
          pendingTimeAttempts: null,
        }
      } else {
        const pendingCatalog = await getOperationalCatalog(tenantSlug)
        const pendingResolution =
          pendingCatalog && journeyAfterPendingTime
            ? resolvePendingBookingContext(pendingCatalog, journeyAfterPendingTime)
            : null
        if (pendingResolution?.kind === 'ready') {
          await updateSessionJourney(sessionId, tenantSlug, actorKey, {
            resolvedProfessionalId: pendingResolution.journey.resolvedProfessionalId!,
            resolvedSpecialtyId: pendingResolution.journey.resolvedSpecialtyId!,
            resolvedUnitId: pendingResolution.journey.resolvedUnitId!,
            resolvedServiceId: pendingResolution.journey.resolvedServiceId!,
          })
          const resolvedJourney = pendingResolution.journey
          const otpSatisfied = !env.OTP_ENABLED || resolvedJourney.isPhoneVerified === true
          const contextComplete = Boolean(
            resolvedJourney.patientName &&
            resolvedJourney.resolvedUnitId &&
            resolvedJourney.resolvedSpecialtyId &&
            resolvedJourney.resolvedProfessionalId &&
            resolvedJourney.resolvedServiceId &&
            pendingDate,
          )
          if (contextComplete && otpSatisfied && pendingTime) {
            const claimed = await claimPendingAppointmentTime({
              sessionId,
              tenantSlug,
              actorKey,
              time: pendingTime,
              date: pendingDate!,
            })
            if (claimed) {
              forceToolName = 'reservar_consulta'
              forcedToolArguments = {
                paciente: resolvedJourney.patientName,
                unitId: resolvedJourney.resolvedUnitId,
                specialtyId: resolvedJourney.resolvedSpecialtyId,
                professionalId: resolvedJourney.resolvedProfessionalId,
                serviceId: resolvedJourney.resolvedServiceId,
                data: pendingDate,
                hora: pendingTime,
              }
            }
          }
        } else if (
          pendingResolution?.kind === 'needs-input' &&
          lastUserTurn &&
          assistantRequestedCatalogInput(chatContext.allMessages) &&
          isAmbiguousCatalogAnswer(lastUserTurn) &&
          !isClarificationQuestion(lastUserTurn)
        ) {
          const attempts = (journeyAfterPendingTime.pendingTimeAttempts ?? 0) + 1
          if (attempts >= 3) {
            await updateSessionJourney(sessionId, tenantSlug, actorKey, {
              pendingTime: null,
              pendingTimeDate: null,
              pendingTimeExpiresAt: null,
              pendingTimeAttempts: null,
            })
            await writeOperationalFallback(
              res,
              sessionId,
              tenantSlug,
              actorKey,
              chatContext.turnMessages,
              chatContext.ragSources,
              'Não consegui identificar essa opção. Posso encaminhar o pedido para a clínica.',
            )
            return
          }
          await updateSessionJourney(sessionId, tenantSlug, actorKey, {
            pendingTimeAttempts: attempts,
          })
          await writeOperationalFallback(
            res,
            sessionId,
            tenantSlug,
            actorKey,
            chatContext.turnMessages,
            chatContext.ragSources,
            pendingResolution.message,
          )
          return
        } else if (
          lastUserTurn &&
          !isClarificationQuestion(lastUserTurn) &&
          !extractDateReference(lastUserTurn) &&
          !extractNaturalTimeSelection(lastUserTurn)
        ) {
          await updateSessionJourney(sessionId, tenantSlug, actorKey, {
            pendingTime: null,
            pendingTimeDate: null,
            pendingTimeExpiresAt: null,
            pendingTimeAttempts: null,
          })
        }
      }
    }

    if (
      !forceToolName &&
      patientNameCapturedThisTurn &&
      !pendingProposal &&
      tenantResult.value.tools?.includes('agenda') &&
      timeJourney?.isPhoneVerified === true &&
      timeJourney.patientName &&
      timeJourney.resolvedUnitId &&
      timeJourney.resolvedSpecialtyId &&
      timeJourney.resolvedProfessionalId &&
      timeJourney.resolvedServiceId &&
      timeJourney.resolvedDate &&
      timeJourney.resolvedTime
    ) {
      forceToolName = 'reservar_consulta'
      forcedToolArguments = {
        paciente: timeJourney.patientName,
        unitId: timeJourney.resolvedUnitId,
        specialtyId: timeJourney.resolvedSpecialtyId,
        professionalId: timeJourney.resolvedProfessionalId,
        serviceId: timeJourney.resolvedServiceId,
        data: timeJourney.resolvedDate,
        hora: timeJourney.resolvedTime,
      }
    }

    if (
      !selectedTime &&
      !journeyAfterPendingTime?.pendingTime &&
      resolvedAfterIntent?.kind === 'needs-input' &&
      Boolean(
        journeyAfterIntent?.pendingProfessionalId ?? journeyAfterIntent?.resolvedProfessionalId,
      )
    ) {
      await writeOperationalFallback(
        res,
        sessionId,
        tenantSlug,
        actorKey,
        chatContext.turnMessages,
        chatContext.ragSources,
        resolvedAfterIntent.message,
      )
      return
    }

    if (
      !timeSelection &&
      !pendingProposal &&
      assistantRepeatedProposalGuard(chatContext.allMessages)
    ) {
      await writeOperationalFallback(
        res,
        sessionId,
        tenantSlug,
        actorKey,
        chatContext.turnMessages,
        chatContext.ragSources,
        'Não consegui concluir essa marcação com segurança. Posso encaminhar o pedido para a clínica.',
      )
      return
    }

    // A complete-turn value that parses as a time but is outside the appointment grid must not
    // reach the LLM: the model could treat it as a valid slot or invent a refusal reason. Query
    // availability afresh and return the authoritative current grid instead of replaying a
    // previously listed slot list.
    if (timeSelection && !timeSelection.ok && tenantResult.value.tools?.includes('agenda')) {
      const journey = await getSessionJourney(sessionId, tenantSlug, actorKey)
      const otpSatisfied = !env.OTP_ENABLED || journey?.isPhoneVerified === true
      const contextComplete = Boolean(
        journey?.resolvedUnitId &&
        journey.resolvedSpecialtyId &&
        journey.resolvedProfessionalId &&
        journey.resolvedServiceId &&
        journey.resolvedDate,
      )
      if (
        otpSatisfied &&
        contextComplete &&
        journey?.resolvedDate &&
        journey.resolvedProfessionalId
      ) {
        const agenda = getTools(['agenda']).find((tool) =>
          tool.functions.some((fn) => fn.name === 'buscar_disponibilidade'),
        )
        if (agenda) {
          const availability = await agenda.handler({
            function: 'buscar_disponibilidade',
            arguments: {
              data: journey.resolvedDate,
              professionalId: journey.resolvedProfessionalId,
              forceFresh: true,
              allowIncompleteContext: true,
            },
            tenantSlug,
            tenantConfig: tenantResult.value,
            sessionId,
            actorKey,
            channel: 'web',
            ...(lastUserTurn ? { userTurnText: lastUserTurn } : {}),
          } satisfies ToolCall)
          const result = availability as {
            horarios?: Array<{ horario?: string }>
            mensagem?: string
          }
          const horarios = (result.horarios ?? [])
            .map((slot) => slot.horario)
            .filter((slot): slot is string => typeof slot === 'string')
          const response = horarios.length
            ? `${timeSelection.message} Horários disponíveis para ${journey.resolvedDate}: ${horarios.join(', ')}.`
            : (result.mensagem ??
              `${timeSelection.message} Não há horários disponíveis para essa data.`)
          await writeOperationalFallback(
            res,
            sessionId,
            tenantSlug,
            actorKey,
            chatContext.turnMessages,
            chatContext.ragSources,
            response,
          )
          return
        }
      }
    }

    if (
      !pendingProposal &&
      lastUserTurn &&
      isUnambiguousProposalAffirmation(lastUserTurn) &&
      assistantRequestedBookingConfirmation(chatContext.allMessages)
    ) {
      const journey = await getSessionJourney(sessionId, tenantSlug, actorKey)
      const canCreateProposal = Boolean(
        journey?.resolvedUnitId &&
        journey.resolvedSpecialtyId &&
        journey.resolvedProfessionalId &&
        journey.resolvedServiceId &&
        journey.resolvedDate &&
        journey.resolvedTime &&
        journey.isPhoneVerified,
      )
      if (journey && canCreateProposal && tenantResult.value.tools?.includes('agenda')) {
        forceToolName = 'reservar_consulta'
        forcedToolArguments = {
          ...(journey.patientName ? { paciente: journey.patientName } : {}),
          unitId: journey.resolvedUnitId,
          specialtyId: journey.resolvedSpecialtyId,
          professionalId: journey.resolvedProfessionalId,
          serviceId: journey.resolvedServiceId,
          data: journey.resolvedDate,
          hora: journey.resolvedTime,
        }
      } else {
        await writeOperationalFallback(
          res,
          sessionId,
          tenantSlug,
          actorKey,
          chatContext.turnMessages,
          chatContext.ragSources,
          'Não há uma marcação pendente de confirmação. Pode indicar o horário que prefere?',
        )
        return
      }
    }

    // With the orchestrator enabled, availability is server-owned. The LLM may extract
    // intent, but it must never be the component that calls buscar_disponibilidade or
    // invents a second schedule list. Resolve the relative date, query the authoritative
    // source, persist one ScheduleOffer and render the response here.
    if (
      bookingOrchestratorEnabled(tenantResult.value) &&
      explicitDateReference &&
      !pendingProposal &&
      timeJourney?.resolvedUnitId &&
      timeJourney.resolvedSpecialtyId &&
      timeJourney.resolvedProfessionalId &&
      timeJourney.resolvedServiceId &&
      timeJourney.resolvedDate &&
      (!timeSelection || !timeSelection.ok)
    ) {
      const prepared = await resolveOrchestratedAvailability({
        tenantSlug,
        tenantConfig: tenantResult.value,
        sessionId,
        actorKey,
        journey: timeJourney,
        date: timeJourney.resolvedDate,
      })
      if (prepared.code === 'EXTERNAL_SERVICE_ERROR') {
        const failureCount = nextBookingFailureCount(timeJourney.bookingFailureCount, prepared.code)
        await updateSessionJourney(sessionId, tenantSlug, actorKey, {
          bookingFailureCount: failureCount,
        })
        await writeOperationalFallback(
          res,
          sessionId,
          tenantSlug,
          actorKey,
          chatContext.turnMessages,
          chatContext.ragSources,
          failureCount >= 2
            ? bookingHumanFallbackText(tenantResult.value)
            : 'Não foi possível validar a disponibilidade neste momento. Tente novamente mais tarde.',
          failureCount >= 2 ? 'HANDOFF_ESCALATE_AFTER_RETRIES' : prepared.code,
        )
        return
      }
      await updateSessionJourney(sessionId, tenantSlug, actorKey, { bookingFailureCount: 0 })
      const language = detectSessionLanguage(chatContext.allMessages)
      const clickable =
        tenantResult.value.agent?.clickableOptions === true &&
        requestData.clientCapabilities?.includes('options') === true
      const options = clickable
        ? buildClickableScheduleOptions(
            prepared.record,
            language,
            0,
            prepared.offer?.scheduleOfferId,
          )
        : undefined
      await writeOperationalFallback(
        res,
        sessionId,
        tenantSlug,
        actorKey,
        chatContext.turnMessages,
        chatContext.ragSources,
        orchestratedAvailabilityText(timeJourney, prepared.slots, Boolean(options)),
        undefined,
        options,
      )
      return
    }

    const operationalContext = await resolveOperationalContext(
      res,
      tenantSlug,
      sessionId,
      actorKey,
      chatContext,
      tenantResult.value.tools?.includes('agenda') ?? false,
    )
    if (operationalContext.handled) {
      return
    }
    const paymentAwareContext = [
      operationalContext.context,
      paymentStateContext(persistedPaymentState),
    ]
      .filter(Boolean)
      .join('\n\n')

    const tools = tenantResult.value.tools ? getTools(tenantResult.value.tools) : undefined
    const detectedLang = detectSessionLanguage(chatContext.allMessages)
    let streamResult
    try {
      streamResult = tenantResult.value.agent?.enabled
        ? await routeMessage(
            chatContext.allMessages,
            paymentAwareContext,
            tenantResult.value,
            tools,
            sessionId,
            detectedLang,
            actorKey,
            'web',
            abortController.signal,
            forceToolName,
            forcedToolArguments,
            requestData.clientCapabilities,
            persistedPaymentState.kind === 'none' ? undefined : persistedPaymentState.kind,
          )
        : await streamChat(
            chatContext.allMessages,
            paymentAwareContext,
            tenantResult.value,
            tools,
            sessionId,
            detectedLang,
            actorKey,
            'web',
            abortController.signal,
            forceToolName,
            forcedToolArguments,
            requestData.clientCapabilities,
            persistedPaymentState.kind === 'none' ? undefined : persistedPaymentState.kind,
          )
    } catch (error) {
      if (abortController.signal.aborted || isAbortError(error)) {
        cleanupCloseListener()
        if (!res.writableEnded) res.end()
        return
      }
      throw error
    }
    if (!streamResult.ok) {
      if (abortController.signal.aborted) {
        cleanupCloseListener()
        if (!res.writableEnded) res.end()
        return
      }
      res.status(streamResult.error.statusHttp).json({
        error: { code: streamResult.error.code, message: streamResult.error.message },
      })
      return
    }

    setSseHeaders(res, sessionId, chatContext.ragSources)

    let assistantContent = ''
    let streamCompleted = false
    let lastBookingCode: string | undefined
    let deferredDoneChunk: ChatChunk | undefined

    try {
      for await (const chunk of streamResult.value) {
        if (abortController.signal.aborted) break
        if (chunk.bookingCode) lastBookingCode = chunk.bookingCode
        if (chunk.done && bookingOrchestratorEnabled(tenantResult.value)) {
          deferredDoneChunk = chunk
          continue
        }
        if (!chunk.done) {
          assistantContent += chunk.delta
        }
        res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      }
      streamCompleted = !abortController.signal.aborted
    } catch (error) {
      if (!abortController.signal.aborted && !isAbortError(error)) throw error
      logger.info(
        { event: 'chat.stream.aborted', tenantSlug, sessionId },
        'Cliente desconectou durante o stream SSE',
      )
    } finally {
      cleanupCloseListener()
      if (streamCompleted) {
        try {
          if (bookingOrchestratorEnabled(tenantResult.value) && lastBookingCode) {
            const currentJourney = await getSessionJourney(sessionId, tenantSlug, actorKey)
            const outcome =
              lastBookingCode === 'TIME_SLOT_UNAVAILABLE' ||
              lastBookingCode === 'EXTERNAL_SERVICE_ERROR'
                ? {
                    code: lastBookingCode,
                    nextAction: 'retry_same_action' as const,
                    reason: 'tool_outcome',
                  }
                : {
                    code: 'PROPOSAL_CREATED' as const,
                    nextAction: 'continue' as const,
                    reason: 'proposal_created',
                  }
            const failureCount = nextBookingFailureCount(
              currentJourney?.bookingFailureCount,
              outcome.code as
                | 'TIME_SLOT_UNAVAILABLE'
                | 'EXTERNAL_SERVICE_ERROR'
                | 'PROPOSAL_CREATED',
            )
            await updateSessionJourney(sessionId, tenantSlug, actorKey, {
              bookingFailureCount: failureCount,
            })
            if (
              failureCount >= 2 &&
              (outcome.code === 'TIME_SLOT_UNAVAILABLE' ||
                outcome.code === 'EXTERNAL_SERVICE_ERROR')
            ) {
              const fallback = bookingHumanFallbackText(tenantResult.value)
              assistantContent = `${assistantContent}${fallback}`
              res.write(
                `data: ${JSON.stringify({ delta: fallback, done: false, bookingCode: 'HANDOFF_ESCALATE_AFTER_RETRIES' })}\n\n`,
              )
            }
          }
          const hasSessionConflict = await persistConversation(
            sessionId,
            tenantSlug,
            actorKey,
            chatContext.turnMessages,
            assistantContent,
          )
          if (hasSessionConflict) {
            writeSessionConflictEvent(res)
          } else if (deferredDoneChunk && !res.writableEnded) {
            res.write(`data: ${JSON.stringify(deferredDoneChunk)}\n\n`)
          }
        } catch (saveErr) {
          const errorRecord =
            saveErr && typeof saveErr === 'object' ? (saveErr as Record<string, unknown>) : {}
          logger.error(
            {
              event: 'chat.persist_conversation.failed',
              tenantSlug,
              route: 'POST /chat/:tenant',
              stage: 'persist_conversation',
              errorName: saveErr instanceof Error ? saveErr.name : 'UnknownError',
              ...(typeof errorRecord['code'] === 'string'
                ? { errorCode: errorRecord['code'] }
                : {}),
            },
            'Failed to save session messages',
          )
        }
      }
      if (!res.writableEnded) res.end()
    }
  }),
)

export { router as chatRouter, extractPendingOtpCode, otpTransportMessage }
