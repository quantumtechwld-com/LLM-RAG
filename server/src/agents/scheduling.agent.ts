import { streamChat } from '@services/llm.service'
import type { TenantConfig, Message, ChatChunk, ToolContract } from '@shared/types'
import type { Result } from '@core/result'
import type { AppError } from '@core/errors'
import type { DetectedLanguage } from '@services/language.service'

const DEFAULT_OVERLAY =
  '\n\n[Mode: Scheduling] You are handling a scheduling request. ' +
  'Use the available tools to check availability, book, and cancel appointments. ' +
  'Always confirm details before booking and provide the appointment ID after booking. ' +
  'CRITICAL: only tell the user an appointment is confirmed if the booking tool result actually ' +
  'contains sucesso:true and a real consultaId. If the tool returns an error (e.g. slot conflict, ' +
  'eligibility required, missing parameters), tell the user exactly what went wrong — never invent ' +
  'or assume a confirmation, and never fabricate a consultaId.'

export function handleScheduling(
  messages: Message[],
  context: string,
  config: TenantConfig,
  tools: ToolContract[] | undefined,
  intent: string = 'scheduling',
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
  const overlay = config.agent?.specialistOverlays?.[intent] ?? DEFAULT_OVERLAY
  const agentConfig: TenantConfig = {
    ...config,
    persona: { ...config.persona, systemPrompt: config.persona.systemPrompt + overlay },
  }
  return streamChat(
    messages,
    context,
    agentConfig,
    tools,
    sessionId,
    detectedLanguage,
    actorKey,
    channel,
    signal,
    forceToolName,
    forcedToolArguments,
    clientCapabilities,
    persistedPaymentState,
  )
}
