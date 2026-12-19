import { streamChat } from '@services/llm.service'
import type { TenantConfig, Message, ChatChunk } from '@shared/types'
import type { Result } from '@core/result'
import type { AppError } from '@core/errors'
import type { DetectedLanguage } from '@services/language.service'

const DEFAULT_OVERLAY =
  '\n\n[Mode: FAQ] You are answering an informational question. ' +
  'Answer only based on the provided context. ' +
  'If the information is not available, say so honestly and suggest contacting the team directly.'

export function handleFAQ(
  messages: Message[],
  context: string,
  config: TenantConfig,
  intent: string = 'faq',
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
