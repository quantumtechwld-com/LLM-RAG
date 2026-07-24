/**
 * BUG-T1-02-RAG-STARVATION — camada determinística (2026-07-20).
 *
 * Contexto: desactivar uma entidade do Catálogo Operacional (Admin) não a remove dos
 * documentos narrativos RAG (ex.: `especialidades-servicos.md`), que continuam a descrevê-la
 * em prosa afirmativa e detalhada. A camada anterior (injectar sempre o chunk oficial
 * `catalogo-especialidades`, listando explicitamente "X: NÃO disponível") reduz mas NÃO
 * elimina o risco: o LLM continua a receber, no mesmo contexto, uma afirmação detalhada
 * (narrativa) e uma negação (catálogo) sobre a mesma entidade — dar prioridade correcta à
 * negação depende do instruction-following do modelo, é probabilístico, não uma garantia.
 *
 * Esta camada remove a contradição da ORIGEM: qualquer chunk RAG (que não seja o próprio
 * chunk oficial do catálogo) que mencione pelo nome uma entidade desactivada é excluído
 * do contexto ANTES de chegar ao prompt do LLM. Determinístico e testável — não depende de o
 * modelo "escolher bem" entre duas fontes conflituantes.
 *
 * Engine-genérico: o catálogo operacional (`OperationalCatalogData`) não é específico de
 * clínicas — `units`/`specialties`/`services` são apenas o contrato de dados do motor, usado
 * por qualquer tenant, seja qual for o negócio. Por isso `getInactiveCatalogEntityNames`
 * cobre as três listas de forma uniforme, em vez de assumir vocabulário médico — se um
 * tenant futuro desactivar uma unidade (ex.: encerrar uma loja) ou um serviço, a mesma
 * protecção aplica-se automaticamente, sem qualquer alteração de código.
 */
import { normalizeCatalogText } from '@utils/catalog-text-matcher'
import { getOperationalCatalog } from '@repositories/operational-catalog.repository'
import { CATALOG_SPECIALTIES_SOURCE } from '@repositories/chunk.repository'

export interface RedactableChunk {
  text: string
  source?: string
}

/**
 * Devolve os nomes das especialidades desactivadas no catálogo operacional do tenant.
 * `null`/catálogo inexistente → sem especialidades a redigir (fail-open para não quebrar
 * tenants sem catálogo operacional configurado, ex. FAQ-only).
 *
 * Mantida para compatibilidade e para testes que cobrem especificamente especialidades —
 * ver `getInactiveCatalogEntityNames` para a versão genérica (units + specialties + services)
 * usada em `chat.route.ts`.
 */
export async function getInactiveSpecialtyNames(tenantSlug: string): Promise<string[]> {
  const catalog = await getOperationalCatalog(tenantSlug)
  if (!catalog) return []
  return catalog.specialties
    .filter((specialty) => !specialty.active)
    .map((specialty) => specialty.name)
}

/**
 * Versão engine-genérica de `getInactiveSpecialtyNames`: devolve os nomes de TODAS as
 * entidades desactivadas no catálogo operacional — unidades, especialidades e serviços —
 * combinados numa única lista. Usada pelo redactor de chunks RAG para que a protecção
 * determinística cubra qualquer tipo de entidade que um tenant (de qualquer negócio) possa
 * vir a desactivar, não apenas "especialidades" no sentido médico.
 */
export async function getInactiveCatalogEntityNames(tenantSlug: string): Promise<string[]> {
  const catalog = await getOperationalCatalog(tenantSlug)
  if (!catalog) return []
  return [
    ...catalog.units.filter((unit) => !unit.active).map((unit) => unit.name),
    ...catalog.specialties
      .filter((specialty) => !specialty.active)
      .map((specialty) => specialty.name),
    ...catalog.services.filter((service) => !service.active).map((service) => service.name),
  ]
}

/**
 * Filtra chunks RAG que mencionem (pelo nome) uma especialidade desactivada — excepto o
 * próprio chunk oficial do catálogo (`CATALOG_SPECIALTIES_SOURCE`), que é a fonte de negação
 * e nunca deve ser removido por este filtro.
 */
export function redactInactiveSpecialtyChunks<T extends RedactableChunk>(
  chunks: readonly T[],
  inactiveSpecialtyNames: readonly string[],
): T[] {
  if (inactiveSpecialtyNames.length === 0) return [...chunks]

  const normalizedInactiveNames = inactiveSpecialtyNames
    .map((name) => normalizeCatalogText(name))
    .filter(Boolean)
  if (normalizedInactiveNames.length === 0) return [...chunks]

  return chunks.filter((chunk) => {
    if (chunk.source === CATALOG_SPECIALTIES_SOURCE) return true
    const normalizedText = normalizeCatalogText(chunk.text)
    return !normalizedInactiveNames.some((name) => normalizedText.includes(name))
  })
}
