import OpenAI from 'openai'
import { env } from '../env'
import { logger } from '../logger'
import {
  bookingOrchestratorEnabled,
  classifyBookingToolResult,
  persistBookingScheduleOffer,
} from '@services/booking-orchestrator.service'
import { availabilityInstruction, buildClickableScheduleOptions } from './clickable-options.service'
import { getSessionJourney } from '@repositories/session.repository'
import { AppError, ErrorCode } from '@core/errors'
import { abortableDelay, isAbortError, throwIfAborted } from '@core/abort'
import { ok, err, type Result } from '@core/result'
import type { TenantConfig, Message, ChatChunk, ToolContract } from '@shared/types'
import { type DetectedLanguage, buildLanguageLock } from './language.service'

// maxRetries:0 — o retry automático e silencioso do SDK (padrão 2 tentativas) escondia
// rate-limit (429) atrás de latências de 7-18s sem nenhum log. O retry abaixo substitui
// esse comportamento por tentativas visíveis (logadas com os headers de rate-limit).
const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 0 })

const MAX_TOOL_DEPTH = 5
const SLOW_LLM_CALL_MS = 8000
const LLM_CALL_MAX_ATTEMPTS = 3
const LLM_CALL_BASE_DELAY_MS = 500
const LLM_CALL_MAX_DELAY_MS = 8000
const FALLBACK_MESSAGE =
  'Desculpe, estou com uma instabilidade técnica neste momento. Por favor, tente novamente em instantes.'

function sanitizeToolArguments(args: Record<string, unknown>): Record<string, unknown> {
  const allowed = new Set([
    'unitId',
    'specialtyId',
    'professionalId',
    'serviceId',
    'data',
    'hora',
    'date',
    'time',
    'scheduleOfferId',
  ])
  return Object.fromEntries(
    Object.entries(args).filter(
      ([key, value]) =>
        allowed.has(key) && (typeof value === 'string' || typeof value === 'boolean'),
    ),
  )
}

export function toolResultCode(result: unknown): string {
  if (!result || typeof result !== 'object') return 'UNKNOWN'
  const value = result as Record<string, unknown>
  if (typeof value.error === 'string') return value.error
  if (typeof value.code === 'string') return value.code
  if (value.sucesso === true || value.confirmado === true) return 'OK'
  if (Array.isArray(value.horarios)) return 'OK'
  if (
    value.catalogoDisponivel === true ||
    Array.isArray(value.ofertas) ||
    typeof value.propostaId === 'string' ||
    typeof value.data === 'string'
  )
    return 'OK'
  return 'UNKNOWN'
}

function toOpenAIMessage(m: Message): OpenAI.ChatCompletionMessageParam {
  if (m.role === 'system') return { role: 'system', content: m.content }
  if (m.role === 'assistant') return { role: 'assistant', content: m.content }
  return { role: 'user', content: m.content }
}

interface OpenAIErrorLike {
  status?: number
  headers?: Headers | Record<string, string>
  message?: string
}

function getHeader(
  headers: Headers | Record<string, string> | undefined,
  key: string,
): string | undefined {
  if (!headers) return undefined
  if (typeof (headers as Headers).get === 'function')
    return (headers as Headers).get(key) ?? undefined
  return (headers as Record<string, string>)[key]
}

function extractRateLimitInfo(error: unknown): {
  remainingTokens: string | undefined
  remainingRequests: string | undefined
  retryAfter: string | undefined
} {
  const headers = (error as OpenAIErrorLike)?.headers
  return {
    remainingTokens: getHeader(headers, 'x-ratelimit-remaining-tokens'),
    remainingRequests: getHeader(headers, 'x-ratelimit-remaining-requests'),
    retryAfter: getHeader(headers, 'retry-after'),
  }
}

/**
 * Chama openai.chat.completions.create com retry explícito e logado (em vez do retry
 * silencioso do SDK). Cada tentativa falhada (429 ou outro erro) é logada com os headers
 * de rate-limit disponíveis, para que a causa fique visível nos logs em vez de aparecer
 * só como uma chamada lenta sem explicação.
 */
async function createChatCompletionWithRetry(
  params: OpenAI.ChatCompletionCreateParamsStreaming,
  depth: number,
  signal?: AbortSignal,
): Promise<AsyncIterable<OpenAI.ChatCompletionChunk>> {
  let lastError: unknown
  for (let attempt = 1; attempt <= LLM_CALL_MAX_ATTEMPTS; attempt++) {
    throwIfAborted(signal)
    try {
      return await openai.chat.completions.create(params, { signal })
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error
      lastError = error
      const status = (error as OpenAIErrorLike)?.status
      const isRateLimited = status === 429
      const rateLimitInfo = extractRateLimitInfo(error)
      logger.warn(
        {
          event: isRateLimited ? 'llm.call.rate_limited' : 'llm.call.error',
          depth,
          attempt,
          maxAttempts: LLM_CALL_MAX_ATTEMPTS,
          status,
          ...rateLimitInfo,
          message: error instanceof Error ? error.message : 'unknown error',
        },
        isRateLimited ? 'OpenAI retornou 429 (rate limit)' : 'Chamada OpenAI falhou',
      )
      if (attempt === LLM_CALL_MAX_ATTEMPTS) break
      const retryAfterMs = rateLimitInfo.retryAfter
        ? Number(rateLimitInfo.retryAfter) * 1000
        : Number.NaN
      const delayMs = Number.isFinite(retryAfterMs)
        ? Math.min(retryAfterMs, LLM_CALL_MAX_DELAY_MS)
        : Math.min(LLM_CALL_BASE_DELAY_MS * 2 ** (attempt - 1), LLM_CALL_MAX_DELAY_MS)
      await abortableDelay(delayMs, signal)
    }
  }
  throw lastError
}

export async function streamChat(
  messages: Message[],
  context: string,
  config: TenantConfig,
  tools?: ToolContract[],
  sessionId?: string,
  detectedLanguage?: DetectedLanguage,
  actorKey?: string,
  channel?: 'web' | 'whatsapp',
  signal?: AbortSignal,
  forceToolName?: string,
  forcedToolArguments?: Record<string, unknown>,
  clientCapabilities?: readonly string[],
  persistedPaymentState?:
    | 'pending'
    | 'awaiting_confirmation'
    | 'paid'
    | 'expired'
    | 'cancelled'
    | 'stripe_unavailable',
): Promise<Result<AsyncGenerator<ChatChunk>, AppError>> {
  const today = new Date().toISOString().slice(0, 10)
  const basePrompt = `${config.persona.systemPrompt}\n\nData de hoje: ${today}`
  const languageLock = detectedLanguage ? buildLanguageLock(detectedLanguage) : ''
  const systemContent =
    context.length > 0
      ? `${basePrompt}\n\nContexto relevante:\n${context}${languageLock}`
      : `${basePrompt}${languageLock}`

  const allMessages: OpenAI.ChatCompletionMessageParam[] = [
    { role: 'system', content: systemContent },
    ...messages.map(toOpenAIMessage),
  ]

  const openaiTools = tools?.flatMap((t) =>
    t.functions.map(
      (f): OpenAI.ChatCompletionTool => ({
        type: 'function',
        function: {
          name: f.name,
          description: f.description,
          parameters: f.parameters ?? {},
        },
      }),
    ),
  )

  try {
    const base = {
      model: config.llm.model,
      temperature: config.llm.temperature,
      max_tokens: config.llm.maxTokens,
      messages: allMessages,
      stream: true as const,
      ...(forceToolName &&
      openaiTools?.some((tool) => tool.type === 'function' && tool.function.name === forceToolName)
        ? { tool_choice: { type: 'function' as const, function: { name: forceToolName } } }
        : {}),
    }

    const createStartedAt = Date.now()
    const stream =
      openaiTools !== undefined && openaiTools.length > 0
        ? await createChatCompletionWithRetry({ ...base, tools: openaiTools }, 0, signal)
        : await createChatCompletionWithRetry(base, 0, signal)
    logger.info(
      {
        event: 'llm.call',
        stage: 'chat.create',
        depth: 0,
        model: config.llm.model,
        durationMs: Date.now() - createStartedAt,
      },
      'OpenAI stream connection established',
    )

    return ok(
      chunkGenerator(
        stream,
        allMessages,
        config,
        tools,
        openaiTools,
        0,
        sessionId,
        detectedLanguage,
        actorKey,
        channel,
        undefined,
        signal,
        forceToolName,
        forcedToolArguments,
        clientCapabilities,
        persistedPaymentState,
      ),
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error'
    return err(
      new AppError(ErrorCode.LLM_FAILED, `LLM stream failed: ${message}`, 500, {
        model: config.llm.model,
      }),
    )
  }
}

type AccumulatedCall = { id: string; name: string; argumentsStr: string }

/** Nome da tool de reserva — única fonte de verdade para identificar o tool_call crítico
 * que exige validação determinística da mensagem final (ver `BookingState` abaixo). */
const RESERVAR_CONSULTA_TOOL_NAME = 'reservar_consulta'

/**
 * BUG-FIX (2026-07-24 — confirmação de marcação alucinada pelo LLM): o texto final gerado pelo
 * LLM depois de uma tool_call nunca era validado contra o resultado REAL da tool — um utilizador
 * real recebeu "Consulta confirmada! ID: 6a62473a9fbcd0ed388adfda" sem que `reservar_consulta`
 * tivesse sucedido (ou sequer sido chamada), com o `_id` provado ausente em toda a BD e logs de
 * produção. `BookingState` é propagado por referência ao longo de toda a cadeia recursiva de
 * `chunkGenerator` desta MESMA resposta de chat, registando se `reservar_consulta` foi chamada
 * nesta resposta e com que resultado real — para que a ronda final (texto em linguagem natural)
 * possa ser validada/substituída antes de chegar ao utilizador, em vez de confiar cegamente no
 * que o LLM decidir escrever.
 */
interface BookingState {
  /** `reservar_consulta` foi invocada pelo menos uma vez nesta resposta (nesta troca de chat). */
  attempted: boolean
  /** Alguma invocação de `reservar_consulta` devolveu `sucesso:true` com um `consultaId` real. */
  confirmed: boolean
  /** Proposta persistida; texto do modelo não pode apresentá-la como consulta confirmada. */
  proposalMessage?: string
  /** true quando a reserva está em pending_payment — o LLM deve partilhar o link; a guardrail
   * não substitui o texto (que contém o checkoutUrl), mas bloqueia falsas confirmações. */
  paymentPending?: boolean
  persistedPaymentState?:
    | 'pending'
    | 'awaiting_confirmation'
    | 'paid'
    | 'expired'
    | 'cancelled'
    | 'stripe_unavailable'
  /** Mensagem determinística (já construída pela tool, com dados reais) da reserva confirmada — usada
   *  como fallback em português quando `details` não está disponível. */
  message?: string
  /** Dados estruturados da reserva confirmada — permite construir a confirmação no idioma
   *  detetado da conversa (ver `formatBookingConfirmation`) em vez de forçar sempre português. */
  details?: BookingDetails
  /** Avisos estruturados da reserva confirmada (consulta duplicada / risco elevado de falta) —
   *  ver `formatBookingWarnings`. Sem isto, o Fix 5 descartava silenciosamente estes avisos, pois
   *  passou a ignorar por completo o texto livre do LLM em caso de sucesso confirmado (BUG-FIX
   *  2026-07-24: avisos deixavam de chegar ao utilizador mesmo quando a tool os devolvia). */
  warnings?: BookingWarnings
  /** Erro/mensagem real da invocação de `reservar_consulta` mais recente que NÃO teve sucesso. */
  lastError?: string
}

interface BookingDetails {
  consultaId: string
  paciente: string
  data: string
  hora: string
  unidade?: string
  especialidade?: string
  morada?: string
}

interface BookingWarnings {
  /** Número de consultas activas futuras já existentes para o mesmo telefone (aviso não-
   *  bloqueante de possível duplicado). */
  existingCount?: number
  /** `true` quando `aviso_risco.nivel === 'Alto'` (score de risco de falta calculado pela tool). */
  highNoShowRisk?: boolean
}

/**
 * Constrói a mensagem de confirmação de marcação no idioma detetado da conversa. Só distingue
 * 'en' — 'pt' e 'other' usam o template em português (mesmo comportamento de fallback de
 * `buildLanguageLock`, onde 'other' deixa o modelo decidir; aqui, sem modelo envolvido, o
 * default do tenant é português).
 */
function formatBookingConfirmation(details: BookingDetails, lang: DetectedLanguage): string {
  if (lang === 'en') {
    const unidadeInfo = details.unidade ? ` | Unit: ${details.unidade}` : ''
    const specialtyInfo = details.especialidade ? ` | Specialty: ${details.especialidade}` : ''
    const addressInfo = details.morada ? ` | Address: ${details.morada}` : ''
    return `Appointment confirmed! ID: ${details.consultaId} | Patient: ${details.paciente} | Date: ${details.data} | Time: ${details.hora}${specialtyInfo}${unidadeInfo}${addressInfo}.`
  }
  const specialtyInfo = details.especialidade ? ` | Especialidade: ${details.especialidade}` : ''
  const unidadeInfo = details.unidade ? ` | Unidade: ${details.unidade}` : ''
  const addressInfo = details.morada ? ` | Morada: ${details.morada}` : ''
  return `Consulta confirmada! ID: ${details.consultaId} | Paciente: ${details.paciente} | Data: ${details.data} | Hora: ${details.hora}${specialtyInfo}${unidadeInfo}${addressInfo}.`
}

/**
 * Constrói os parágrafos de aviso (consulta duplicada / risco elevado de falta) a acrescentar
 * à confirmação, no idioma detetado da conversa. Substitui a reformulação que antes ficava a
 * cargo do LLM (ver instrução do passo 10 nos overlays de agendamento dos tenants) — necessário
 * porque o Fix 5 deixa de confiar no texto livre do LLM em caso de sucesso confirmado.
 */
function formatBookingWarnings(
  details: BookingDetails,
  warnings: BookingWarnings | undefined,
  lang: DetectedLanguage,
): string {
  if (!warnings) return ''
  const parts: string[] = []
  if (warnings.existingCount) {
    parts.push(
      lang === 'en'
        ? `Note: you already had ${warnings.existingCount} appointment(s) scheduled. Let us know if you'd like to keep this new booking in addition to the existing one(s).`
        : `Nota: já tinha ${warnings.existingCount} consulta(s) agendada(s). Diga-nos se pretende manter esta nova marcação além da(s) existente(s).`,
    )
  }
  if (warnings.highNoShowRisk) {
    parts.push(
      lang === 'en'
        ? `To secure your appointment, please let us know in advance if you can't attend. You can easily cancel using ID ${details.consultaId}.`
        : `Para garantir a sua consulta, pedimos que nos avise com antecedência caso não possa comparecer. Pode cancelar facilmente usando o ID ${details.consultaId}.`,
    )
  }
  return parts.length > 0 ? `\n\n${parts.join('\n\n')}` : ''
}

/**
 * Heurística conservadora (falsos positivos são preferíveis a falsos negativos, dado o domínio de
 * dados de saúde): considera que o texto tenta confirmar uma marcação se contiver a palavra
 * "confirmad[ao]"/"confirmed", OU um token de 24 caracteres hexadecimais (formato de ObjectId do
 * MongoDB — exactamente o formato do `_id` inventado no incidente real) que não corresponda ao ID
 * de uma reserva realmente confirmada nesta resposta.
 */
const CONFIRMATION_WORD_PATTERN = /\bconfirmad[ao]\b|\bconfirmed\b/i
const OBJECT_ID_PATTERN = /\b[a-f0-9]{24}\b/i

function looksLikeUnverifiedBookingConfirmation(
  text: string,
  confirmedConsultaId?: string,
): boolean {
  if (!text) return false
  const idMatch = OBJECT_ID_PATTERN.exec(text)
  if (idMatch && idMatch[0].toLowerCase() !== confirmedConsultaId?.toLowerCase()) return true
  return CONFIRMATION_WORD_PATTERN.test(text)
}

function containsKnownTemplateMarker(text: string): boolean {
  return /\[(?:Especialidade|especialidade)\b|\[(?:Nome da Unidade|nome da unidade)\b|\[(?:Morada da Unidade|morada da unidade)\b/i.test(
    text,
  )
}

function looksLikeUnbackedProposalRequest(text: string): boolean {
  return /\bconfirma(?:r)?\b[\s\S]{0,80}\bmarca(?:ção|cao)\b|\bconfirma a marca(?:ção|cao)\b/i.test(
    text,
  )
}

/**
 * Decide o texto final a enviar ao utilizador quando `reservar_consulta` participou nesta
 * resposta: nunca deixa o texto livre do LLM ser a única fonte de verdade sobre o sucesso/
 * insucesso da marcação.
 * - Sucesso confirmado: ignora sempre o texto do LLM e usa a mensagem determinística da própria
 *   tool (já inclui `consultaId`/data/hora reais) — elimina por construção o risco do LLM alterar
 *   ou inventar o ID.
 * - Sem sucesso confirmado: deixa passar o texto do LLM tal como está, EXCEPTO se ele parecer estar
 *   a confirmar uma marcação que não aconteceu — nesse caso substitui pelo erro real da tool.
 */
function resolveBookingAwareFinalText(
  llmText: string,
  bookingState: BookingState,
  detectedLanguage?: DetectedLanguage,
): string {
  if (bookingState.confirmed && bookingState.details) {
    return (
      formatBookingConfirmation(bookingState.details, detectedLanguage ?? 'pt') +
      formatBookingWarnings(bookingState.details, bookingState.warnings, detectedLanguage ?? 'pt')
    )
  }
  if (bookingState.confirmed && bookingState.message) {
    return bookingState.message
  }
  if (bookingState.proposalMessage) {
    return bookingState.proposalMessage
  }
  if (bookingState.paymentPending) {
    // pending_payment is a legitimate state — always return LLM text which contains the checkout URL.
    // The anti-hallucination guardrail is irrelevant here: the slot is NOT confirmed, so the LLM
    // correctly presents the payment link (which may contain the appointmentId triggering the regex).
    return llmText
  }
  if (
    bookingState.persistedPaymentState === 'stripe_unavailable' &&
    (looksLikeUnbackedProposalRequest(llmText) || looksLikeUnverifiedBookingConfirmation(llmText))
  ) {
    return 'Não consegui confirmar o estado do pagamento neste momento. Não criei um novo checkout; tente novamente mais tarde.'
  }
  if (bookingState.attempted && looksLikeUnverifiedBookingConfirmation(llmText)) {
    return bookingState.lastError
      ? `Não foi possível concluir a marcação: ${bookingState.lastError}`
      : 'Não foi possível confirmar a marcação. Por favor, tente novamente ou repita o pedido ao utilizador.'
  }
  if (looksLikeUnbackedProposalRequest(llmText)) {
    return bookingState.attempted
      ? 'Não foi possível preparar uma proposta real para esse horário. Indique outro horário disponível.'
      : 'Ainda não há uma proposta real pendente. Indique a data e o horário que prefere para eu verificar a disponibilidade.'
  }
  if (containsKnownTemplateMarker(llmText)) {
    return 'Não há uma marcação pendente de confirmação. Pode indicar o horário que prefere?'
  }
  return llmText
}

async function* chunkGenerator(
  stream: AsyncIterable<OpenAI.ChatCompletionChunk>,
  allMessages: OpenAI.ChatCompletionMessageParam[],
  config: TenantConfig,
  tools: ToolContract[] | undefined,
  openaiTools: OpenAI.ChatCompletionTool[] | undefined,
  depth: number,
  sessionId?: string,
  detectedLanguage?: DetectedLanguage,
  actorKey?: string,
  channel?: 'web' | 'whatsapp',
  bookingState?: BookingState,
  signal?: AbortSignal,
  forceToolName?: string,
  forcedToolArguments?: Record<string, unknown>,
  clientCapabilities?: readonly string[],
  persistedPaymentState?: BookingState['persistedPaymentState'],
  suppressScheduleNarrative = false,
  schedulePresentationText?: string,
): AsyncGenerator<ChatChunk> {
  const currentBookingState: BookingState = bookingState ?? { attempted: false, confirmed: false }
  if (persistedPaymentState) currentBookingState.persistedPaymentState = persistedPaymentState
  if (persistedPaymentState === 'pending' || persistedPaymentState === 'awaiting_confirmation') {
    currentBookingState.paymentPending = persistedPaymentState === 'pending'
  }
  // Só entra em modo "buffered" (sem streaming token-a-token da ronda final) quando o tenant tem
  // a tool de reserva disponível nesta conversa — mantém o TTFB rápido para todas as outras
  // interacções (FAQ/RAG), pagando o custo de latência extra só onde o risco de alucinação de
  // confirmação de marcação existe de facto.
  const hasReservationTool =
    tools?.some((t) => t.functions.some((f) => f.name === RESERVAR_CONSULTA_TOOL_NAME)) ?? false

  const accumulator: Record<number, AccumulatedCall> = {}
  const contentParts: string[] = []
  let emittedContentLength = 0
  let generatedSchedulePresentationText: string | undefined
  let finishReason: string | null = null
  const generationStartedAt = Date.now()
  let firstChunkAt: number | undefined

  for await (const chunk of stream) {
    firstChunkAt ??= Date.now()
    const choice = chunk.choices[0]
    if (!choice) continue

    if (choice.finish_reason) finishReason = choice.finish_reason

    const content = choice.delta.content
    if (content) {
      contentParts.push(content)
      if (!hasReservationTool && !suppressScheduleNarrative) {
        const fullText = contentParts.join('')
        if (!containsKnownTemplateMarker(fullText)) {
          yield { delta: content, done: false }
          emittedContentLength = fullText.length
        }
      }
    }

    for (const tc of choice.delta.tool_calls ?? []) {
      const idx = tc.index
      let current = accumulator[idx]
      if (!current) {
        current = { id: tc.id ?? '', name: tc.function?.name ?? '', argumentsStr: '' }
        accumulator[idx] = current
      }
      if (tc.id && !current.id) current.id = tc.id
      if (tc.function?.name && !current.name) current.name = tc.function.name
      if (tc.function?.arguments) current.argumentsStr += tc.function.arguments
    }
  }

  const toolCalls = Object.values(accumulator)
  const generationDurationMs = Date.now() - generationStartedAt
  const ttfbMs = firstChunkAt !== undefined ? firstChunkAt - generationStartedAt : undefined
  logger.info(
    {
      event: 'llm.call',
      stage: 'chat.generation',
      depth,
      model: config.llm.model,
      finishReason,
      toolCallCount: toolCalls.length,
      ttfbMs,
      generationDurationMs,
    },
    'OpenAI generation finished',
  )
  if (generationDurationMs > SLOW_LLM_CALL_MS) {
    logger.warn(
      {
        event: 'llm.call.slow',
        stage: 'chat.generation',
        depth,
        model: config.llm.model,
        generationDurationMs,
        ttfbMs,
      },
      'Geração OpenAI demorou mais que o esperado',
    )
  }

  if (finishReason === 'tool_calls' && tools && toolCalls.length > 0 && depth < MAX_TOOL_DEPTH) {
    const textContent = contentParts.join('')
    const toolCallsList = toolCalls.map((tc) => ({
      id: tc.id,
      type: 'function' as const,
      function: { name: tc.name, arguments: tc.argumentsStr },
    }))

    const assistantMsg: OpenAI.ChatCompletionAssistantMessageParam = textContent
      ? { role: 'assistant', content: textContent, tool_calls: toolCallsList }
      : { role: 'assistant', tool_calls: toolCallsList }

    const toolResults: OpenAI.ChatCompletionToolMessageParam[] = []
    for (const tc of toolCalls) {
      if (signal?.aborted) {
        logger.info(
          { event: 'llm.tool_call.interrupted_before_execution', depth, tool: tc.name },
          'Cliente desconectou antes da execução da tool; ronda encerrada',
        )
        return
      }
      let args: Record<string, unknown> = {}
      try {
        const parsed: unknown = JSON.parse(tc.argumentsStr)
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>
        }
      } catch {
        /* malformed JSON — proceed with empty args */
      }

      // A strict time turn is resolved from the session journey at the HTTP boundary.  Do not
      // let a stale/omitted LLM argument reintroduce a different professional, date or slot.
      // Only non-PII canonical identifiers and the normalized date/time are injected here.
      if (tc.name === RESERVAR_CONSULTA_TOOL_NAME && forcedToolArguments) {
        args = { ...args, ...forcedToolArguments }
      }

      const contract = tools.find((t) => t.functions.some((f) => f.name === tc.name))
      const latestUserTurn = [...allMessages].reverse().find((message) => message.role === 'user')
      const userTurnText = latestUserTurn?.content
      let result: unknown
      const handlerStartedAt = Date.now()
      const bookingTools = new Set([
        'buscar_disponibilidade',
        RESERVAR_CONSULTA_TOOL_NAME,
        'confirmar_proposta_consulta',
        'cancelar_consulta',
      ])
      if (
        bookingOrchestratorEnabled(config) &&
        bookingTools.has(tc.name) &&
        forceToolName !== tc.name
      ) {
        result = {
          code: 'BOOKING_ORCHESTRATOR_REQUIRED',
          error: 'BOOKING_ORCHESTRATOR_REQUIRED',
          mensagem: 'A ação de marcação deve ser resolvida pelo servidor.',
        }
      } else if (
        tc.name === RESERVAR_CONSULTA_TOOL_NAME &&
        (currentBookingState.persistedPaymentState === 'pending' ||
          currentBookingState.persistedPaymentState === 'awaiting_confirmation' ||
          currentBookingState.persistedPaymentState === 'stripe_unavailable')
      ) {
        result = {
          sucesso: false,
          error: 'EXISTING_PAYMENT_REQUIRES_CONFIRMATION',
          mensagem: 'Já existe uma pré-marcação ou pagamento em validação para esta sessão.',
        }
      } else if (contract) {
        try {
          result = await contract.handler({
            function: tc.name,
            arguments: args,
            tenantSlug: config.slug,
            tenantConfig: config,
            ...(sessionId !== undefined ? { sessionId } : {}),
            ...(actorKey !== undefined ? { actorKey } : {}),
            ...(channel !== undefined ? { channel } : {}),
            ...(typeof userTurnText === 'string' ? { userTurnText } : {}),
          })
        } catch (e) {
          result = { error: e instanceof Error ? e.message : 'handler error' }
        }
      } else {
        result = { error: `tool '${tc.name}' not found` }
      }
      const handlerDurationMs = Date.now() - handlerStartedAt
      logger.info(
        {
          event: 'llm.tool_call',
          tool: tc.name,
          depth,
          durationMs: handlerDurationMs,
          ...(contract?.name === 'agenda'
            ? {
                toolName: tc.name,
                tenantSlug: config.slug,
                args: sanitizeToolArguments(args),
                ok: toolResultCode(result) === 'OK',
                resultCode: toolResultCode(result),
                ...(result &&
                typeof result === 'object' &&
                typeof (result as Record<string, unknown>).calendarStatus === 'string'
                  ? { calendarStatus: (result as Record<string, unknown>).calendarStatus }
                  : {}),
                ...(result && typeof result === 'object'
                  ? {
                      unitCount: Array.isArray((result as Record<string, unknown>).unidades)
                        ? ((result as Record<string, unknown>).unidades as unknown[]).length
                        : undefined,
                      professionalCount: Array.isArray(
                        (result as Record<string, unknown>).profissionais,
                      )
                        ? ((result as Record<string, unknown>).profissionais as unknown[]).length
                        : undefined,
                      serviceCount: Array.isArray((result as Record<string, unknown>).servicos)
                        ? ((result as Record<string, unknown>).servicos as unknown[]).length
                        : undefined,
                      offerCount: Array.isArray((result as Record<string, unknown>).ofertas)
                        ? ((result as Record<string, unknown>).ofertas as unknown[]).length
                        : undefined,
                      hasAmbiguity: Boolean(
                        (result as Record<string, unknown>).ambiguous ||
                        (result as Record<string, unknown>).ambiguidade,
                      ),
                    }
                  : {}),
              }
            : {}),
        },
        'Tool handler finished',
      )

      if (signal?.aborted) {
        logger.info(
          { event: 'llm.tool_call.interrupted_after_execution', depth, tool: tc.name },
          'Cliente desconectou durante a tool; não será iniciada nova tool ou ronda OpenAI',
        )
        return
      }

      let clickableAvailability =
        tc.name === 'buscar_disponibilidade' &&
        channel === 'web' &&
        config.agent?.clickableOptions === true &&
        clientCapabilities?.includes('options') === true &&
        result &&
        typeof result === 'object'
          ? buildClickableScheduleOptions(result as Record<string, unknown>, detectedLanguage)
          : null
      let scheduleOfferId: string | undefined
      if (
        tc.name === 'buscar_disponibilidade' &&
        channel === 'web' &&
        sessionId &&
        clickableAvailability &&
        result &&
        typeof result === 'object'
      ) {
        const resultRecord = result as Record<string, unknown>
        // Clickable Web/Widget options must have one durable, server-owned context even
        // when the legacy booking path is selected. Previously this persistence was
        // guarded by bookingOrchestratorEnabled, so the list came from one availability
        // call while /options/select performed a second forceFresh call with no offer ID.
        // Resolve missing IDs from the persisted journey; never trust an LLM-generated ID
        // when the server already has the canonical context.
        const journey = await getSessionJourney(sessionId, config.slug, actorKey)
        const canonicalArgs = {
          unitId: journey?.resolvedUnitId ?? args.unitId,
          specialtyId: journey?.resolvedSpecialtyId ?? args.specialtyId,
          professionalId: journey?.resolvedProfessionalId ?? args.professionalId,
          serviceId: journey?.resolvedServiceId ?? args.serviceId,
          data: journey?.resolvedDate ?? args.data,
        }
        const requiredIds = [
          'unitId',
          'specialtyId',
          'professionalId',
          'serviceId',
          'data',
        ] as const
        if (requiredIds.every((key) => typeof canonicalArgs[key] === 'string')) {
          const slots = Array.isArray(resultRecord.horarios)
            ? resultRecord.horarios
                .map((item) =>
                  item && typeof item === 'object'
                    ? (item as Record<string, unknown>).horario
                    : undefined,
                )
                .filter((value): value is string => typeof value === 'string')
            : []
          const offer = await persistBookingScheduleOffer({
            tenantSlug: config.slug,
            sessionId,
            unitId: canonicalArgs.unitId as string,
            specialtyId: canonicalArgs.specialtyId as string,
            professionalId: canonicalArgs.professionalId as string,
            serviceId: canonicalArgs.serviceId as string,
            date: canonicalArgs.data as string,
            slots,
            origin: typeof resultRecord.calendarStatus === 'string' ? 'google_calendar' : 'catalog',
            timezone: config.timezone ?? 'UTC',
          })
          scheduleOfferId = offer.scheduleOfferId
          if (clickableAvailability) {
            clickableAvailability = buildClickableScheduleOptions(
              result as Record<string, unknown>,
              detectedLanguage,
              0,
              scheduleOfferId,
            )
          }
        }
      }
      if (clickableAvailability) {
        generatedSchedulePresentationText =
          detectedLanguage === 'en'
            ? 'The available times for your selected professional, service and unit are shown below. Choose one of the displayed options.'
            : 'Os horários disponíveis para o profissional, serviço e unidade seleccionados estão apresentados abaixo. Escolha uma das opções.'
        yield {
          delta: '',
          done: false,
          opcoes: scheduleOfferId
            ? { ...clickableAvailability, scheduleOfferId }
            : clickableAvailability,
        }
      }

      // Regista o resultado REAL de reservar_consulta em currentBookingState (mutado por
      // referência, propagado para todas as rondas seguintes desta mesma resposta) — nunca deixa
      // o texto final em linguagem natural ser a única fonte de verdade sobre uma marcação.
      if (tc.name === RESERVAR_CONSULTA_TOOL_NAME && result && typeof result === 'object') {
        if (bookingOrchestratorEnabled(config)) {
          yield {
            delta: '',
            done: false,
            bookingCode: classifyBookingToolResult(result).code,
          }
        }
        currentBookingState.attempted = true
        const r = result as {
          sucesso?: boolean
          consultaId?: string
          propostaId?: string
          proposta?: {
            resumo?: {
              servico?: string
              profissional?: string
              data?: string
              hora?: string
              unidade?: string
              morada?: string
              especialidade?: string
            }
            expiresAt?: string
          }
          mensagem?: string
          error?: string
          detalhes?: BookingDetails
          aviso_consulta_existente?: { quantidade?: number }
          aviso_risco?: { nivel?: string }
        }
        if (
          r.sucesso === true &&
          typeof r.propostaId === 'string' &&
          r.proposta?.resumo &&
          typeof r.proposta.resumo.servico === 'string' &&
          typeof r.proposta.resumo.profissional === 'string' &&
          typeof r.proposta.resumo.data === 'string' &&
          typeof r.proposta.resumo.hora === 'string' &&
          typeof r.mensagem === 'string'
        ) {
          currentBookingState.proposalMessage = r.mensagem
          yield {
            delta: '',
            done: false,
            proposta: {
              id: r.propostaId,
              resumo: {
                servico: r.proposta.resumo.servico,
                profissional: r.proposta.resumo.profissional,
                data: r.proposta.resumo.data,
                hora: r.proposta.resumo.hora,
                ...(r.proposta.resumo.unidade ? { unidade: r.proposta.resumo.unidade } : {}),
                ...(r.proposta.resumo.morada ? { morada: r.proposta.resumo.morada } : {}),
                ...(r.proposta.resumo.especialidade
                  ? { especialidade: r.proposta.resumo.especialidade }
                  : {}),
              },
              ...(typeof r.proposta.expiresAt === 'string'
                ? { expiresAt: r.proposta.expiresAt }
                : {}),
            },
          }
        } else if (
          r.sucesso === true &&
          typeof r.consultaId === 'string' &&
          typeof r.mensagem === 'string'
        ) {
          // pending_payment: slot reserved but not confirmed — preserve LLM text (has checkoutUrl)
          if ((r as { status?: string }).status === 'pending_payment') {
            currentBookingState.paymentPending = true
          } else {
            currentBookingState.confirmed = true
            currentBookingState.message = r.mensagem
            if (r.detalhes) currentBookingState.details = r.detalhes
            currentBookingState.warnings = {
              ...(r.aviso_consulta_existente?.quantidade
                ? { existingCount: r.aviso_consulta_existente.quantidade }
                : {}),
              ...(r.aviso_risco?.nivel === 'Alto' ? { highNoShowRisk: true } : {}),
            }
          }
        } else {
          currentBookingState.lastError =
            r.mensagem ?? r.error ?? 'A marcação não pôde ser concluída.'
        }
      }

      const modelToolResult =
        clickableAvailability && result && typeof result === 'object'
          ? {
              ...(result as Record<string, unknown>),
              horarios: undefined,
              instrucao_assistente: availabilityInstruction(detectedLanguage),
            }
          : result
      toolResults.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(modelToolResult),
      })
    }

    const messagesWithResults: OpenAI.ChatCompletionMessageParam[] = [
      ...allMessages,
      assistantMsg,
      ...toolResults,
    ]

    const secondCreateStartedAt = Date.now()
    let secondStream: AsyncIterable<OpenAI.ChatCompletionChunk>
    try {
      throwIfAborted(signal)
      secondStream = await createChatCompletionWithRetry(
        {
          model: config.llm.model,
          temperature: config.llm.temperature,
          max_tokens: config.llm.maxTokens,
          messages: messagesWithResults,
          stream: true as const,
          ...(openaiTools && openaiTools.length > 0 ? { tools: openaiTools } : {}),
        },
        depth + 1,
        signal,
      )
    } catch (error) {
      logger.error(
        {
          event: 'llm.call.failed',
          stage: 'chat.create',
          depth: depth + 1,
          model: config.llm.model,
          message: error instanceof Error ? error.message : 'unknown error',
        },
        'Chamada OpenAI falhou após todas as tentativas — usando resposta de fallback',
      )
      yield { delta: FALLBACK_MESSAGE, done: false }
      yield { delta: '', done: true }
      return
    }
    logger.info(
      {
        event: 'llm.call',
        stage: 'chat.create',
        depth: depth + 1,
        model: config.llm.model,
        durationMs: Date.now() - secondCreateStartedAt,
      },
      'OpenAI stream connection established',
    )

    yield* chunkGenerator(
      secondStream,
      messagesWithResults,
      config,
      tools,
      openaiTools,
      depth + 1,
      sessionId,
      detectedLanguage,
      actorKey,
      channel,
      currentBookingState,
      signal,
      forceToolName,
      forcedToolArguments,
      clientCapabilities,
      persistedPaymentState,
      suppressScheduleNarrative || Boolean(generatedSchedulePresentationText),
      generatedSchedulePresentationText,
    )
    return
  }

  if (suppressScheduleNarrative && schedulePresentationText) {
    yield { delta: schedulePresentationText, done: false }
    yield { delta: '', done: true }
    return
  }

  if (
    hasReservationTool ||
    contentParts.length > emittedContentLength ||
    containsKnownTemplateMarker(contentParts.join(''))
  ) {
    const fullText = contentParts.join('')
    const finalText = resolveBookingAwareFinalText(fullText, currentBookingState, detectedLanguage)
    if (finalText) {
      if (hasReservationTool || containsKnownTemplateMarker(fullText)) {
        yield { delta: finalText, done: false }
      } else if (fullText.length > emittedContentLength) {
        yield { delta: fullText.slice(emittedContentLength), done: false }
      }
    }
  }

  yield { delta: '', done: true }
}
