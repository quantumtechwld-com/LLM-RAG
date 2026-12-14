import twilio from 'twilio'
import { env } from '../env'
import { logger } from '../logger'
import { getTenant } from '@services/tenant.service'
import { assembleContext } from '@services/context-assembly.service'
import { evaluateOperationalResponse } from '@services/operational-catalog.service'
import { detectSessionLanguage } from '@services/language.service'
import { streamChat } from '@services/llm.service'
import { routeMessage } from '@core/agent-router'
import { getTools } from '../tools/registry'
import {
  getHistory,
  appendMessage,
  findOrCreateWhatsAppSession,
} from '@repositories/session.repository'
import { toE164 } from '@services/otp.service'
import { transcribeWhatsAppAudio } from '@services/whatsapp-audio.service'
import type { WhatsAppInboundMedia } from '@services/whatsapp-audio.service'
import {
  combineWhatsAppTextAndTranscript,
  isSupportedWhatsAppAudioContentType,
} from './whatsapp-audio.utils'
import type { Message, ChatChunk } from '@shared/types'
import type { Result } from '@core/result'
import type { AppError } from '@core/errors'

const MAX_WHATSAPP_LENGTH = 1600
const AUDIO_FALLBACK =
  'Não consegui processar o áudio. Por favor, envie a mensagem por texto ou um áudio curto.'
async function collectResponse(gen: AsyncGenerator<ChatChunk>): Promise<string> {
  let result = ''
  for await (const chunk of gen) {
    if (!chunk.done && chunk.delta) result += chunk.delta
  }
  return result.trim()
}

// Splits text at word boundaries to stay within WhatsApp's message size limit
function splitMessage(text: string): string[] {
  if (text.length <= MAX_WHATSAPP_LENGTH) return [text]
  const parts: string[] = []
  let remaining = text
  while (remaining.length > MAX_WHATSAPP_LENGTH) {
    const boundary = remaining.lastIndexOf(' ', MAX_WHATSAPP_LENGTH)
    const cutAt = boundary > MAX_WHATSAPP_LENGTH / 2 ? boundary : MAX_WHATSAPP_LENGTH
    parts.push(remaining.slice(0, cutAt).trim())
    remaining = remaining.slice(cutAt).trim()
  }
  if (remaining) parts.push(remaining)
  return parts
}

async function sendWhatsAppReply(to: string, body: string): Promise<void> {
  const client = twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN)
  const parts = splitMessage(body)
  for (const part of parts) {
    await client.messages.create({
      from: `whatsapp:${env.TWILIO_WHATSAPP_FROM}`,
      to,
      body: part,
    })
  }
}

export async function processWhatsAppMessage(
  tenantSlug: string,
  from: string,
  body: string,
  messageSid: string,
  media?: WhatsAppInboundMedia,
): Promise<void> {
  const logCtx = { event: 'whatsapp.process', tenantSlug, messageSid }

  try {
    const tenantResult = await getTenant(tenantSlug)
    if (!tenantResult.ok) {
      logger.warn({ ...logCtx, err: tenantResult.error }, 'Tenant not found for WhatsApp webhook')
      return
    }
    const config = tenantResult.value

    let userContent = body
    if (media && media.numMedia > 0) {
      if (
        media.numMedia !== 1 ||
        media.items.length !== 1 ||
        !isSupportedWhatsAppAudioContentType(media.items[0]?.contentType ?? '')
      ) {
        await sendWhatsAppReply(from, AUDIO_FALLBACK)
        return
      }

      const attachment = media.items[0]
      if (!attachment) {
        await sendWhatsAppReply(from, AUDIO_FALLBACK)
        return
      }

      let transcript: string
      try {
        transcript = await transcribeWhatsAppAudio(attachment.url, attachment.contentType)
      } catch (error) {
        logger.warn(
          { ...logCtx, errorName: error instanceof Error ? error.name : 'UnknownError' },
          'WhatsApp audio could not be transcribed',
        )
        await sendWhatsAppReply(from, AUDIO_FALLBACK)
        return
      }

      if (transcript.trim().length === 0) {
        await sendWhatsAppReply(from, AUDIO_FALLBACK)
        return
      }
      userContent = combineWhatsAppTextAndTranscript(body, transcript)
    }

    const normalizedPhone = toE164(from.replace(/^whatsapp:/i, ''))
    const { sessionId, actorKey } = await findOrCreateWhatsAppSession(tenantSlug, normalizedPhone)

    const history = await getHistory(sessionId, tenantSlug)

    // Passos 1–7: assemblar contexto RAG com paridade total face ao Web Chat
    const assembly = await assembleContext(userContent, tenantSlug, config)
    if (assembly.injectionDetected) {
      logger.warn({ ...logCtx }, 'Prompt injection detectado — mensagem WhatsApp rejeitada')
      await sendWhatsAppReply(from, 'Não foi possível processar a sua mensagem.')
      return
    }

    // Guardrail do catálogo operacional (canal-específico: fallback enviado via Twilio)
    const lastUserMessage: Message = { role: 'user', content: userContent }
    const allMessages: Message[] = [...history, lastUserMessage]
    const hasAgendaTool = config.tools?.includes('agenda') ?? false
    const operationalGuardrail = await evaluateOperationalResponse(tenantSlug, userContent, {
      allowAvailabilityToolDeferral: hasAgendaTool,
    })
    if (operationalGuardrail.kind === 'fallback') {
      await appendMessage(sessionId, tenantSlug, actorKey, lastUserMessage)
      await appendMessage(sessionId, tenantSlug, actorKey, {
        role: 'assistant',
        content: operationalGuardrail.message,
      })
      await sendWhatsAppReply(from, operationalGuardrail.message)
      logger.info({ ...logCtx, sessionId }, 'Operational fallback sent via WhatsApp')
      return
    }

    const guardrailContext =
      operationalGuardrail.kind === 'confirmed' || operationalGuardrail.kind === 'deferred-to-tool'
        ? operationalGuardrail.context
        : undefined
    const finalContext = [guardrailContext, assembly.context].filter(Boolean).join('\n\n')

    const tools = getTools(config.tools ?? [])
    const detectedLang = detectSessionLanguage(allMessages)

    let generatorResult: Result<AsyncGenerator<ChatChunk>, AppError>
    if (config.agent?.enabled) {
      generatorResult = await routeMessage(allMessages, finalContext, config, tools, sessionId, detectedLang)
    } else {
      generatorResult = await streamChat(allMessages, finalContext, config, tools, sessionId, detectedLang)
    }

    if (!generatorResult.ok) {
      logger.error({ ...logCtx, err: generatorResult.error }, 'Agent pipeline error')
      await sendWhatsAppReply(from, 'Ocorreu um erro. Por favor tente novamente.')
      return
    }

    const response = await collectResponse(generatorResult.value)
    if (!response) {
      logger.warn({ ...logCtx, sessionId }, 'Empty LLM response — not replying')
      return
    }

    await appendMessage(sessionId, tenantSlug, actorKey, lastUserMessage)
    await appendMessage(sessionId, tenantSlug, actorKey, { role: 'assistant', content: response })

    await sendWhatsAppReply(from, response)
    logger.info({ ...logCtx, sessionId, responseLength: response.length }, 'WhatsApp reply sent')
  } catch (err) {
    logger.error(
      { ...logCtx, errorName: err instanceof Error ? err.name : 'UnknownError' },
      'Unhandled error processing WhatsApp message',
    )
    try {
      await sendWhatsAppReply(from, 'Ocorreu um erro inesperado. Por favor tente mais tarde.')
    } catch (replyError) {
      logger.warn(
        {
          ...logCtx,
          event: 'whatsapp.reply.failed',
          errorName: replyError instanceof Error ? replyError.name : 'UnknownError',
        },
        'Unable to send WhatsApp fallback reply',
      )
    }
  }
}
