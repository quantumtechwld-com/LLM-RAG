import { describe, it, expect, beforeEach } from 'vitest'
import { ChunkModel } from '../src/models/chunk.model'
import {
  saveChunk,
  saveManyChunks,
  findSimilarChunks,
  findDraftSources,
  publishDraftsBySource,
  deleteDraftsBySource,
  deleteGapsByRelatedEntity,
  type ChunkInput,
} from '../src/repositories/chunk.repository'

// Simple 3-dimensional unit vectors for predictable similarity scoring
const V_FEVER = [1, 0, 0] // "febre" direction
const V_BILLING = [0, 1, 0] // "faturação" direction
const V_HEADACHE = [0.894, 0.447, 0] // similar to V_FEVER, score ≈ 0.894

// Use 'chunk-ns' to avoid colliding with the 'demo' tenant in chat.route.test.ts
const NS = 'chunk-ns'

beforeEach(async () => {
  // Scope delete to namespaces used here to avoid interfering with parallel test files
  await ChunkModel.deleteMany({ namespace: { $in: [NS, 'ns', 'outro-tenant', 'namespace-vazio', 'clinica-demo'] } })
})

describe('saveChunk', () => {
  it('persists a chunk to MongoDB', async () => {
    const input: ChunkInput = {
      text: 'Paciente com febre alta.',
      embedding: V_FEVER,
      namespace: 'clinica-demo',
      metadata: { source: 'ficha-clinica', page: 1 },
    }

    await saveChunk(input)

    const saved = await ChunkModel.findOne({ namespace: 'clinica-demo' }).lean()
    expect(saved).not.toBeNull()
    expect(saved?.text).toBe('Paciente com febre alta.')
    expect(saved?.namespace).toBe('clinica-demo')
    expect(saved?.metadata).toMatchObject({ source: 'ficha-clinica', page: 1 })
  })

  it('persists chunk without optional metadata', async () => {
    await saveChunk({ text: 'Sem metadata.', embedding: V_FEVER, namespace: 'ns' })

    const saved = await ChunkModel.findOne({ namespace: 'ns' }).lean()
    expect(saved).not.toBeNull()
    expect(saved?.text).toBe('Sem metadata.')
  })
})

describe('findSimilarChunks', () => {
  beforeEach(async () => {
    await Promise.all([
      saveChunk({ text: 'Febre alta.', embedding: V_FEVER, namespace: NS }),
      saveChunk({ text: 'Faturação em atraso.', embedding: V_BILLING, namespace: NS }),
      saveChunk({ text: 'Dor de cabeça.', embedding: V_HEADACHE, namespace: NS }),
    ])
  })

  it('returns chunks ordered by cosine similarity (highest score first)', async () => {
    const results = await findSimilarChunks(V_FEVER, NS, 3)

    expect(results).toHaveLength(3)
    // V_FEVER vs V_FEVER = 1.0, vs V_HEADACHE ≈ 0.894, vs V_BILLING = 0.0
    expect(results[0]?.text).toBe('Febre alta.')
    expect(results[1]?.text).toBe('Dor de cabeça.')
    expect(results[2]?.text).toBe('Faturação em atraso.')
    expect(results[0]?.score).toBeCloseTo(1, 5)
    expect(results[1]?.score).toBeCloseTo(0.894, 2)
    expect(results[2]?.score).toBeCloseTo(0, 5)
  })

  it('respects topK limit', async () => {
    const results = await findSimilarChunks(V_FEVER, NS, 2)

    expect(results).toHaveLength(2)
    expect(results[0]?.text).toBe('Febre alta.')
    expect(results[1]?.text).toBe('Dor de cabeça.')
  })

  it('filters by namespace — does not return chunks from other namespaces', async () => {
    await saveChunk({ text: 'Outro tenant.', embedding: V_FEVER, namespace: 'outro-tenant' })

    const results = await findSimilarChunks(V_FEVER, NS, 10)

    expect(results.every((r) => r.namespace === NS)).toBe(true)
    expect(results.find((r) => r.text === 'Outro tenant.')).toBeUndefined()
  })

  it('returns empty array when namespace has no chunks', async () => {
    const results = await findSimilarChunks(V_FEVER, 'namespace-vazio', 5)

    expect(results).toHaveLength(0)
  })

  it('includes text, namespace, metadata and score in each result', async () => {
    // Clear only this namespace so only one chunk remains for this assertion
    await ChunkModel.deleteMany({ namespace: NS })
    await saveChunk({
      text: 'Com metadata.',
      embedding: V_FEVER,
      namespace: NS,
      metadata: { source: 'manual', page: 3 },
    })

    const results = await findSimilarChunks(V_FEVER, NS, 1)

    expect(results[0]).toMatchObject({
      text: 'Com metadata.',
      namespace: NS,
      metadata: { source: 'manual', page: 3 },
      score: expect.any(Number),
    })
  })
})

// ── Draft management ──────────────────────────────────────────────────────────

const DRAFT_NS = 'draft-ns'
const SRC_A    = 'doc-aaa'
const SRC_B    = 'doc-bbb'

beforeEach(async () => {
  await ChunkModel.deleteMany({ namespace: DRAFT_NS })
})

describe('findDraftSources', () => {
  it('returns an empty array when there are no drafts', async () => {
    const { drafts: result } = await findDraftSources(DRAFT_NS, { page: 1, limit: 20 })
    expect(result).toHaveLength(0)
  })

  it('groups chunks by source and returns correct summary', async () => {
    await saveManyChunks([
      { text: 'A1', embedding: V_FEVER, namespace: DRAFT_NS, status: 'draft', metadata: { source: SRC_A, title: 'Doc A', uploadedBy: 'tenant_editor', version: 1 } },
      { text: 'A2', embedding: V_FEVER, namespace: DRAFT_NS, status: 'draft', metadata: { source: SRC_A, title: 'Doc A', uploadedBy: 'tenant_editor', version: 1 } },
      { text: 'B1', embedding: V_FEVER, namespace: DRAFT_NS, status: 'draft', metadata: { source: SRC_B, title: 'Doc B', uploadedBy: 'knowledge_manager', version: 1 } },
    ])

    const { drafts: result } = await findDraftSources(DRAFT_NS, { page: 1, limit: 20 })

    expect(result).toHaveLength(2)
    const a = result.find((r) => r.source === SRC_A)
    expect(a?.chunkCount).toBe(2)
    expect(a?.title).toBe('Doc A')
    expect(a?.uploadedBy).toBe('tenant_editor')
  })

  it('does not include published chunks', async () => {
    await saveManyChunks([
      { text: 'P1', embedding: V_FEVER, namespace: DRAFT_NS, status: 'published', metadata: { source: SRC_A, title: 'Doc A', uploadedBy: 'tenant_editor', version: 1 } },
    ])

    const { drafts: result } = await findDraftSources(DRAFT_NS, { page: 1, limit: 20 })
    expect(result).toHaveLength(0)
  })

  it('does not cross namespace boundaries', async () => {
    await saveManyChunks([
      { text: 'X', embedding: V_FEVER, namespace: 'other-ns', status: 'draft', metadata: { source: SRC_A, title: 'Doc A', uploadedBy: 'tenant_editor', version: 1 } },
    ])

    const { drafts: result } = await findDraftSources(DRAFT_NS, { page: 1, limit: 20 })
    expect(result).toHaveLength(0)
  })
})

describe('publishDraftsBySource', () => {
  it('moves drafts to published and returns count', async () => {
    await saveManyChunks([
      { text: 'D1', embedding: V_FEVER, namespace: DRAFT_NS, status: 'draft', metadata: { source: SRC_A, title: 'T', uploadedBy: 'editor', version: 1 } },
      { text: 'D2', embedding: V_FEVER, namespace: DRAFT_NS, status: 'draft', metadata: { source: SRC_A, title: 'T', uploadedBy: 'editor', version: 1 } },
    ])

    const published = await publishDraftsBySource(DRAFT_NS, SRC_A)

    expect(published).toBe(2)
    const remaining = await ChunkModel.find({ namespace: DRAFT_NS, status: 'draft' }).lean()
    expect(remaining).toHaveLength(0)
    const prod = await ChunkModel.find({ namespace: DRAFT_NS, status: 'published', 'metadata.source': SRC_A }).lean()
    expect(prod).toHaveLength(2)
  })

  it('replaces existing published chunks for the same source', async () => {
    await saveManyChunks([
      { text: 'OLD', embedding: V_FEVER, namespace: DRAFT_NS, status: 'published', metadata: { source: SRC_A, title: 'T', uploadedBy: 'editor', version: 1 } },
      { text: 'NEW', embedding: V_BILLING, namespace: DRAFT_NS, status: 'draft',   metadata: { source: SRC_A, title: 'T', uploadedBy: 'editor', version: 2 } },
    ])

    await publishDraftsBySource(DRAFT_NS, SRC_A)

    const all = await ChunkModel.find({ namespace: DRAFT_NS, 'metadata.source': SRC_A }).lean()
    expect(all).toHaveLength(1)
    expect(all[0]?.text).toBe('NEW')
    expect(all[0]?.status).toBe('published')
  })

  it('returns 0 when no drafts exist for source', async () => {
    const count = await publishDraftsBySource(DRAFT_NS, 'nonexistent')
    expect(count).toBe(0)
  })
})

describe('deleteDraftsBySource', () => {
  it('deletes draft chunks and returns count', async () => {
    await saveManyChunks([
      { text: 'D1', embedding: V_FEVER, namespace: DRAFT_NS, status: 'draft', metadata: { source: SRC_A, title: 'T', uploadedBy: 'editor', version: 1 } },
      { text: 'D2', embedding: V_FEVER, namespace: DRAFT_NS, status: 'draft', metadata: { source: SRC_A, title: 'T', uploadedBy: 'editor', version: 1 } },
    ])

    const deleted = await deleteDraftsBySource(DRAFT_NS, SRC_A)

    expect(deleted).toBe(2)
    const remaining = await ChunkModel.find({ namespace: DRAFT_NS }).lean()
    expect(remaining).toHaveLength(0)
  })

  it('does not delete published chunks', async () => {
    await saveManyChunks([
      { text: 'P1', embedding: V_FEVER, namespace: DRAFT_NS, status: 'published', metadata: { source: SRC_A, title: 'T', uploadedBy: 'editor', version: 1 } },
      { text: 'D1', embedding: V_FEVER, namespace: DRAFT_NS, status: 'draft',     metadata: { source: SRC_A, title: 'T', uploadedBy: 'editor', version: 1 } },
    ])

    const deleted = await deleteDraftsBySource(DRAFT_NS, SRC_A)

    expect(deleted).toBe(1)
    const remaining = await ChunkModel.find({ namespace: DRAFT_NS }).lean()
    expect(remaining).toHaveLength(1)
    expect(remaining[0]?.status).toBe('published')
  })

  it('returns 0 when no drafts exist', async () => {
    const count = await deleteDraftsBySource(DRAFT_NS, 'nonexistent')
    expect(count).toBe(0)
  })
})

describe('findSimilarChunks — draft exclusion', () => {
  it('does not return draft chunks in similarity results', async () => {
    await saveManyChunks([
      { text: 'Published chunk.', embedding: V_FEVER,   namespace: DRAFT_NS, status: 'published', metadata: { source: SRC_A } },
      { text: 'Draft chunk.',     embedding: V_FEVER,   namespace: DRAFT_NS, status: 'draft',     metadata: { source: SRC_B } },
    ])

    const results = await findSimilarChunks(V_FEVER, DRAFT_NS, 10)

    expect(results.every((r) => r.text !== 'Draft chunk.')).toBe(true)
    expect(results.some((r) => r.text === 'Published chunk.')).toBe(true)
  })

  it('returns legacy chunks (no status field) as if published', async () => {
    // Simulate a legacy document saved before the status field existed
    await ChunkModel.create({ text: 'Legacy chunk.', embedding: V_FEVER, namespace: DRAFT_NS, metadata: { source: 'legacy' } })

    const results = await findSimilarChunks(V_FEVER, DRAFT_NS, 10)

    expect(results.some((r) => r.text === 'Legacy chunk.')).toBe(true)
  })
})

// T1-01: deleteGapsByRelatedEntity — invalidação de gap-feedback por entidade de catálogo,
// independente da fonte RAG textualmente semelhante que originou o gap.
describe('deleteGapsByRelatedEntity', () => {
  it('deletes only gap-feedback chunks matching the given entityType/entityId', async () => {
    await saveManyChunks([
      { text: 'Gap sobre dentaria.',     embedding: V_FEVER, namespace: NS, metadata: { source: 'gap-feedback', relatedEntityType: 'specialty', relatedEntityId: 'esp-dentaria' } },
      { text: 'Gap sobre cardiologia.',  embedding: V_FEVER, namespace: NS, metadata: { source: 'gap-feedback', relatedEntityType: 'specialty', relatedEntityId: 'esp-cardiologia' } },
      { text: 'Doc normal (não é gap).', embedding: V_FEVER, namespace: NS, metadata: { source: 'especialidades-servicos', relatedEntityType: 'specialty', relatedEntityId: 'esp-dentaria' } },
    ])

    const deleted = await deleteGapsByRelatedEntity(NS, 'specialty', 'esp-dentaria')

    expect(deleted).toBe(1)
    const remaining = await ChunkModel.find({ namespace: NS }).lean()
    expect(remaining).toHaveLength(2)
    expect(remaining.some((c) => c.text === 'Gap sobre cardiologia.')).toBe(true)
    expect(remaining.some((c) => c.text === 'Doc normal (não é gap).')).toBe(true)
  })

  it('does not delete gaps without a matching relatedEntityType/relatedEntityId', async () => {
    await saveManyChunks([
      { text: 'Gap sem entidade associada.', embedding: V_FEVER, namespace: NS, metadata: { source: 'gap-feedback' } },
    ])

    const deleted = await deleteGapsByRelatedEntity(NS, 'specialty', 'esp-dentaria')

    expect(deleted).toBe(0)
    const remaining = await ChunkModel.find({ namespace: NS }).lean()
    expect(remaining).toHaveLength(1)
  })

  it('returns 0 when no chunks match', async () => {
    const deleted = await deleteGapsByRelatedEntity(NS, 'service', 'srv-inexistente')
    expect(deleted).toBe(0)
  })
})
