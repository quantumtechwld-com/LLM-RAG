import { ChunkModel, type ChunkStatus } from '@models/chunk.model'
import { env } from '../env'
import { paginationSkip, type PaginationParams } from '@core/pagination'

export interface ChunkInput {
  text: string
  embedding: number[]
  namespace: string
  metadata?: Record<string, unknown>
  status?: ChunkStatus
}

export interface DraftSummary {
  source: string
  title: string
  chunkCount: number
  uploadedBy: string
  version: number
  createdAt: Date
  preview?: string
}

export interface PublishedSourceSummary {
  source: string
  title: string
  chunkCount: number
  updatedAt: Date
  preview?: string
}

export interface SimilarChunk {
  text: string
  namespace: string
  metadata: Record<string, unknown>
  score: number
}

export async function saveChunk(input: ChunkInput): Promise<void> {
  await ChunkModel.create(input)
}

export async function saveManyChunks(inputs: ChunkInput[]): Promise<void> {
  if (inputs.length === 0) return
  await ChunkModel.insertMany(inputs)
}

export async function deleteChunksBySource(namespace: string, source: string): Promise<number> {
  const result = await ChunkModel.deleteMany({ namespace, 'metadata.source': source })
  return result.deletedCount
}

// Fonte dedicada e autoritativa da lista de especialidades activas (T1-02).
// Exportada aqui (em vez de apenas no knowledge.route) para poder ser reutilizada
// pelo chat — ver `findPublishedChunksBySource` e BUG-T1-02-RAG-STARVATION.
export const CATALOG_SPECIALTIES_SOURCE = 'catalogo-especialidades'

/**
 * Busca todos os chunks publicados de uma fonte exacta (sem pesquisa vectorial).
 *
 * Usada para garantir que documentos-fonte-de-verdade curtos (ex.: a lista
 * oficial de especialidades activas) estão SEMPRE presentes no contexto do
 * chat, em vez de dependerem de vencer a pesquisa por similaridade — um
 * documento com poucas palavras (uma lista de nomes) tende a ter menor score
 * de similaridade do que um documento narrativo mais rico em texto que
 * descreve a mesma especialidade, mesmo quando esta já foi desactivada
 * (ver bug: especialidade desactivada no Catálogo continuava a ser confirmada
 * pelo chat porque o chunk `catalogo-especialidades` não entrava no top-K).
 */
export async function findPublishedChunksBySource(
  namespace: string,
  source: string,
): Promise<string[]> {
  const chunks = await ChunkModel.find({
    namespace,
    'metadata.source': source,
    status: { $ne: 'draft' },
  })
    .select('text')
    .lean()
    .exec()
  return chunks.map((chunk) => chunk.text)
}

export async function findSimilarChunks(
  queryEmbedding: number[],
  namespace: string,
  topK: number,
): Promise<SimilarChunk[]> {
  if (env.MONGODB_VECTOR_INDEX) {
    return findSimilarChunksAtlas(queryEmbedding, namespace, topK, env.MONGODB_VECTOR_INDEX)
  }
  return findSimilarChunksLocal(queryEmbedding, namespace, topK)
}

async function findSimilarChunksAtlas(
  queryEmbedding: number[],
  namespace: string,
  topK: number,
  indexName: string,
): Promise<SimilarChunk[]> {
  // numCandidates controls the ANN search breadth — higher = more accurate, slower.
  // MongoDB recommends 10–20× topK, minimum 100.
  const numCandidates = Math.max(topK * 15, 100)

  const results = await ChunkModel.aggregate([
    {
      $vectorSearch: {
        index: indexName,
        path: 'embedding',
        queryVector: queryEmbedding,
        numCandidates,
        limit: topK,
        filter: { namespace: { $eq: namespace } },
      },
    },
    // Exclude drafts after vector search (post-filter — no index change required)
    { $match: { status: { $ne: 'draft' } } },
    {
      $project: {
        _id: 0,
        text: 1,
        namespace: 1,
        metadata: 1,
        score: { $meta: 'vectorSearchScore' },
      },
    },
  ] as Parameters<typeof ChunkModel.aggregate>[0])

  return results as SimilarChunk[]
}

async function findSimilarChunksLocal(
  queryEmbedding: number[],
  namespace: string,
  topK: number,
): Promise<SimilarChunk[]> {
  // status: { $ne: 'draft' } also matches documents without the field (backward-compat)
  const chunks = await ChunkModel.find({ namespace, status: { $ne: 'draft' } })
    .select('text namespace metadata embedding')
    .lean()
    .exec()

  return chunks
    .map((chunk) => ({
      text: chunk.text,
      namespace: chunk.namespace,
      metadata: (chunk.metadata as Record<string, unknown>) ?? {},
      score: dotProduct(queryEmbedding, chunk.embedding),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
}

// ─── Draft management ────────────────────────────────────────────────────────

export interface DraftSourcesPage {
  drafts: DraftSummary[]
  total: number
}

/**
 * Returns one summary entry per distinct draft source in the given namespace,
 * ordered by upload date (newest first), paginated.
 */
interface DraftFacetResult {
  rows: Array<{
    _id?: string
    title?: string
    uploadedBy?: string
    version?: number
    chunkCount?: number
    createdAt?: Date
    preview?: string
  }>
  totalCount: Array<{ count: number }>
}

export async function findDraftSources(
  namespace: string,
  pagination: PaginationParams,
): Promise<DraftSourcesPage> {
  const skip = paginationSkip(pagination)
  const [result] = await ChunkModel.aggregate<DraftFacetResult>([
    { $match: { namespace, status: 'draft' } },
    {
      $group: {
        _id: '$metadata.source',
        title: { $first: '$metadata.title' },
        uploadedBy: { $first: '$metadata.uploadedBy' },
        version: { $first: '$metadata.version' },
        chunkCount: { $sum: 1 },
        createdAt: { $min: '$createdAt' },
        preview: { $first: '$text' },
      },
    },
    { $sort: { createdAt: -1 } },
    {
      $facet: {
        rows: [{ $skip: skip }, { $limit: pagination.limit }],
        totalCount: [{ $count: 'count' }],
      },
    },
  ] as Parameters<typeof ChunkModel.aggregate>[0])

  const rows = result?.rows ?? []
  const total = result?.totalCount?.[0]?.count ?? 0

  const drafts = rows.map((r) => ({
    source: r._id ?? '',
    title: r.title ?? '',
    chunkCount: Number(r.chunkCount ?? 0),
    uploadedBy: r.uploadedBy ?? '',
    version: Number(r.version ?? 1),
    createdAt: r.createdAt as Date,
    ...(r.preview ? { preview: r.preview } : {}),
  }))

  return { drafts, total }
}

export interface PublishedSourcesPage {
  sources: PublishedSourceSummary[]
  total: number
}

/**
 * Returns one summary per distinct PUBLISHED source in the namespace,
 * ordered by most recently updated first, paginated.
 */
interface PublishedFacetResult {
  rows: Array<{
    _id?: string
    title?: string
    chunkCount?: number
    updatedAt?: Date
    preview?: string
  }>
  totalCount: Array<{ count: number }>
}

export async function findPublishedSources(
  namespace: string,
  pagination: PaginationParams,
): Promise<PublishedSourcesPage> {
  // NOTE: ChunkModel uses `timestamps: { createdAt: true, updatedAt: false }` (see chunk.model.ts) —
  // an `updatedAt` field never exists on these documents. Using `createdAt` here (same field
  // findDraftSources() already relies on) avoids `$max` over a non-existent field returning `null`,
  // which previously rendered as the epoch date (31/12/1969) in the Admin UI.
  const skip = paginationSkip(pagination)
  const [result] = await ChunkModel.aggregate<PublishedFacetResult>([
    { $match: { namespace, status: { $ne: 'draft' } } },
    {
      $group: {
        _id: '$metadata.source',
        title: { $first: '$metadata.title' },
        chunkCount: { $sum: 1 },
        updatedAt: { $max: '$createdAt' },
        preview: { $first: '$text' },
      },
    },
    { $sort: { updatedAt: -1 } },
    {
      $facet: {
        rows: [{ $skip: skip }, { $limit: pagination.limit }],
        totalCount: [{ $count: 'count' }],
      },
    },
  ] as Parameters<typeof ChunkModel.aggregate>[0])

  const rows = result?.rows ?? []
  const total = result?.totalCount?.[0]?.count ?? 0

  const sources = rows.map((r) => ({
    source: r._id ?? '',
    title: r.title ?? r._id ?? '',
    chunkCount: Number(r.chunkCount ?? 0),
    updatedAt: r.updatedAt as Date,
    ...(r.preview ? { preview: r.preview.slice(0, 200) } : {}),
  }))

  return { sources, total }
}

/**
 * Moves all draft chunks for `source` to published:
 * 1. Deletes any existing published chunks for the same source (swap-in).
 * 2. Updates draft → published.
 * Returns the number of newly published chunks.
 */
export async function publishDraftsBySource(namespace: string, source: string): Promise<number> {
  await ChunkModel.deleteMany({ namespace, status: 'published', 'metadata.source': source })
  const result = await ChunkModel.updateMany(
    { namespace, status: 'draft', 'metadata.source': source },
    { $set: { status: 'published' } },
  )
  return result.modifiedCount
}

/**
 * Hard-deletes all draft chunks for `source` in `namespace`.
 * Returns the number of deleted chunks.
 */
export async function deleteDraftsBySource(namespace: string, source: string): Promise<number> {
  const result = await ChunkModel.deleteMany({
    namespace,
    status: 'draft',
    'metadata.source': source,
  })
  return result.deletedCount
}

/**
 * Deletes gap-feedback chunks (any status) whose `metadata.relatedSource` matches the given source.
 * Used for source-linked invalidation: when source X is updated, only gaps related to X are removed.
 * Gaps without a relatedSource (created before this feature) are never touched.
 * Returns the number of deleted chunks.
 */
export async function deleteGapsByRelatedSource(
  namespace: string,
  relatedSource: string,
): Promise<number> {
  const result = await ChunkModel.deleteMany({
    namespace,
    'metadata.source': 'gap-feedback',
    'metadata.relatedSource': relatedSource,
  })
  return result.deletedCount
}

/**
 * T1-01: entity-based gap invalidation — complementary to `deleteGapsByRelatedSource`
 * (does not replace it). Deletes gap-feedback chunks (any status) whose
 * `metadata.relatedEntityType`/`metadata.relatedEntityId` match a given catalog entity
 * (e.g. `entityType: 'specialty', entityId: 'esp-medicina-dentaria'`).
 * This is source-agnostic: it invalidates a gap regardless of which RAG document happened
 * to be textually similar when the gap was created — required because operational-catalog
 * changes (Admin toggling a specialty) are independent of any RAG document edit.
 * Gaps without a matching relatedEntityType/relatedEntityId are never touched.
 * Returns the number of deleted chunks.
 */
export async function deleteGapsByRelatedEntity(
  namespace: string,
  entityType: string,
  entityId: string,
): Promise<number> {
  const result = await ChunkModel.deleteMany({
    namespace,
    'metadata.source': 'gap-feedback',
    'metadata.relatedEntityType': entityType,
    'metadata.relatedEntityId': entityId,
  })
  return result.deletedCount
}

/**
 * Returns the top-K most similar chunks within a specific draft source.
 * Always uses local dot-product scan (drafts are few; no Atlas index needed).
 */
export async function findSimilarDraftChunksBySource(
  queryEmbedding: number[],
  namespace: string,
  source: string,
  topK: number,
): Promise<SimilarChunk[]> {
  const chunks = await ChunkModel.find({ namespace, status: 'draft', 'metadata.source': source })
    .select('text namespace metadata embedding')
    .lean()
    .exec()

  return chunks
    .map((chunk) => ({
      text: chunk.text,
      namespace: chunk.namespace,
      metadata: (chunk.metadata as Record<string, unknown>) ?? {},
      score: dotProduct(queryEmbedding, chunk.embedding),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Returns the full concatenated text of all DRAFT chunks for a source.
 * Used in the admin draft review panel so the knowledge_manager can
 * read the complete draft content before approving or rejecting.
 */
export async function getDraftContent(namespace: string, source: string): Promise<string> {
  const chunks = await ChunkModel.find({
    namespace,
    'metadata.source': source,
    status: 'draft',
  })
    .sort({ _id: 1 })
    .select('text')
    .lean()
    .exec()

  return chunks.map((c) => c.text).join('\n\n')
}

/**
 * Returns the full text of all published chunks for a given source,
 * concatenated in insertion order (by _id ascending).
 * Used by the admin "Substituir" flow so the user can read the current
 * document content before submitting a replacement.
 */
export async function getSourceContent(namespace: string, source: string): Promise<string> {
  const chunks = await ChunkModel.find({
    namespace,
    'metadata.source': source,
    status: { $ne: 'draft' },
  })
    .sort({ _id: 1 })
    .select('text')
    .lean()
    .exec()

  return chunks.map((c) => c.text).join('\n\n')
}

// Dot product equals cosine similarity for unit-normalised vectors (magnitude ≈ 1.0).
// text-embedding-3-small always returns normalised vectors.
function dotProduct(a: number[], b: number[]): number {
  let sum = 0
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const ai = a[i] ?? 0
    const bi = b[i] ?? 0
    sum += ai * bi
  }
  return sum
}
