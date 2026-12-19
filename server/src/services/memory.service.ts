import OpenAI from 'openai'
import { env } from '../env'
import { logger } from '../logger'
import type { Message, TenantConfig } from '@shared/types'
import { isAbortError } from '@core/abort'

const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY })

// Rough token estimate: 4 chars ≈ 1 token (good enough for trimming decisions)
function estimateTokens(messages: Message[]): number {
  return messages.reduce((sum, m) => sum + Math.ceil(m.content.length / 4), 0)
}

export async function compressHistory(
  messages: Message[],
  config: TenantConfig,
  maxTokens: number = 3000,
  signal?: AbortSignal,
): Promise<Message[]> {
  if (estimateTokens(messages) <= maxTokens) return messages

  // Always keep the last 3 exchanges (6 messages) verbatim
  const keepCount = Math.min(6, messages.length)
  const toSummarise = messages.slice(0, messages.length - keepCount)
  const toKeep = messages.slice(messages.length - keepCount)

  if (toSummarise.length === 0) return messages

  const conversationText = toSummarise
    .filter((m) => m.role !== 'system')
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
    .join('\n')

  try {
    const response = await openai.chat.completions.create(
      {
        model: config.llm.model,
        temperature: 0,
        max_tokens: 400,
        messages: [
          {
            role: 'system',
            content:
              'Summarise this conversation concisely, preserving key facts: names, dates, IDs, scheduled times, and decisions made. Maximum 150 words.',
          },
          { role: 'user', content: conversationText },
        ],
      },
      { signal },
    )

    const summary = response.choices[0]?.message.content ?? 'Summary unavailable.'

    logger.debug(
      { event: 'memory.compressed', originalCount: messages.length, keptCount: toKeep.length },
      'Conversation history compressed',
    )

    return [{ role: 'system', content: `[Previous conversation summary]\n${summary}` }, ...toKeep]
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) throw err
    logger.warn(
      { event: 'memory.compression.failed', err },
      'History compression failed — using full history',
    )
    return messages
  }
}
