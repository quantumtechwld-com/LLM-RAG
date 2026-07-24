import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ok, err } from '../src/core/result'
import { AppError, ErrorCode } from '../src/core/errors'

const mockCreateEmbedding = vi.hoisted(() => vi.fn())
const mockSaveChunk = vi.hoisted(() => vi.fn())
const mockFindSimilarChunks = vi.hoisted(() => vi.fn())

vi.mock('../src/services/embedding.service', () => ({
  createEmbedding: mockCreateEmbedding,
}))

vi.mock('@repositories/chunk.repository', () => ({
  saveChunk: mockSaveChunk,
  findSimilarChunks: mockFindSimilarChunks,
}))

import { ingest, query } from '../src/services/rag.service'

const FAKE_EMBEDDING = Array.from({ length: 1536 }, (_, i) => i * 0.001)

beforeEach(() => {
  mockCreateEmbedding.mockReset()
  mockSaveChunk.mockReset()
  mockFindSimilarChunks.mockReset()
})

describe('ingest', () => {
  it('embeds text and saves chunk on success', async () => {
    mockCreateEmbedding.mockResolvedValueOnce(ok(FAKE_EMBEDDING))
    mockSaveChunk.mockResolvedValueOnce(undefined)

    const result = await ingest('Texto de teste.', 'demo', { source: 'manual' })

    expect(result.ok).toBe(true)
    expect(mockCreateEmbedding).toHaveBeenCalledWith('Texto de teste.')
    expect(mockSaveChunk).toHaveBeenCalledWith({
      text: 'Texto de teste.',
      embedding: FAKE_EMBEDDING,
      namespace: 'demo',
      metadata: { source: 'manual' },
    })
  })

  it('works without optional metadata', async () => {
    mockCreateEmbedding.mockResolvedValueOnce(ok(FAKE_EMBEDDING))
    mockSaveChunk.mockResolvedValueOnce(undefined)

    const result = await ingest('Texto sem metadata.', 'demo')

    expect(result.ok).toBe(true)
    expect(mockSaveChunk).toHaveBeenCalledWith({
      text: 'Texto sem metadata.',
      embedding: FAKE_EMBEDDING,
      namespace: 'demo',
      metadata: undefined,
    })
  })

  it('returns Err and skips saveChunk when embedding fails', async () => {
    mockCreateEmbedding.mockResolvedValueOnce(
      err(new AppError(ErrorCode.RAG_FAILED, 'API unreachable', 500)),
    )

    const result = await ingest('Texto.', 'demo')

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe(ErrorCode.RAG_FAILED)
    expect(mockSaveChunk).not.toHaveBeenCalled()
  })
})

describe('query', () => {
  it('returns numbered context string from similar chunks', async () => {
    mockCreateEmbedding.mockResolvedValueOnce(ok(FAKE_EMBEDDING))
    mockFindSimilarChunks.mockResolvedValueOnce([
      { text: 'Febre alta.', namespace: 'demo', metadata: { source: 'sintomas.md' }, score: 0.95 },
      { text: 'Dor de cabeça.', namespace: 'demo', metadata: { source: 'sintomas.md' }, score: 0.8 },
    ])

    const result = await query('Quais os sintomas?', 'demo', 2)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.context).toBe('[1] Febre alta.\n\n[2] Dor de cabeça.')
    expect(result.value.chunks).toHaveLength(2)
    expect(result.value.chunks[0]?.score).toBe(0.95)
    expect(result.value.chunks[0]?.source).toBe('sintomas.md')
    expect(result.value.chunks[1]?.score).toBe(0.8)
    expect(result.value.chunks[1]?.source).toBe('sintomas.md')
  })

  it('returns empty context when no chunks found', async () => {
    mockCreateEmbedding.mockResolvedValueOnce(ok(FAKE_EMBEDDING))
    mockFindSimilarChunks.mockResolvedValueOnce([])

    const result = await query('Pergunta sem contexto.', 'demo', 5)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.context).toBe('')
    expect(result.value.chunks).toHaveLength(0)
  })

  it('omits source field when metadata has no source', async () => {
    mockCreateEmbedding.mockResolvedValueOnce(ok(FAKE_EMBEDDING))
    mockFindSimilarChunks.mockResolvedValueOnce([
      { text: 'Texto sem source.', namespace: 'demo', metadata: {}, score: 0.7 },
    ])

    const result = await query('Pergunta.', 'demo', 1)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.chunks[0]?.source).toBeUndefined()
  })

  it('passes question embedding, namespace and topK to findSimilarChunks', async () => {
    mockCreateEmbedding.mockResolvedValueOnce(ok(FAKE_EMBEDDING))
    mockFindSimilarChunks.mockResolvedValueOnce([])

    await query('Pergunta.', 'clinica-abc', 3)

    expect(mockCreateEmbedding).toHaveBeenCalledWith('Pergunta.')
    expect(mockFindSimilarChunks).toHaveBeenCalledWith(FAKE_EMBEDDING, 'clinica-abc', 3)
  })

  it('returns Err and skips findSimilarChunks when embedding fails', async () => {
    mockCreateEmbedding.mockResolvedValueOnce(
      err(new AppError(ErrorCode.RAG_FAILED, 'quota exceeded', 500)),
    )

    const result = await query('Pergunta.', 'demo', 5)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe(ErrorCode.RAG_FAILED)
    expect(mockFindSimilarChunks).not.toHaveBeenCalled()
  })

  it('excludes chunks below minScore threshold', async () => {
    mockCreateEmbedding.mockResolvedValueOnce(ok(FAKE_EMBEDDING))
    mockFindSimilarChunks.mockResolvedValueOnce([
      { text: 'Muito relevante.', namespace: 'demo', metadata: {}, score: 0.9 },
      { text: 'Pouco relevante.', namespace: 'demo', metadata: {}, score: 0.15 },
    ])

    const result = await query('Pergunta.', 'demo', 5, 0.25)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.chunks).toHaveLength(1)
    expect(result.value.chunks[0]?.score).toBe(0.9)
    expect(result.value.context).toBe('[1] Muito relevante.')
  })

  it('returns empty context when all chunks are below minScore', async () => {
    mockCreateEmbedding.mockResolvedValueOnce(ok(FAKE_EMBEDDING))
    mockFindSimilarChunks.mockResolvedValueOnce([
      { text: 'Irrelevante A.', namespace: 'demo', metadata: {}, score: 0.1 },
      { text: 'Irrelevante B.', namespace: 'demo', metadata: {}, score: 0.05 },
    ])

    const result = await query('Pergunta.', 'demo', 5, 0.25)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.context).toBe('')
    expect(result.value.chunks).toHaveLength(0)
  })

  it('applies no filtering when minScore is 0 (default)', async () => {
    mockCreateEmbedding.mockResolvedValueOnce(ok(FAKE_EMBEDDING))
    mockFindSimilarChunks.mockResolvedValueOnce([
      { text: 'Score baixo.', namespace: 'demo', metadata: {}, score: 0.05 },
    ])

    const result = await query('Pergunta.', 'demo', 5)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.chunks).toHaveLength(1)
  })
})
