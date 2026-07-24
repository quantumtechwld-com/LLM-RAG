import { createEmbedding } from './embedding.service'
import { saveChunk, findSimilarChunks, type ChunkInput } from '@repositories/chunk.repository'
import { AppError } from '@core/errors'
import { ok, err, type Result } from '@core/result'
import { logger } from '../logger'

export interface RagContext {
  context: string
  chunks: Array<{ text: string; score: number; source?: string }>
}

export async function ingest(
  text: string,
  namespace: string,
  metadata?: Record<string, unknown>,
): Promise<Result<void, AppError>> {
  const embeddingResult = await createEmbedding(text)
  if (!embeddingResult.ok) {
    return err(embeddingResult.error)
  }

  const input: ChunkInput =
    metadata === undefined
      ? { text, embedding: embeddingResult.value, namespace }
      : { text, embedding: embeddingResult.value, namespace, metadata }

  await saveChunk(input)
  return ok(undefined)
}

export async function query(
  question: string,
  namespace: string,
  topK: number,
  minScore = 0,
): Promise<Result<RagContext, AppError>> {
  const t0 = performance.now()

  const embeddingResult = await createEmbedding(question)
  if (!embeddingResult.ok) {
    return err(embeddingResult.error)
  }
  const t1 = performance.now()

  const chunks = await findSimilarChunks(embeddingResult.value, namespace, topK)
  const t2 = performance.now()

  const relevant = minScore > 0 ? chunks.filter((c) => c.score >= minScore) : chunks

  logger.debug(
    {
      event: 'perf.rag',
      namespace,
      topK,
      chunks_found: relevant.length,
      embedding_ms: Math.round(t1 - t0),
      retrieval_ms: Math.round(t2 - t1),
      total_ms: Math.round(t2 - t0),
    },
    'RAG pipeline timings',
  )

  if (relevant.length === 0) {
    return ok({ context: '', chunks: [] })
  }

  const context = relevant.map((c, i) => `[${i + 1}] ${c.text}`).join('\n\n')

  return ok({
    context,
    chunks: relevant.map((c) => ({
      text: c.text,
      score: c.score,
      ...(typeof c.metadata?.['source'] === 'string' ? { source: c.metadata['source'] } : {}),
    })),
  })
}
