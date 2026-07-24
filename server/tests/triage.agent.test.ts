import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockCreate = vi.hoisted(() => vi.fn())

vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: vi.fn() },
    chat: { completions: { create: mockCreate } },
  })),
}))

import { classifyIntent } from '../src/agents/triage.agent'

const BASE_CONFIG = {
  slug: 'test-tenant',
  persona: { name: 'TestBot', systemPrompt: 'You are TestBot.' },
  llm: { model: 'gpt-4o-mini', temperature: 0.5, maxTokens: 1024 },
  rag: { topK: 3, namespace: 'test' },
  ui: { logo: '', primaryColor: '#000', placeholder: '', displayName: 'Test' },
}

const MESSAGES = [{ role: 'user' as const, content: 'I want to book an appointment' }]

function mockLLMResponse(content: string) {
  mockCreate.mockResolvedValueOnce({ choices: [{ message: { content } }] })
}

beforeEach(() => {
  mockCreate.mockReset()
})

describe('classifyIntent — correct classification', () => {
  it('returns the classified intent with confidence and reasoning', async () => {
    mockLLMResponse('{"intent":"scheduling","confidence":0.9,"reasoning":"booking request"}')
    const result = await classifyIntent(MESSAGES, BASE_CONFIG)
    expect(result.intent).toBe('scheduling')
    expect(result.confidence).toBe(0.9)
    expect(result.reasoning).toBe('booking request')
  })

  it('classifies faq intent correctly', async () => {
    mockLLMResponse('{"intent":"faq","confidence":0.85,"reasoning":"informational question"}')
    const result = await classifyIntent(MESSAGES, BASE_CONFIG)
    expect(result.intent).toBe('faq')
  })

  it('classifies complaint intent correctly', async () => {
    mockLLMResponse('{"intent":"complaint","confidence":0.8,"reasoning":"dissatisfied user"}')
    const result = await classifyIntent(MESSAGES, BASE_CONFIG)
    expect(result.intent).toBe('complaint')
  })

  it('classifies escalation intent correctly', async () => {
    mockLLMResponse('{"intent":"escalation","confidence":0.95,"reasoning":"explicit human request"}')
    const result = await classifyIntent(MESSAGES, BASE_CONFIG)
    expect(result.intent).toBe('escalation')
  })
})

describe('classifyIntent — fallback behaviour', () => {
  it('falls back to faq when LLM returns invalid JSON', async () => {
    mockLLMResponse('not valid json at all')
    const result = await classifyIntent(MESSAGES, BASE_CONFIG)
    expect(result.intent).toBe('faq')
    expect(result.confidence).toBe(0.3)
  })

  it('falls back when intent is not in the valid list', async () => {
    mockLLMResponse('{"intent":"unknown_intent","confidence":0.9,"reasoning":"test"}')
    const result = await classifyIntent(MESSAGES, BASE_CONFIG)
    expect(result.intent).toBe('faq')
  })

  it('falls back when confidence field is missing', async () => {
    mockLLMResponse('{"intent":"scheduling","reasoning":"test"}')
    const result = await classifyIntent(MESSAGES, BASE_CONFIG)
    expect(result.intent).toBe('faq')
  })

  it('respects fallbackIntent from config', async () => {
    const config = { ...BASE_CONFIG, agent: { enabled: true, fallbackIntent: 'complaint' } }
    mockLLMResponse('not valid json')
    const result = await classifyIntent(MESSAGES, config)
    expect(result.intent).toBe('complaint')
  })
})

describe('classifyIntent — custom intents', () => {
  it('accepts intents defined in config.agent.intents', async () => {
    const config = {
      ...BASE_CONFIG,
      agent: {
        enabled: true,
        intents: [
          { name: 'product_inquiry', description: 'questions about products' },
          { name: 'escalation', description: 'human request' },
        ],
      },
    }
    mockLLMResponse('{"intent":"product_inquiry","confidence":0.8,"reasoning":"product question"}')
    const result = await classifyIntent(MESSAGES, config)
    expect(result.intent).toBe('product_inquiry')
  })

  it('rejects intent not in custom list and falls back', async () => {
    const config = {
      ...BASE_CONFIG,
      agent: {
        enabled: true,
        intents: [{ name: 'product_inquiry', description: 'questions about products' }],
      },
    }
    mockLLMResponse('{"intent":"scheduling","confidence":0.9,"reasoning":"test"}')
    const result = await classifyIntent(MESSAGES, config)
    expect(result.intent).toBe('faq')
  })

  it('includes custom intents in the triage prompt sent to the LLM', async () => {
    const config = {
      ...BASE_CONFIG,
      agent: {
        enabled: true,
        intents: [{ name: 'returns', description: 'product returns and refunds' }],
      },
    }
    mockLLMResponse('{"intent":"returns","confidence":0.9,"reasoning":"test"}')
    await classifyIntent(MESSAGES, config)

    const calledWith = mockCreate.mock.calls[0]?.[0] as { messages?: Array<{ role: string; content: string }> }
    const systemPrompt = calledWith?.messages?.[0]?.content ?? ''
    expect(systemPrompt).toContain('returns')
    expect(systemPrompt).toContain('product returns and refunds')
  })
})

describe('classifyIntent — triagePrompt override', () => {
  it('uses config.agent.triagePrompt when provided', async () => {
    const config = {
      ...BASE_CONFIG,
      agent: { enabled: true, triagePrompt: 'CUSTOM TRIAGE PROMPT' },
    }
    mockLLMResponse('{"intent":"faq","confidence":0.7,"reasoning":"test"}')
    await classifyIntent(MESSAGES, config)

    const calledWith = mockCreate.mock.calls[0]?.[0] as { messages?: Array<{ role: string; content: string }> }
    expect(calledWith?.messages?.[0]?.content).toBe('CUSTOM TRIAGE PROMPT')
  })
})

describe('classifyIntent — model from config', () => {
  it('uses config.llm.model for the OpenAI call', async () => {
    const config = { ...BASE_CONFIG, llm: { ...BASE_CONFIG.llm, model: 'gpt-4-turbo' } }
    mockLLMResponse('{"intent":"faq","confidence":0.8,"reasoning":"test"}')
    await classifyIntent(MESSAGES, config)

    const calledWith = mockCreate.mock.calls[0]?.[0] as { model?: string }
    expect(calledWith?.model).toBe('gpt-4-turbo')
  })
})

describe('classifyIntent — error propagation', () => {
  it('throws when the OpenAI call itself rejects', async () => {
    mockCreate.mockRejectedValueOnce(new Error('network error'))
    await expect(classifyIntent(MESSAGES, BASE_CONFIG)).rejects.toThrow('network error')
  })
})
