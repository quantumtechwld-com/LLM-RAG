import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockCreate = vi.hoisted(() => vi.fn())

vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: vi.fn() },
    chat: { completions: { create: mockCreate } },
  })),
}))

import { compressHistory } from '../src/services/memory.service'
import type { Message } from '../src/../../shared/types'

const CONFIG = {
  slug: 'test-tenant',
  persona: { name: 'TestBot', systemPrompt: 'You are TestBot.' },
  llm: { model: 'gpt-4o-mini', temperature: 0.5, maxTokens: 1024 },
  rag: { topK: 3, namespace: 'test' },
  ui: { logo: '', primaryColor: '#000', placeholder: '', displayName: 'Test' },
}

// Each message is ~80 chars = 20 tokens. 8 messages = 160 tokens.
function makeMessages(count: number): Message[] {
  return Array.from({ length: count }, (_, i) => ({
    role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
    content: `Message number ${i + 1} with some padding to reach eighty chars ok!`,
  }))
}

beforeEach(() => {
  mockCreate.mockReset()
})

describe('compressHistory — no compression needed', () => {
  it('returns messages unchanged when total tokens are within budget', async () => {
    const messages = makeMessages(2) // ~40 tokens — well under 3000 default
    const result = await compressHistory(messages, CONFIG)
    expect(result).toBe(messages) // same reference
  })

  it('does not call the LLM when not compressing', async () => {
    await compressHistory(makeMessages(2), CONFIG)
    expect(mockCreate).not.toHaveBeenCalled()
  })
})

describe('compressHistory — compression triggered', () => {
  it('calls the LLM and prepends a summary message when over budget', async () => {
    mockCreate.mockResolvedValueOnce({ choices: [{ message: { content: 'Summary of prior conversation.' } }] })
    const messages = makeMessages(8) // ~160 tokens > maxTokens=50
    const result = await compressHistory(messages, CONFIG, 50)

    expect(mockCreate).toHaveBeenCalledOnce()
    expect(result[0]?.role).toBe('system')
    expect(result[0]?.content).toContain('Summary of prior conversation.')
  })

  it('preserves the last 6 messages verbatim after the summary', async () => {
    mockCreate.mockResolvedValueOnce({ choices: [{ message: { content: 'Summary.' } }] })
    const messages = makeMessages(8)
    const result = await compressHistory(messages, CONFIG, 50)

    // result = [summary, ...last 6]
    expect(result).toHaveLength(7)
    const kept = result.slice(1)
    expect(kept).toEqual(messages.slice(2)) // messages[2..7] are the last 6
  })

  it('uses config.llm.model for the summarisation call', async () => {
    const customConfig = { ...CONFIG, llm: { ...CONFIG.llm, model: 'gpt-4-turbo' } }
    mockCreate.mockResolvedValueOnce({ choices: [{ message: { content: 'Summary.' } }] })
    await compressHistory(makeMessages(8), customConfig, 50)

    const calledWith = mockCreate.mock.calls[0]?.[0] as { model?: string }
    expect(calledWith?.model).toBe('gpt-4-turbo')
  })
})

describe('compressHistory — edge cases', () => {
  it('returns messages unchanged when all fit in the "last 6 keep" window', async () => {
    // 5 messages over budget but toSummarise would be empty (keepCount = min(6, 5) = 5, messages.length=5)
    const messages = makeMessages(5)
    const result = await compressHistory(messages, CONFIG, 10) // small budget to trigger check
    // toSummarise = messages.slice(0, 5-5) = [] → returns unchanged
    expect(result).toBe(messages)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('falls back to full history when the LLM call throws', async () => {
    mockCreate.mockRejectedValueOnce(new Error('LLM unavailable'))
    const messages = makeMessages(8)
    const result = await compressHistory(messages, CONFIG, 50)
    expect(result).toBe(messages)
  })

  it('falls back when LLM returns no content', async () => {
    mockCreate.mockResolvedValueOnce({ choices: [{ message: { content: null } }] })
    const messages = makeMessages(8)
    const result = await compressHistory(messages, CONFIG, 50)

    // Uses 'Summary unavailable.' fallback from code
    expect(result[0]?.role).toBe('system')
    expect(result[0]?.content).toContain('Summary unavailable')
  })
})
