import type { Message, ChatChunk } from '@shared/types'
import { apiFetch } from './http'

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
  stream: AsyncGenerator<ChatChunk>
}

export async function streamMessage(
  tenant: string,
  message: Message,
  sessionId?: string,
): Promise<StreamResult> {
  const body: Record<string, unknown> = { messages: [message] }
  if (sessionId !== undefined) body['sessionId'] = sessionId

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

  async function* gen(): AsyncGenerator<ChatChunk> {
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
          const chunk = JSON.parse(line) as ChatChunk
          yield chunk
        }
      }
    } finally {
      reader.releaseLock()
    }
  }

  return { sessionId: responseSessionId, ragSources, stream: gen() }
}
