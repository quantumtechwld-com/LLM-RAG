/**
 * context-assembly.service.ts — Canal-agnóstico
 *
 * Executa os 7 passos de preparação de contexto RAG que devem ser
 * idênticos para todos os canais (Web Chat, WhatsApp, etc.):
 *  1. Scan de prompt injection na mensagem do utilizador
 *  2. Busca RAG por similaridade vectorial
 *  3. Redacção de chunks de especialidades inactivas (catalogo-guardrail)
 *  4. Remoção de chunks com € conflituantes (price-context-conflation fix)
 *  5. Scan SEC-018 no contexto RAG antes de passar ao LLM
 *  6. Injecção determinística de catalogo-especialidades
 *  7. Injecção determinística de tabela-precos
 *
 * Cada canal trata o `injectionDetected: true` à sua maneira (HTTP 422
 * no Web Chat, mensagem de erro via Twilio no WhatsApp).
 */

import { scanContent } from '@core/content-scanner'
import { query as ragQuery } from '@services/rag.service'
import { getInactiveCatalogEntityNames, redactInactiveSpecialtyChunks } from '@core/catalog-guard'
import {
  findPublishedChunksBySource,
  CATALOG_SPECIALTIES_SOURCE,
} from '@repositories/chunk.repository'
import { logger } from '../logger'
import type { TenantConfig } from '@shared/types'

const PRICE_INTENT_REGEX = /pre[çc]o|valor|quanto custa/i
const CONSULTATION_WORD_REGEX = /consulta|sess[aã]o|avalia[cç][aã]o/i
const EURO_VALUE_REGEX = /€/

export interface ContextAssembly {
  context: string
  ragSources: string[]
  injectionDetected: boolean
}

interface RagAssembly {
  context: string
  ragSources: string[]
}

const emptyAssembly = (injectionDetected = false): ContextAssembly => ({
  context: '',
  ragSources: [],
  injectionDetected,
})

// Passos 2-5: busca RAG + filtragem + scan SEC-018
async function resolveRagAssembly(
  userMessage: string,
  tenantSlug: string,
  config: TenantConfig,
): Promise<RagAssembly> {
  const ragResult = await ragQuery(
    userMessage,
    config.rag.namespace,
    config.rag.topK,
    config.rag.minScore,
  )
  if (!ragResult.ok || ragResult.value.chunks.length === 0) return { context: '', ragSources: [] }

  const inactiveEntityNames = await getInactiveCatalogEntityNames(tenantSlug)
  let chunks = redactInactiveSpecialtyChunks(ragResult.value.chunks, inactiveEntityNames)

  const isConsultationPrice =
    PRICE_INTENT_REGEX.test(userMessage) && CONSULTATION_WORD_REGEX.test(userMessage)
  if (config.rag.priceSource && isConsultationPrice) {
    chunks = chunks.filter(
      (c) => c.source === config.rag.priceSource || !EURO_VALUE_REGEX.test(c.text),
    )
  }

  if (chunks.length === 0) return { context: '', ragSources: [] }

  const rawContext = chunks
    .map((c, i) => `[${i + 1}] (Fonte: ${c.source ?? 'desconhecida'})\n${c.text}`)
    .join('\n\n')

  if (!scanContent(rawContext).safe) {
    logger.error({ event: 'context.injection.rag', tenantSlug }, 'Contexto RAG rejeitado (SEC-018)')
    return { context: '', ragSources: [] }
  }

  const ragSources = [
    ...new Set(chunks.map((c) => c.source).filter((s): s is string => typeof s === 'string')),
  ]
  return { context: rawContext, ragSources }
}

async function injectChunkSource(
  base: RagAssembly,
  namespace: string,
  source: string,
): Promise<RagAssembly> {
  if (base.ragSources.includes(source)) return base
  const chunks = await findPublishedChunksBySource(namespace, source)
  if (chunks.length === 0 || !scanContent(chunks.join('\n\n')).safe) return base
  const offset = base.context ? base.context.split('\n\n').length : 0
  const numbered = chunks
    .map((text, i) => `[${offset + i + 1}] (Fonte: ${source})\n${text}`)
    .join('\n\n')
  return {
    context: base.context ? `${numbered}\n\n${base.context}` : numbered,
    ragSources: [...base.ragSources, source],
  }
}

export async function assembleContext(
  userMessage: string,
  tenantSlug: string,
  config: TenantConfig,
): Promise<ContextAssembly> {
  // 1 — scan de prompt injection na mensagem do utilizador
  const msgScan = scanContent(userMessage)
  if (!msgScan.safe) {
    logger.warn(
      { event: 'context.injection.user_message', tenantSlug, matches: msgScan.matches },
      'Prompt injection detectado na mensagem do utilizador',
    )
    return emptyAssembly(true)
  }

  // 2 — busca RAG com passos 3-5 encapsulados
  let assembly: RagAssembly = { context: '', ragSources: [] }
  try {
    assembly = await resolveRagAssembly(userMessage, tenantSlug, config)
  } catch (ragErr) {
    logger.warn(
      { event: 'context.rag.error', tenantSlug, err: ragErr },
      'RAG falhou — a prosseguir sem contexto RAG',
    )
  }

  // 6 — injectar catalogo-especialidades deterministicamente
  assembly = await injectChunkSource(assembly, config.rag.namespace, CATALOG_SPECIALTIES_SOURCE)

  // 7 — injectar tabela-precos deterministicamente
  if (config.rag.priceSource && PRICE_INTENT_REGEX.test(userMessage)) {
    assembly = await injectChunkSource(assembly, config.rag.namespace, config.rag.priceSource)
  }

  return { context: assembly.context, ragSources: assembly.ragSources, injectionDetected: false }
}
