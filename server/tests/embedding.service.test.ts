import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ErrorCode } from '../src/core/errors'

// vi.hoisted ensures mockCreate is available inside vi.mock factory (which is hoisted before imports)
const mockCreate = vi.hoisted(() => vi.fn())

vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: mockCreate },
  })),
}))

// Import AFTER vi.mock so the service receives the mocked OpenAI constructor
import { createEmbedding } from '../src/services/embedding.service'

const FAKE_EMBEDDING = Array.from({ length: 1536 }, (_, i) => i * 0.001)

describe('createEmbedding', () => {
  beforeEach(() => {
    mockCreate.mockReset()
  })

  it('returns Ok with 1536-dimensional vector on success', async () => {
    mockCreate.mockResolvedValueOnce({ data: [{ embedding: FAKE_EMBEDDING }] })

    const result = await createEmbedding('hello world')

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.value).toHaveLength(1536)
    expect(result.value[0]).toBeCloseTo(0)
    expect(result.value[1535]).toBeCloseTo(1.535)
  })

  it('returns Err RAG_FAILED when OpenAI throws', async () => {
    mockCreate.mockRejectedValueOnce(new Error('rate limit exceeded'))

    const result = await createEmbedding('hello')

    expect(result.ok).toBe(false)
    if (result.ok) return

    expect(result.error.code).toBe(ErrorCode.RAG_FAILED)
    expect(result.error.statusHttp).toBe(500)
    expect(result.error.message).toContain('rate limit exceeded')
  })

  it('returns Err RAG_FAILED when response has empty data array', async () => {
    mockCreate.mockResolvedValueOnce({ data: [] })

    const result = await createEmbedding('hello')

    expect(result.ok).toBe(false)
    if (result.ok) return

    expect(result.error.code).toBe(ErrorCode.RAG_FAILED)
    expect(result.error.message).toContain('No embedding returned')
  })

  it('calls OpenAI with the configured embedding model', async () => {
    mockCreate.mockResolvedValueOnce({ data: [{ embedding: FAKE_EMBEDDING }] })

    await createEmbedding('test input')

    expect(mockCreate).toHaveBeenCalledWith({
      model: 'text-embedding-3-small',
      input: 'test input',
    })
  })
})
