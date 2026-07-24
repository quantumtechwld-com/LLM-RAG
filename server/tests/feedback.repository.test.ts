import { describe, it, expect, beforeEach } from 'vitest'
import { FeedbackModel } from '../src/models/feedback.model'
import {
  createFeedback,
  listFeedback,
  markFeedbackAsGap,
} from '../src/repositories/feedback.repository'

const TENANT = 'test-tenant'

beforeEach(async () => {
  // Scope to this file's tenant only — avoids interfering with parallel test files
  await FeedbackModel.deleteMany({ tenantSlug: { $in: [TENANT, 'outro-tenant'] } })
})

describe('createFeedback', () => {
  it('persists a document and returns a string ID', async () => {
    const id = await createFeedback({
      tenantSlug: TENANT,
      sessionId: 'sess-1',
      rating: 'up',
      question: 'Qual o horário?',
      answer: 'Segunda a sexta, 8h-18h.',
    })
    expect(typeof id).toBe('string')
    expect(id.length).toBeGreaterThan(0)
  })

  it('stores ragChunks when provided', async () => {
    const id = await createFeedback({
      tenantSlug: TENANT,
      sessionId: 'sess-2',
      rating: 'down',
      question: 'Qual o preço?',
      answer: 'Não sei.',
      ragChunks: ['chunk-a', 'chunk-b'],
    })
    const doc = await FeedbackModel.findById(id).lean().exec()
    expect(doc?.ragChunks).toEqual(['chunk-a', 'chunk-b'])
  })

  it('defaults markedAsGap to false', async () => {
    const id = await createFeedback({
      tenantSlug: TENANT, sessionId: 's', rating: 'up', question: 'q', answer: 'a',
    })
    const doc = await FeedbackModel.findById(id).lean().exec()
    expect(doc?.markedAsGap).toBe(false)
  })
})

describe('listFeedback', () => {
  it('returns documents sorted by createdAt desc', async () => {
    await createFeedback({ tenantSlug: TENANT, sessionId: 's1', rating: 'up', question: 'q1', answer: 'a1' })
    await createFeedback({ tenantSlug: TENANT, sessionId: 's2', rating: 'down', question: 'q2', answer: 'a2' })
    const { items } = await listFeedback(TENANT, {}, { page: 1, limit: 20 })
    expect(items.length).toBe(2)
    // most recent first
    expect(items[0]?.question).toBe('q2')
  })

  it('does not cross tenant boundaries', async () => {
    await createFeedback({ tenantSlug: 'other', sessionId: 's', rating: 'up', question: 'q', answer: 'a' })
    expect((await listFeedback(TENANT, {}, { page: 1, limit: 20 })).items).toHaveLength(0)
  })

  it('filters by rating', async () => {
    await createFeedback({ tenantSlug: TENANT, sessionId: 's1', rating: 'up', question: 'q', answer: 'a' })
    await createFeedback({ tenantSlug: TENANT, sessionId: 's2', rating: 'down', question: 'q', answer: 'a' })
    expect((await listFeedback(TENANT, { rating: 'down' }, { page: 1, limit: 20 })).items).toHaveLength(1)
  })

  it('filters by onlyGaps', async () => {
    const id = await createFeedback({ tenantSlug: TENANT, sessionId: 's1', rating: 'down', question: 'q', answer: 'a' })
    await createFeedback({ tenantSlug: TENANT, sessionId: 's2', rating: 'up', question: 'q2', answer: 'a2' })
    await markFeedbackAsGap(id, TENANT)
    expect((await listFeedback(TENANT, { onlyGaps: true }, { page: 1, limit: 20 })).items).toHaveLength(1)
  })
})

describe('markFeedbackAsGap', () => {
  it('sets markedAsGap to true', async () => {
    const id = await createFeedback({ tenantSlug: TENANT, sessionId: 's', rating: 'down', question: 'q', answer: 'a' })
    const result = await markFeedbackAsGap(id, TENANT)
    expect(result).toBe(true)
    const doc = await FeedbackModel.findById(id).lean().exec()
    expect(doc?.markedAsGap).toBe(true)
  })

  it('returns false for a non-existent ID', async () => {
    expect(await markFeedbackAsGap('507f1f77bcf86cd799439011', TENANT)).toBe(false)
  })

  it('returns false for a malformed ID', async () => {
    expect(await markFeedbackAsGap('not-an-id', TENANT)).toBe(false)
  })

  it('does not cross tenant boundaries', async () => {
    const id = await createFeedback({ tenantSlug: TENANT, sessionId: 's', rating: 'down', question: 'q', answer: 'a' })
    expect(await markFeedbackAsGap(id, 'wrong-tenant')).toBe(false)
  })
})
