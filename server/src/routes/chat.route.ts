import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { v4 as uuidv4 } from 'uuid'
import { getTenant } from '@services/tenant.service'
import { evaluateOperationalResponse } from '@services/operational-catalog.service'
import { streamChat } from '@services/llm.service'
import { detectSessionLanguage } from '@services/language.service'
import { assembleContext } from '@services/context-assembly.service'
import { getSessionActorBinding, getHistory, appendMessage } from '@repositories/session.repository'
import { getTools } from '../tools/registry'
import { routeMessage } from '@core/agent-router'
import { logger } from '../logger'
import { asyncRoute } from '@core/async-route'
import type { Message, TenantConfig } from '@shared/types'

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

function resolveActorKey(_req: Request, res: Response, tenantSlug: string, sessionId: string): string {
  const actorKey = resLocalsActorKey(res.locals)
  if (actorKey) return actorKey
  return `public-legacy:${tenantSlug}:${sessionId}`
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
      history, turnMessages, allMessages: [...history, ...turnMessages],
      context: '', ragSources: [], injectionDetected: false,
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
      res.status(422).json({ error: { code: 'CONTENT_REJECTED', message: 'Mensagem contém conteúdo não permitido' } })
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
    let clientClosed = false
    req.on('close', () => { clientClosed = true })

    try {
      for await (const chunk of streamResult.value) {
        if (clientClosed) break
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