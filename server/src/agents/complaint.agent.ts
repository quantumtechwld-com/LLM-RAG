import { streamChat } from '@services/llm.service'
import type { TenantConfig, Message, ChatChunk } from '@shared/types'
import type { Result } from '@core/result'
import type { AppError } from '@core/errors'
import type { DetectedLanguage } from '@services/language.service'

const DEFAULT_OVERLAY =
  '\n\n[Mode: Complaint] The user is dissatisfied or reporting a problem. ' +
  'Be empathetic and understanding. Acknowledge the issue and apologise where appropriate. ' +
  'Try to resolve it or offer escalation to a human agent. ' +
  "Never minimise the user's concern."

export function handleComplaint(
  messages: Message[],
  context: string,
  config: TenantConfig,
  intent: string = 'complaint',
  sessionId?: string,
  detectedLanguage?: DetectedLanguage,
  signal?: AbortSignal,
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
    undefined,
    sessionId,
    detectedLanguage,
    undefined,
    undefined,
    signal,
  )
}
