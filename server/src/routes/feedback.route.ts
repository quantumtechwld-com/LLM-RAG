import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { asyncRoute } from '@core/async-route'
import { requireRole } from '@middleware/require-role'
import {
  createFeedback,
  listFeedback,
  markFeedbackAsGap,
  getFeedbackById,
} from '@repositories/feedback.repository'
import { getSessionActorBinding } from '@repositories/session.repository'
import { saveManyChunks, findSimilarChunks } from '@repositories/chunk.repository'
import { getOperationalCatalog } from '@repositories/operational-catalog.repository'
import { createEmbedding } from '@services/embedding.service'
import { scanContent } from '@core/content-scanner'
import { matchEntityFromQuestion } from '@utils/catalog-text-matcher'
import { logger } from '../logger'
import { paginationQueryFields, resolvePagination } from '@core/pagination'

const router = Router({ mergeParams: true })

const FeedbackSchema = z.object({
  sessionId: z.string().min(1),
  rating: z.enum(['up', 'down']),
  question: z.string().min(1),
  answer: z.string().min(1),
  ragChunks: z.array(z.string()).optional(),
})

const FeedbackListQuerySchema = z.object({
  onlyGaps: z.enum(['true', 'false']).optional(),
  rating: z.enum(['up', 'down']).optional(),
  ...paginationQueryFields,
})

/** Returns true if the text looks like a data input rather than a knowledge question (PII guard). */
function looksLikeDataInput(text: string): boolean {
  const t = text.trim()
  // Phone numbers: only digits/spaces/dashes, 7-15 chars
  if (/^[\d\s\-+()]{7,15}$/.test(t)) return true
  // Dates: dd/mm/yyyy, dd-mm-yyyy, yyyy-mm-dd
  if (/^\d{1,4}[-/]\d{1,2}[-/]\d{1,4}$/.test(t)) return true
  // Times: HH:MM or HH:MMh
  if (/^\d{1,2}:\d{2}h?$/.test(t)) return true
  // Empty or purely numeric/symbolic (no letters at all) — still worth discarding
  // as a likely stray data value (confirmation code, partial phone, etc.). Does
  // NOT reject legitimate short conversational replies ("sim", "ok", "obrigado!"),
  // which do contain letters — those are real feedback and must be kept even
  // though they're short.
  if (t.length === 0 || !/[a-zA-ZÀ-ú]/.test(t)) return true
  return false
}

function resolveRequestActorKey(req: Request, tenant: string, sessionId: string): string {
  const actorKey = req.res?.locals['actorKey'] as string | undefined
  if (actorKey) return actorKey
  return `public-legacy:${tenant}:${sessionId}`
}

// POST /feedback/:tenant — submit (public; chat users without tokens can submit)
router.post(
  '/',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const body = FeedbackSchema.safeParse(req.body)
    if (!body.success) {
      res
        .status(400)
        .json({
          error: {
            code: 'BAD_REQUEST',
            message: 'Campos obrigatórios: sessionId, rating, question, answer',
          },
        })
      return
    }
    const { ragChunks, ...rest } = body.data
    const actorKey = resolveRequestActorKey(req, tenant, rest.sessionId)
    const binding = await getSessionActorBinding(rest.sessionId, tenant)
    if (binding && binding.actorKey !== actorKey) {
      res
        .status(403)
        .json({
          error: { code: 'FORBIDDEN', message: 'sessionId não pertence ao actor autenticado' },
        })
      return
    }

    // Silently discard feedback where the question looks like a data input (PII guard)
    if (looksLikeDataInput(rest.question)) {
      res.status(204).end()
      return
    }

    const id = await createFeedback({
      tenantSlug: tenant,
      ...rest,
      ...(ragChunks ? { ragChunks } : {}),
    })
    res.status(201).json({ id })
  }),
)

// GET /feedback/:tenant — list (requires tenant_editor)
router.get(
  '/',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const query = FeedbackListQuerySchema.safeParse(req.query)
    if (!query.success) {
      res
        .status(400)
        .json({
          error: {
            code: 'BAD_REQUEST',
            message: 'Query inválida. Valores aceites: onlyGaps=true|false, rating=up|down',
          },
        })
      return
    }

    const { onlyGaps, rating } = query.data
    const pagination = resolvePagination(query.data)

    const { items, total } = await listFeedback(
      tenant,
      {
        ...(onlyGaps === 'true' ? { onlyGaps: true } : {}),
        ...(rating === 'up' || rating === 'down' ? { rating } : {}),
      },
      pagination,
    )
    res.json({ tenant, total, page: pagination.page, limit: pagination.limit, items })
  }),
)

// PATCH /feedback/:tenant/:id/gap — marcar como gap de conhecimento (requires knowledge_manager)
router.patch(
  '/:id/gap',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const id = req.params['id'] ?? ''

    const updated = await markFeedbackAsGap(id, tenant)
    if (!updated) {
      res
        .status(404)
        .json({ error: { code: 'NOT_FOUND', message: `Feedback ${id} não encontrado` } })
      return
    }

    // ── Auto-create draft chunk para revisão do knowledge_manager ────────────
    const feedback = await getFeedbackById(id, tenant)
    if (feedback) {
      // ARCHITECTURAL NOTE: We store ONLY the user's question as the gap chunk text.
      // Storing the LLM answer would create stale RAG context if source documents change later.
      // The question serves as a semantic index — when a similar question is asked again,
      // this chunk is retrieved, but the LLM must answer from current source documents.
      const draftText = feedback.question
      // SEC-007: scan for prompt injection before storing as RAG chunk
      const scan = scanContent(draftText)
      if (!scan.safe) {
        logger.warn(
          {
            event: 'feedback.gap.injection_detected',
            tenant,
            feedbackId: id,
            matches: scan.matches,
          },
          'Gap rejeitado por content-scanner — draft não criado',
        )
        res.json({ id, markedAsGap: true, draftCreated: false })
        return
      }
      const embeddingResult = await createEmbedding(draftText)
      if (embeddingResult.ok) {
        // Find the most similar published chunk to record which source this gap is related to.
        // This enables source-linked invalidation: when source X is updated, only gaps
        // with relatedSource=X are removed (LlamaIndex/LangChain parent-doc pattern).
        const topChunks = await findSimilarChunks(embeddingResult.value, tenant, 1)
        const relatedSource = topChunks[0]?.metadata['source'] as string | undefined

        // T1-01: entity-based match (generic, source-agnostic) — allows invalidation from
        // Admin catalog changes (e.g. deactivating a specialty) regardless of which RAG
        // document happens to be textually similar to the gap question.
        const catalog = await getOperationalCatalog(tenant)
        const matchedEntity = matchEntityFromQuestion(feedback.question, catalog)

        const gapTitle =
          feedback.question.length > 80 ? feedback.question.slice(0, 80) + '…' : feedback.question
        await saveManyChunks([
          {
            text: draftText,
            embedding: embeddingResult.value,
            namespace: tenant,
            metadata: {
              source: 'gap-feedback',
              feedbackId: id,
              title: `Gap: ${gapTitle}`,
              uploadedBy: 'sistema',
              ...(relatedSource ? { relatedSource } : {}),
              ...(matchedEntity
                ? {
                    relatedEntityType: matchedEntity.entityType,
                    relatedEntityId: matchedEntity.entityId,
                  }
                : {}),
            },
            status: 'draft',
          },
        ])
        logger.info(
          {
            event: 'feedback.gap.draft_created',
            tenant,
            feedbackId: id,
            relatedSource,
            matchedEntity,
          },
          'Draft chunk criado a partir de gap',
        )
      } else {
        logger.warn(
          {
            event: 'feedback.gap.embed_fail',
            tenant,
            feedbackId: id,
            error: embeddingResult.error.message,
          },
          'Falha ao embeddar gap — draft não criado',
        )
      }
    }
    // ─────────────────────────────────────────────────────────────────────────

    res.json({ id, markedAsGap: true })
  }),
)

export { router as feedbackRouter }
