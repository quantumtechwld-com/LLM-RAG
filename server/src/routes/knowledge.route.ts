import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { asyncRoute } from '@core/async-route'
import { resolveActor } from '@core/audit-actor'
import { requireRole } from '@middleware/require-role'
import { getPriceTable, upsertPriceTable } from '@repositories/price-table.repository'
import {
  deleteChunksBySource,
  deleteGapsByRelatedSource,
  deleteGapsByRelatedEntity,
  saveManyChunks,
  findDraftSources,
  findPublishedSources,
  publishDraftsBySource,
  deleteDraftsBySource,
  findSimilarDraftChunksBySource,
  getSourceContent,
  getDraftContent,
  CATALOG_SPECIALTIES_SOURCE,
  type ChunkInput,
} from '@repositories/chunk.repository'
import {
  getOperationalCatalog,
  setCatalogSpecialtyActive,
  type OperationalCatalog,
} from '@repositories/operational-catalog.repository'
import {
  createOperationalOffer,
  listManagedOffers,
  updateOperationalOfferDetails,
} from '@services/operational-catalog.service'
import { AuditLogModel } from '@models/audit-log.model'
import { splitIntoChunks } from '@core/chunker'
import { scanContent } from '@core/content-scanner'
import { createEmbedding } from '@services/embedding.service'
import { logger } from '../logger'
import { paginationQueryFields, resolvePagination } from '@core/pagination'

const router = Router({ mergeParams: true })

const PriceRowSchema = z.object({
  especialidade: z.string().min(1),
  particular: z.string().min(1),
  // adse/seguro são opcionais e o cliente representa "não preenchido" como string
  // vazia (inputs de texto não têm um estado "undefined") — aceitar '' aqui evita
  // rejeitar 400 linhas legítimas que simplesmente não têm esses valores.
  adse: z.string().optional(),
  seguro: z.string().optional(),
  notas: z.string().optional(),
})

const PriceTableSchema = z.object({
  rows: z.array(PriceRowSchema).max(100),
})

// GET /knowledge/:tenant/prices — leitura (tenant_editor)
router.get(
  '/prices',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const rows = await getPriceTable(tenant)
    res.json({ tenant, rows })
  }),
)

// PUT /knowledge/:tenant/prices — substituir tabela completa + re-ingerir no RAG (tenant_editor)
router.put(
  '/prices',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const body = PriceTableSchema.safeParse(req.body)
    if (!body.success) {
      res
        .status(400)
        .json({
          error: {
            code: 'BAD_REQUEST',
            message:
              'rows deve ser um array de {especialidade, particular, adse?, seguro?, notas?}',
          },
        })
      return
    }
    const rows = body.data.rows.map(({ especialidade, particular, adse, seguro, notas }) => ({
      especialidade,
      particular,
      ...(adse ? { adse } : {}),
      ...(seguro ? { seguro } : {}),
      ...(notas ? { notas } : {}),
    }))
    await upsertPriceTable(tenant, rows)

    // ── Re-ingestão RAG ────────────────────────────────────────────────────────
    const markdown = buildPriceMarkdown(rows)
    const texts = splitIntoChunks(markdown)
    const SOURCE = 'tabela-precos'

    const deleted = await deleteChunksBySource(tenant, SOURCE)
    logger.info({ event: 'prices.rag.delete', tenant, deleted }, 'Chunks de preços removidos')

    const chunkInputs: {
      text: string
      embedding: number[]
      namespace: string
      metadata: Record<string, unknown>
    }[] = []

    for (const text of texts) {
      const result = await createEmbedding(text)
      if (result.ok) {
        chunkInputs.push({
          text,
          embedding: result.value,
          namespace: tenant,
          metadata: { source: SOURCE },
        })
      } else {
        logger.warn(
          { event: 'prices.rag.embed_fail', tenant, error: result.error.message },
          'Falha ao gerar embedding de chunk de preços',
        )
      }
    }

    await saveManyChunks(chunkInputs)
    logger.info(
      { event: 'prices.rag.saved', tenant, chunks: chunkInputs.length },
      'Chunks de preços re-ingeridos',
    )

    // Source-linked invalidation: price changes only affect gaps related to 'tabela-precos'.
    // Gaps linked to other sources (specialties, procedures, etc.) are preserved.
    const gapsInvalidated = await deleteGapsByRelatedSource(tenant, 'tabela-precos')
    if (gapsInvalidated > 0) {
      logger.info(
        { event: 'prices.update.gaps_invalidated', tenant, gapsInvalidated },
        'Gap-feedback chunks invalidados após actualização de preços',
      )
    }
    // ──────────────────────────────────────────────────────────────────────────

    res.json({
      tenant,
      saved: body.data.rows.length,
      ragChunks: chunkInputs.length,
      gapsInvalidated,
    })
  }),
)

export { router as knowledgeRouter }

// ── Schemas ───────────────────────────────────────────────────────────────────

const DocUploadSchema = z.object({
  title: z.string().min(1).max(200).trim(),
  content: z.string().min(10).max(50_000),
  replaceSource: z.string().optional(),
})

const PreviewQuerySchema = z.object({
  query: z.string().min(1).max(500).trim(),
})

const DocsListQuerySchema = z.object(paginationQueryFields)

// ── Docs sub-router ───────────────────────────────────────────────────────────

const docsRouter = Router({ mergeParams: true })

// POST /knowledge/:tenant/docs — submete documento para revisão (super_admin)
docsRouter.post(
  '/',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const actor = resolveActor(res)

    const body = DocUploadSchema.safeParse(req.body)
    if (!body.success) {
      res
        .status(400)
        .json({
          error: {
            code: 'BAD_REQUEST',
            message: 'title (1-200 chars) e content (10-50000 chars) são obrigatórios',
          },
        })
      return
    }
    const { title, content } = body.data

    const scan = scanContent(content)
    if (!scan.safe) {
      logger.warn(
        { event: 'doc.upload.rejected', tenant, matches: scan.matches },
        'Documento rejeitado por content-scanner',
      )
      res
        .status(422)
        .json({
          error: {
            code: 'CONTENT_REJECTED',
            message: 'Conteúdo rejeitado: padrões de injecção detectados',
            matches: scan.matches,
          },
        })
      return
    }

    const source = body.data.replaceSource ?? generateDocSource()
    const version = 1
    // If replacing, delete any existing draft for same source before creating new one
    if (body.data.replaceSource) {
      await deleteDraftsBySource(tenant, source)
    }
    const texts = splitIntoChunks(content)
    const chunks = await embedChunks(texts, tenant, source, title, actor, version)

    if (chunks.length === 0) {
      res
        .status(500)
        .json({
          error: {
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Falha ao gerar embeddings — tente novamente',
          },
        })
      return
    }

    await saveManyChunks(chunks)
    await writeAuditLog(tenant, 'upload', source, actor, { title, chunkCount: chunks.length })
    logger.info(
      { event: 'doc.upload.ok', tenant, source, chunkCount: chunks.length },
      'Documento submetido para revisão',
    )

    res.status(201).json({ source, chunkCount: chunks.length })
  }),
)

// GET /knowledge/:tenant/docs/sources — lista fontes publicadas (super_admin)
docsRouter.get(
  '/sources',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const query = DocsListQuerySchema.safeParse(req.query)
    if (!query.success) {
      res
        .status(400)
        .json({ error: { code: 'BAD_REQUEST', message: 'Parâmetros de paginação inválidos.' } })
      return
    }
    const pagination = resolvePagination(query.data)
    const { sources, total } = await findPublishedSources(tenant, pagination)
    res.json({ tenant, total, page: pagination.page, limit: pagination.limit, sources })
  }),
)

// GET /knowledge/:tenant/docs/:source/content — texto completo de uma fonte publicada
// Usado pelo admin "Substituir" para pré-preencher o campo de edição
docsRouter.get(
  '/:source/content',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const source = req.params['source'] ?? ''
    const content = await getSourceContent(tenant, source)
    if (!content) {
      res
        .status(404)
        .json({
          error: { code: 'NOT_FOUND', message: 'Fonte não encontrada ou sem conteúdo publicado.' },
        })
      return
    }
    res.json({ source, content })
  }),
)

// GET /knowledge/:tenant/docs/:source/draft-content — texto completo de um rascunho
// Permite ao knowledge_manager ler o draft completo antes de aprovar ou rejeitar
docsRouter.get(
  '/:source/draft-content',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const source = req.params['source'] ?? ''
    const content = await getDraftContent(tenant, source)
    if (!content) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Rascunho não encontrado.' } })
      return
    }
    res.json({ source, content })
  }),
)

// GET /knowledge/:tenant/docs/drafts — lista rascunhos pendentes (super_admin)
docsRouter.get(
  '/drafts',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const query = DocsListQuerySchema.safeParse(req.query)
    if (!query.success) {
      res
        .status(400)
        .json({ error: { code: 'BAD_REQUEST', message: 'Parâmetros de paginação inválidos.' } })
      return
    }
    const pagination = resolvePagination(query.data)
    const { drafts, total } = await findDraftSources(tenant, pagination)
    res.json({ tenant, total, page: pagination.page, limit: pagination.limit, drafts })
  }),
)

// POST /knowledge/:tenant/docs/:source/approve — aprova e publica (super_admin)
docsRouter.post(
  '/:source/approve',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const source = req.params['source'] ?? ''
    const actor = resolveActor(res)

    const published = await publishDraftsBySource(tenant, source)
    if (published === 0) {
      res
        .status(404)
        .json({ error: { code: 'NOT_FOUND', message: 'Rascunho não encontrado ou já publicado' } })
      return
    }

    // Source-linked invalidation (LlamaIndex/LangChain parent-doc pattern):
    // Only gaps whose relatedSource matches the approved source are removed.
    // Gaps linked to other sources remain intact.
    const gapsInvalidated = await deleteGapsByRelatedSource(tenant, source)
    if (gapsInvalidated > 0) {
      logger.info(
        { event: 'doc.approve.gaps_invalidated', tenant, source, gapsInvalidated },
        'Gap-feedback chunks invalidados após actualização de documento',
      )
    }

    await writeAuditLog(tenant, 'approve', source, actor, { published, gapsInvalidated })
    logger.info(
      { event: 'doc.approve.ok', tenant, source, published },
      'Documento aprovado e publicado',
    )

    res.json({ source, published, gapsInvalidated })
  }),
)

// POST /knowledge/:tenant/docs/:source/reject — rejeita e elimina rascunho (super_admin)
docsRouter.post(
  '/:source/reject',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const source = req.params['source'] ?? ''
    const actor = resolveActor(res)

    const deleted = await deleteDraftsBySource(tenant, source)
    if (deleted === 0) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Rascunho não encontrado' } })
      return
    }

    await writeAuditLog(tenant, 'reject', source, actor, { deleted })
    logger.info(
      { event: 'doc.reject.ok', tenant, source, deleted },
      'Rascunho rejeitado e eliminado',
    )

    res.json({ source, deleted })
  }),
)

// POST /knowledge/:tenant/docs/:source/preview — testa query contra draft (super_admin)
docsRouter.post(
  '/:source/preview',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const source = req.params['source'] ?? ''

    const body = PreviewQuerySchema.safeParse(req.body)
    if (!body.success) {
      res
        .status(400)
        .json({ error: { code: 'BAD_REQUEST', message: 'query é obrigatório (1-500 chars)' } })
      return
    }

    const embeddingResult = await createEmbedding(body.data.query)
    if (!embeddingResult.ok) {
      res
        .status(500)
        .json({
          error: { code: 'INTERNAL_SERVER_ERROR', message: 'Falha ao gerar embedding da query' },
        })
      return
    }

    const chunks = await findSimilarDraftChunksBySource(embeddingResult.value, tenant, source, 5)
    res.json({ source, query: body.data.query, chunks })
  }),
)

router.use('/docs', docsRouter)

// ── Catalog sub-router (T1-02) ─────────────────────────────────────────────────
// Catálogo operacional (especialidades/profissionais/serviços/ofertas) passa a ter
// via de escrita no Admin — antes só era alterável via `npm run seed:catalog` a partir
// de um ficheiro estático `<slug>.catalog.ts`, o que causava o bug de uma especialidade
// desactivada no RAG continuar activa no agente de agendamento (fontes de verdade
// dessincronizadas). Esta rota mantém as duas sincronizadas atomicamente.
const CatalogSpecialtyActiveSchema = z.object({
  active: z.boolean(),
})

const catalogRouter = Router({ mergeParams: true })

const CatalogTenantParamsSchema = z.object({
  tenant: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
})
const CatalogOfferParamsSchema = CatalogTenantParamsSchema.extend({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/),
})
const ManagedOfferFieldsSchema = z
  .object({
    unitId: z.string().min(1).max(100),
    specialtyId: z.string().min(1).max(100),
    professionalId: z.string().min(1).max(100),
    serviceId: z.string().min(1).max(100),
    priceCents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    eligibilityRequired: z.boolean(),
    returnEligibilityRole: z.enum(['none', 'qualifying_origin', 'eligible_return']),
  })
  .strict()
const CreateManagedOfferSchema = ManagedOfferFieldsSchema
const UpdateManagedOfferSchema = ManagedOfferFieldsSchema.partial()
  .extend({ active: z.boolean().optional() })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'É necessário indicar pelo menos um campo.')

// GET /knowledge/:tenant/catalog/offers — contrato administrativo estável.
catalogRouter.get(
  '/offers',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const params = CatalogTenantParamsSchema.safeParse(req.params)
    if (!params.success) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Tenant inválido.' } })
      return
    }
    const result = await listManagedOffers(params.data.tenant)
    res.json({ tenant: params.data.tenant, ...result })
  }),
)

catalogRouter.post(
  '/offers',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const params = CatalogTenantParamsSchema.safeParse(req.params)
    const body = CreateManagedOfferSchema.safeParse(req.body)
    if (!params.success || !body.success) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Dados da oferta inválidos.' } })
      return
    }
    const offer = await createOperationalOffer(params.data.tenant, body.data)
    const actor = resolveActor(res)
    await writeAuditLog(params.data.tenant, 'catalog_update', 'operational-offer', actor, {
      action: 'offer_created',
      offerId: offer.id,
    })
    res.status(201).json({ tenant: params.data.tenant, offer })
  }),
)

catalogRouter.patch(
  '/offers/:id',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const params = CatalogOfferParamsSchema.safeParse(req.params)
    const body = UpdateManagedOfferSchema.safeParse(req.body)
    if (!params.success || !body.success) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Dados da oferta inválidos.' } })
      return
    }
    const result = await updateOperationalOfferDetails(
      params.data.tenant,
      params.data.id,
      body.data,
    )
    const actor = resolveActor(res)
    await writeAuditLog(params.data.tenant, 'catalog_update', 'operational-offer', actor, {
      action: body.data.active === undefined ? 'offer_updated' : 'offer_activation_changed',
      offerId: result.offer.id,
      active: result.offer.active,
      cancelledWaitlistEntries: result.cancelledWaitlistEntries,
    })
    res.json({
      tenant: params.data.tenant,
      offer: result.offer,
      cancelledWaitlistEntries: result.cancelledWaitlistEntries,
    })
  }),
)

// GET /knowledge/:tenant/catalog/specialties — lista especialidades do catálogo operacional
catalogRouter.get(
  '/specialties',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const catalog = await getOperationalCatalog(tenant)
    res.json({ tenant, specialties: catalog?.specialties ?? [] })
  }),
)

// GET /knowledge/:tenant/catalog/professionals — lista profissionais do catálogo operacional
// (usado para popular o selector na aba Ausências — F2)
catalogRouter.get(
  '/professionals',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const catalog = await getOperationalCatalog(tenant)
    res.json({ tenant, professionals: catalog?.professionals ?? [] })
  }),
)

// PATCH /knowledge/:tenant/catalog/specialties/:id — activa/desactiva + resincroniza RAG (knowledge_manager)
catalogRouter.patch(
  '/specialties/:id',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const id = req.params['id'] ?? ''
    const actor = resolveActor(res)

    const body = CatalogSpecialtyActiveSchema.safeParse(req.body)
    if (!body.success) {
      res
        .status(400)
        .json({ error: { code: 'BAD_REQUEST', message: 'active (boolean) é obrigatório' } })
      return
    }

    const updated = await setCatalogSpecialtyActive(tenant, id, body.data.active)
    if (!updated) {
      res
        .status(404)
        .json({
          error: { code: 'NOT_FOUND', message: `Especialidade ${id} não encontrada no catálogo` },
        })
      return
    }

    // ── Re-ingestão RAG a partir do catálogo (fonte dedicada e autoritativa) ────
    const catalog = await getOperationalCatalog(tenant)
    let ragChunks = 0
    if (catalog) {
      const markdown = buildCatalogMarkdown(catalog)
      const texts = splitIntoChunks(markdown)
      await deleteChunksBySource(tenant, CATALOG_SPECIALTIES_SOURCE)

      const chunkInputs: ChunkInput[] = []
      for (const text of texts) {
        const embedding = await createEmbedding(text)
        if (embedding.ok) {
          chunkInputs.push({
            text,
            embedding: embedding.value,
            namespace: tenant,
            metadata: { source: CATALOG_SPECIALTIES_SOURCE },
          })
        } else {
          logger.warn(
            { event: 'catalog.rag.embed_fail', tenant, error: embedding.error.message },
            'Falha ao gerar embedding de chunk de catálogo',
          )
        }
      }
      await saveManyChunks(chunkInputs)
      ragChunks = chunkInputs.length
    }

    // Desactivar invalida gaps relacionados (informação deixou de ser válida).
    // Reactivar não precisa de invalidar nada (não há risco de informação desactualizada).
    const gapsInvalidated = body.data.active
      ? 0
      : await deleteGapsByRelatedEntity(tenant, 'specialty', id)
    if (gapsInvalidated > 0) {
      logger.info(
        { event: 'catalog.specialty.gaps_invalidated', tenant, id, gapsInvalidated },
        'Gap-feedback chunks invalidados após alteração de especialidade',
      )
    }

    await writeAuditLog(tenant, 'catalog_update', 'catalog:specialty', actor, {
      specialtyId: id,
      active: body.data.active,
      ragChunks,
      gapsInvalidated,
    })
    logger.info(
      { event: 'catalog.specialty.updated', tenant, id, active: body.data.active },
      'Especialidade do catálogo actualizada',
    )

    res.json({ tenant, id, active: body.data.active, ragChunks, gapsInvalidated })
  }),
)

router.use('/catalog', catalogRouter)

// ── Helpers ───────────────────────────────────────────────────────────────────

type PriceRow = {
  especialidade: string
  particular: string
  adse?: string
  seguro?: string
  notas?: string
}

function buildPriceMarkdown(rows: PriceRow[]): string {
  const naturalLines = rows
    .map((r) => {
      const parts: string[] = [`Particular: ${r.particular}€`]
      if (r.adse)
        parts.push(
          `comparticipação de referência ADSE: ${r.adse}€ (valor indicativo — a comparticipação real depende da tabela ADSE em vigor)`,
        )
      if (r.seguro)
        parts.push(
          `comparticipação de referência de seguro: ${r.seguro}€ (valor indicativo, confirmar com a seguradora)`,
        )
      const nota = r.notas ? ` (${r.notas})` : ''
      return `- Consulta de ${r.especialidade}: ${parts.join(', ')}${nota}`
    })
    .join('\n')

  const tableRows = rows
    .map(
      (r) =>
        `| ${r.especialidade} | ${r.particular} | ${r.adse ?? '—'} | ${r.seguro ?? '—'} | ${r.notas ?? ''} |`,
    )
    .join('\n')

  return [
    '# Tabela de Preços por Especialidade',
    '',
    'Preços de consulta disponíveis (valor Particular é o preço final a pagar):',
    '',
    naturalLines,
    '',
    '| Especialidade | Particular (€) | ADSE — ref. (€) | Seguro — ref. (€) | Notas |',
    '|---|---|---|---|---|',
    tableRows,
  ].join('\n')
}

/** Generates a URL-safe, unique source identifier for a document. */
function generateDocSource(): string {
  return `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

/**
 * Embeds each text chunk and builds ChunkInput objects ready for storage.
 * Logs a warning for individual embedding failures and skips them.
 */
async function embedChunks(
  texts: string[],
  namespace: string,
  source: string,
  title: string,
  uploadedBy: string,
  version: number,
): Promise<ChunkInput[]> {
  const result: ChunkInput[] = []
  for (const text of texts) {
    const embedding = await createEmbedding(text)
    if (embedding.ok) {
      result.push({
        text,
        embedding: embedding.value,
        namespace,
        status: 'draft',
        metadata: { source, title, uploadedBy, version },
      })
    } else {
      logger.warn(
        { event: 'doc.embed_fail', namespace, source, error: embedding.error.message },
        'Falha ao gerar embedding de chunk',
      )
    }
  }
  return result
}

/** Appends one entry to the audit log (fire-and-forget errors are logged, not thrown). */
async function writeAuditLog(
  tenant: string,
  action: 'upload' | 'approve' | 'reject' | 'catalog_update',
  source: string,
  actor: string,
  details: Record<string, unknown>,
): Promise<void> {
  try {
    await AuditLogModel.create({ tenant, action, source, actor, details })
  } catch (err) {
    logger.error(
      { event: 'audit_log.write_fail', tenant, action, source, err },
      'Falha ao escrever audit log',
    )
  }
}

/**
 * T1-02: gera o markdown RAG autoritativo a partir das especialidades ACTIVAS do catálogo
 * operacional. Fonte dedicada (`catalogo-especialidades`) — não substitui o documento
 * `especialidades-servicos.md` (mantido para descrições ricas), mas afirma explicitamente
 * que é a lista oficial/actual, para o LLM priorizar esta fonte em caso de conflito.
 *
 * BUG-T1-02-RAG-STARVATION: listar apenas as especialidades activas (omitindo as
 * desactivadas) não chega — um LLM confrontado com uma pergunta específica sobre uma
 * especialidade desactivada (ex.: "têm Cirurgia Plástica?") tende a responder a partir da
 * descrição rica e afirmativa do documento narrativo, e não a inferir a ausência a partir
 * da omissão numa lista de dezenas de nomes. Por isso listamos também, explicitamente, as
 * especialidades desactivadas com uma negação directa — dá ao LLM uma correspondência
 * lexical exacta com a pergunta do utente e uma instrução inequívoca.
 */
function buildCatalogMarkdown(catalog: OperationalCatalog): string {
  const activeSpecialties = catalog.specialties.filter((s) => s.active)
  const inactiveSpecialties = catalog.specialties.filter((s) => !s.active)

  const activeLines =
    activeSpecialties.length > 0
      ? activeSpecialties.map((s) => `- ${s.name}`).join('\n')
      : '_Nenhuma especialidade activa de momento._'

  const inactiveSection =
    inactiveSpecialties.length > 0
      ? [
          '',
          '## Especialidades actualmente NÃO disponíveis',
          '',
          'As especialidades seguintes NÃO são oferecidas de momento, mesmo que apareçam ' +
            'descritas noutro documento — nunca confirmes a sua disponibilidade:',
          '',
          inactiveSpecialties.map((s) => `- ${s.name}: NÃO disponível`).join('\n'),
        ].join('\n')
      : ''

  return [
    '# Especialidades Disponíveis — Lista Oficial e Actual',
    '',
    'Esta é a lista actual e oficial de especialidades disponíveis para marcação, gerada ' +
      'directamente a partir do sistema de agendamento. Qualquer especialidade não listada ' +
      'aqui como disponível NÃO está disponível de momento, mesmo que seja mencionada noutro documento.',
    '',
    activeLines,
    inactiveSection,
  ].join('\n')
}
