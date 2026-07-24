import { createHash } from 'node:crypto'
import OpenAI from 'openai'
import { env } from '../env'
import { logger } from '../logger'
import { AppError, ErrorCode } from '@core/errors'
import { ok, err, type Result } from '@core/result'

const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY })

// ─── In-memory LRU embedding cache ───────────────────────────────────────────
// Map preserves insertion order; eviction removes the oldest (first) entry.
const CACHE_MAX = 500
const embeddingCache = new Map<string, number[]>()

function cacheKey(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function cacheGet(key: string): number[] | undefined {
  const value = embeddingCache.get(key)
  if (value !== undefined) {
    // Refresh recency: delete + re-insert so it's treated as most-recently-used
    embeddingCache.delete(key)
    embeddingCache.set(key, value)
  }
  return value
}

function cacheSet(key: string, value: number[]): void {
  if (embeddingCache.size >= CACHE_MAX) {
    const firstKey = embeddingCache.keys().next().value
    if (firstKey !== undefined) embeddingCache.delete(firstKey)
  }
  embeddingCache.set(key, value)
}

export function getEmbeddingCacheStats(): { size: number; max: number } {
  return { size: embeddingCache.size, max: CACHE_MAX }
}

// ─── Public API ───────────────────────────────────────────────────────────────

export async function createEmbedding(text: string): Promise<Result<number[], AppError>> {
  const key = cacheKey(text)
  const cached = cacheGet(key)
  if (cached !== undefined) {
    logger.debug(
      { event: 'embedding.cache_hit', cacheSize: embeddingCache.size },
      'Embedding served from cache',
    )
    return ok(cached)
  }

  try {
    const startedAt = Date.now()
    const response = await openai.embeddings.create({
      model: env.OPENAI_EMBEDDING_MODEL,
      input: text,
    })
    const durationMs = Date.now() - startedAt
    logger.info({ event: 'llm.call', stage: 'embedding', durationMs }, 'OpenAI embedding finished')
    if (durationMs > 5000) {
      logger.warn(
        { event: 'llm.call.slow', stage: 'embedding', durationMs },
        'Chamada OpenAI de embedding demorou mais que o esperado',
      )
    }

    const embedding = response.data[0]?.embedding
    if (embedding === undefined) {
      return err(
        new AppError(ErrorCode.RAG_FAILED, 'No embedding returned from OpenAI', 500, {
          model: env.OPENAI_EMBEDDING_MODEL,
        }),
      )
    }

    cacheSet(key, embedding)
    return ok(embedding)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error'
    return err(
      new AppError(ErrorCode.RAG_FAILED, `Embedding failed: ${message}`, 500, {
        model: env.OPENAI_EMBEDDING_MODEL,
      }),
    )
  }
}
