import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { v4 as uuidv4 } from 'uuid'
import { getTenant } from '@services/tenant.service'
import { query as ragQuery, type RagContext } from '@services/rag.service'
import { evaluateOperationalResponse } from '@services/operational-catalog.service'
import { streamChat } from '@services/llm.service'
import { detectSessionLanguage } from '@services/language.service'
import { getSessionActorBinding, getHistory, appendMessage } from '@repositories/session.repository'
import {
  findPublishedChunksBySource,
  CATALOG_SPECIALTIES_SOURCE,
} from '@repositories/chunk.repository'
import { getTools } from '../tools/registry'
import { routeMessage } from '@core/agent-router'
import { scanContent } from '@core/content-scanner'
import { getInactiveCatalogEntityNames, redactInactiveSpecialtyChunks } from '@core/catalog-guard'
import { logger } from '../logger'
import { asyncRoute } from '@core/async-route'
import type { Message, TenantConfig } from '@shared/types'

// SEC-016: mergeParams exposes req.params['tenant'] set by app.use('/chat/:tenant', ...)
const router = Router({ mergeParams: true })

const ChatBodySchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().min(1).max(4000),
      }),
    )
    .min(1)
    .max(50),
  sessionId: z.string().optional(),
})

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
}

interface StreamSuccessContext {
  config: TenantConfig
  sessionId: string
  turnMessages: Message[]
  context: string
  ragSources: string[]
  allMessages: Message[]
}

function resolveActorKey(req: Request, tenantSlug: string, sessionId: string): string {
  const actorKey = resLocalsActorKey(req)
  if (actorKey) return actorKey
  return `public-legacy:${tenantSlug}:${sessionId}`
}

function resLocalsActorKey(req: Request): string | undefined {
  return req.res?.locals['actorKey'] as string | undefined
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

function respondBadRequest(res: Response, message: string): void {
  res.status(400).json({ error: { code: 'BAD_REQUEST', message } })
}

function respondSessionForbidden(res: Response): void {
  res
    .status(403)
    .json({ error: { code: 'FORBIDDEN', message: 'sessionId não pertence ao actor autenticado' } })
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
  const actorKey = resolveActorKey(req, tenantSlug, sessionId)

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

function validateLastUserMessage(res: Response, messages: Message[]): boolean {
  const lastUserMessage = getLastUserMessage(messages)
  if (!lastUserMessage) return true

  const scan = scanContent(lastUserMessage.content)
  if (scan.safe) return true

  logger.warn(
    {
      event: 'chat.injection_attempt',
      tenantSlug: res.req?.params['tenant'],
      matches: scan.matches,
    },
    'Prompt injection detectado no chat',
  )
  res.status(422).json({
    error: { code: 'CONTENT_REJECTED', message: 'Mensagem contém conteúdo não permitido' },
  })
  return false
}

interface RagAssembly {
  context: string
  ragSources: string[]
}

// BUG price-context-conflation (2026-07-21): um LLM pequeno/barato pode confundir o
// preço de uma CONSULTA com o preço de um exame/serviço não relacionado apenas por
// ambos aparecerem no mesmo contexto com valores em euros parecidos — mesmo quando o
// prompt instrui explicitamente a distinguir as fontes. Etiquetar as fontes (ver
// "(Fonte: ...)" abaixo) reduz mas não elimina o risco, por isso esta camada
// determinística remove estruturalmente a ambiguidade: quando a pergunta é sobre o
// preço de uma consulta e a fonte oficial de preços (`config.rag.priceSource`) foi
// recuperada, quaisquer outros chunks que também mencionem valores em euros são
// descartados do contexto dessa interação.
//
// FIX-2026-07-25-B: `CONSULTATION_WORD_REGEX` alargado para cobrir sinónimos reais de
// "consulta" usados por especialidades específicas (ex.: Psicologia chama-lhe sempre
// "sessão", nunca "consulta", no próprio `especialidades-servicos.md`). Sem isto, uma
// pergunta de preço formulada com esse vocabulário nunca disparava a resolução de
// conflito de preços. Deliberadamente NÃO inclui "exame" — exames têm preços numa fonte
// diferente (`exames-diagnostico.md`), não em `tabela-precos`; incluir esse termo aqui
// apagaria incorrectamente o preço legítimo de um exame do contexto.
const PRICE_INTENT_REGEX = /pre[çc]o|valor|quanto custa/i
const CONSULTATION_WORD_REGEX = /consulta|sess[aã]o|avalia[cç][aã]o/i
const EURO_VALUE_REGEX = /€/

function isConsultationPriceQuery(userMessage: string): boolean {
  return PRICE_INTENT_REGEX.test(userMessage) && CONSULTATION_WORD_REGEX.test(userMessage)
}

// FIX-2026-07-25-B: deixou de exigir que o chunk de preços já estivesse entre os
// recuperados por similaridade para disparar a remoção de chunks conflituantes — com o
// `topK` apertado (ADR-004), o chunk de preços pode não vir da busca vectorial mas ainda
// assim ser injectado deterministicamente a seguir (`withPriceContext`). Sem esta
// mudança, um chunk de outra fonte com "€" (ex.: exames) podia permanecer no contexto
// lado a lado com o preço forçado, reproduzindo o bug price-context-conflation.
function dropConflictingPriceChunks(
  chunks: RagContext['chunks'],
  priceSource: string | undefined,
  userMessage: string,
): RagContext['chunks'] {
  if (!priceSource || !isConsultationPriceQuery(userMessage)) {
    return chunks
  }

  return chunks.filter(
    (chunk) => chunk.source === priceSource || !EURO_VALUE_REGEX.test(chunk.text),
  )
}

/**
 * Consulta o RAG por similaridade e devolve o contexto + fontes citadas,
 * rejeitando conteúdo que falhe o content-scanner (SEC-018).
 *
 * BUG-T1-02-RAG-STARVATION (camada determinística, 2026-07-20): antes de
 * montar o contexto final, remove qualquer chunk narrativo que mencione pelo
 * nome uma entidade (unidade, especialidade ou serviço) já desactivada no
 * catálogo operacional — nunca confiar apenas em o LLM dar prioridade a uma
 * negação sobre uma afirmação detalhada presente no mesmo contexto (ver
 * `@core/catalog-guard`). Engine-genérico: não assume que só especialidades
 * possam ser desactivadas — cobre qualquer entidade do catálogo, para
 * qualquer tenant/negócio.
 */
async function resolveRagContext(
  userMessage: string,
  tenantSlug: string,
  config: StreamSuccessContext['config'],
): Promise<RagAssembly> {
  const ragResult = await ragQuery(
    userMessage,
    config.rag.namespace,
    config.rag.topK,
    config.rag.minScore,
  )
  if (!ragResult.ok) {
    return { context: '', ragSources: [] }
  }

  const inactiveEntityNames = await getInactiveCatalogEntityNames(tenantSlug)
  const redactedChunks = redactInactiveSpecialtyChunks(ragResult.value.chunks, inactiveEntityNames)
  const filteredChunks = dropConflictingPriceChunks(
    redactedChunks,
    config.rag.priceSource,
    userMessage,
  )
  if (filteredChunks.length === 0) {
    return { context: '', ragSources: [] }
  }

  const context = filteredChunks
    .map((chunk, i) => `[${i + 1}] (Fonte: ${chunk.source ?? 'desconhecida'})\n${chunk.text}`)
    .join('\n\n')

  // SEC-018: contexto RAG é conteúdo de terceiros (documentos aprovados,
  // gap-feedback) — nunca deve chegar ao prompt do LLM sem passar pelo
  // mesmo scanner aplicado a mensagens de utilizador. Protege contra um
  // chunk comprometido que tenha escapado ao scan feito na ingestão/aprovação.
  const contextScan = scanContent(context)
  if (!contextScan.safe) {
    logger.error(
      { event: 'rag.context.injection_detected', tenantSlug, matches: contextScan.matches },
      'Contexto RAG rejeitado por content-scanner — não foi passado ao LLM',
    )
    return { context: '', ragSources: [] }
  }

  const ragSources = [
    ...new Set(
      filteredChunks
        .map((chunk) => chunk.source)
        .filter((source): source is string => typeof source === 'string'),
    ),
  ]
  return { context, ragSources }
}

/**
 * T1-02 fix: a lista oficial de especialidades activas é injectada SEMPRE,
 * em vez de depender de vencer a pesquisa por similaridade — um documento
 * curto (lista de nomes) tende a perder para um documento narrativo mais
 * rico em texto que descreve a mesma especialidade, mesmo já desactivada.
 * Sem isto, desactivar uma especialidade no Catálogo não impedia o chat de
 * continuar a confirmar a sua disponibilidade a partir dos docs narrativos.
 */
async function withCatalogContext(
  base: RagAssembly,
  tenantSlug: string,
  namespace: string,
): Promise<RagAssembly> {
  if (base.ragSources.includes(CATALOG_SPECIALTIES_SOURCE)) {
    return base
  }

  const catalogChunks = await findPublishedChunksBySource(namespace, CATALOG_SPECIALTIES_SOURCE)
  if (catalogChunks.length === 0) {
    return base
  }

  const catalogScan = scanContent(catalogChunks.join('\n\n'))
  if (!catalogScan.safe) {
    logger.error(
      { event: 'rag.catalog_context.injection_detected', tenantSlug, matches: catalogScan.matches },
      'Contexto do catálogo rejeitado por content-scanner — não foi passado ao LLM',
    )
    return base
  }

  const offset = base.context ? base.context.split('\n\n').length : 0
  const numbered = catalogChunks
    .map((text, i) => `[${offset + i + 1}] (Fonte: ${CATALOG_SPECIALTIES_SOURCE})\n${text}`)
    .join('\n\n')
  return {
    context: base.context ? `${numbered}\n\n${base.context}` : numbered,
    ragSources: [...base.ragSources, CATALOG_SPECIALTIES_SOURCE],
  }
}

/**
 * FIX-2026-07-25-A: o chunk oficial de preços (`config.rag.priceSource`, ex.:
 * "tabela-precos") deixa de depender só de vencer o ranking de similaridade vectorial —
 * mesmo padrão já usado para `catalogo-especialidades` (`withCatalogContext`). Sem isto,
 * um `topK` apertado (`ADR-004`, 5 chunks) combinado com uma query de busca que usa só a
 * última mensagem (sem reformulação de histórico) podia deixar o preço fora do contexto
 * mesmo quando a pergunta era claramente sobre preço (ex.: "qual o valor e como funciona
 * a sessão", seguimento sem repetir o nome da especialidade) — o LLM sabia do que se
 * falava (histórico completo sempre presente), mas nunca recebia o dado.
 */
async function withPriceContext(
  base: RagAssembly,
  tenantSlug: string,
  namespace: string,
  priceSource: string | undefined,
  userMessage: string,
): Promise<RagAssembly> {
  if (!priceSource || !PRICE_INTENT_REGEX.test(userMessage)) {
    return base
  }
  if (base.ragSources.includes(priceSource)) {
    return base
  }

  const priceChunks = await findPublishedChunksBySource(namespace, priceSource)
  if (priceChunks.length === 0) {
    return base
  }

  const priceScan = scanContent(priceChunks.join('\n\n'))
  if (!priceScan.safe) {
    logger.error(
      { event: 'rag.price_context.injection_detected', tenantSlug, matches: priceScan.matches },
      'Contexto de preços rejeitado por content-scanner — não foi passado ao LLM',
    )
    return base
  }

  const offset = base.context ? base.context.split('\n\n').length : 0
  const numbered = priceChunks
    .map((text, i) => `[${offset + i + 1}] (Fonte: ${priceSource})\n${text}`)
    .join('\n\n')
  return {
    context: base.context ? `${numbered}\n\n${base.context}` : numbered,
    ragSources: [...base.ragSources, priceSource],
  }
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
  if (turnMessages.length === 0) {
    return null
  }

  const lastUserMessage = getLastUserMessage(turnMessages)
  let assembly: RagAssembly = { context: '', ragSources: [] }

  if (lastUserMessage) {
    assembly = await resolveRagContext(lastUserMessage.content, tenantSlug, config)
    assembly = await withCatalogContext(assembly, tenantSlug, config.rag.namespace)
    assembly = await withPriceContext(
      assembly,
      tenantSlug,
      config.rag.namespace,
      config.rag.priceSource,
      lastUserMessage.content,
    )
  }

  return {
    history,
    turnMessages,
    allMessages: [...history, ...turnMessages],
    context: assembly.context,
    ragSources: assembly.ragSources,
  }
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
  for (const message of turnMessages) {
    const result = await appendMessage(sessionId, tenantSlug, actorKey, message)
    if (result === 'conflict') {
      return true
    }
  }

  if (!assistantContent) {
    return false
  }

  const result = await appendMessage(sessionId, tenantSlug, actorKey, {
    role: 'assistant',
    content: assistantContent,
  })

  return result === 'conflict'
}

function writeSessionConflictEvent(res: Response): void {
  res.write(`data: ${JSON.stringify({ done: true, error: 'SESSION_CONFLICT' })}\n\n`)
}

async function writeOperationalFallback(
  res: Response,
  sessionId: string,
  tenantSlug: string,
  actorKey: string,
  turnMessages: Message[],
  ragSources: string[],
  message: string,
): Promise<void> {
  setSseHeaders(res, sessionId, ragSources)
  res.write(`data: ${JSON.stringify({ delta: message, done: false })}\n\n`)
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
    operationalGuardrail.kind === 'confirmed' || operationalGuardrail.kind === 'deferred-to-tool'
      ? operationalGuardrail.context
      : undefined

  return {
    handled: false,
    context: [guardrailContext, chatContext.context].filter(Boolean).join('\n\n'),
  }
}

router.post(
  '/',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const prepared = prepareChatRequest(req, res)
    if (!prepared) {
      return
    }

    const { tenantSlug, requestData, sessionId, actorKey } = prepared
    if (!(await validateSessionBinding(res, sessionId, tenantSlug, actorKey))) {
      return
    }

    if (!validateLastUserMessage(res, requestData.messages)) {
      return
    }

    const tenantResult = await getTenant(tenantSlug)
    if (!tenantResult.ok) {
      res.status(tenantResult.error.statusHttp).json({
        error: { code: tenantResult.error.code, message: tenantResult.error.message },
      })
      return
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

    const tools = tenantResult.value.tools ? getTools(tenantResult.value.tools) : undefined
    const detectedLang = detectSessionLanguage(chatContext.allMessages)
    const streamResult = tenantResult.value.agent?.enabled
      ? await routeMessage(
          chatContext.allMessages,
          operationalContext.context,
          tenantResult.value,
          tools,
          sessionId,
          detectedLang,
        )
      : await streamChat(
          chatContext.allMessages,
          operationalContext.context,
          tenantResult.value,
          tools,
          sessionId,
          detectedLang,
        )
    if (!streamResult.ok) {
      res.status(streamResult.error.statusHttp).json({
        error: { code: streamResult.error.code, message: streamResult.error.message },
      })
      return
    }

    setSseHeaders(res, sessionId, chatContext.ragSources)

    let assistantContent = ''

    try {
      for await (const chunk of streamResult.value) {
        if (!chunk.done) {
          assistantContent += chunk.delta
        }
        res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      }
    } finally {
      try {
        const hasSessionConflict = await persistConversation(
          sessionId,
          tenantSlug,
          actorKey,
          chatContext.turnMessages,
          assistantContent,
        )
        if (hasSessionConflict) {
          writeSessionConflictEvent(res)
        }
      } catch (saveErr) {
        logger.error({ saveErr, sessionId, tenantSlug }, 'Failed to save session messages')
      }
      res.end()
    }
  }),
)

export { router as chatRouter }
