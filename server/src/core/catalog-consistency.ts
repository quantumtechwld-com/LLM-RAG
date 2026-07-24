/**
 * Auditoria de consistência do catálogo operacional vs. documentos RAG — engine-genérica.
 *
 * Contexto: este projecto tem historicamente várias "fontes de verdade" divergentes para o
 * mesmo conceito (catálogo operacional em Mongo, ficheiros `.catalog.ts` de seed, documentos
 * narrativos `.md`, tabela de preços) — a classe de bug BUG-T1-02-RAG-STARVATION
 * ("especialidade desactivada continua a ser afirmada pelo chat") é apenas UM sintoma
 * concreto desse padrão. Este módulo generaliza a detecção para qualquer tipo de entidade
 * do catálogo (unidade, especialidade, serviço) e qualquer tenant, sem assumir vocabulário
 * de um sector específico — o motor não sabe (nem precisa de saber) se o tenant é uma
 * clínica, um salão ou uma loja.
 *
 * Puro e testável: não faz I/O — quem chama (script CLI ou testes) é responsável por obter o
 * catálogo e os chunks e passar cá para dentro.
 */
import { normalizeCatalogText } from '@utils/catalog-text-matcher'
import { CATALOG_SPECIALTIES_SOURCE } from '@repositories/chunk.repository'
import type { OperationalCatalogData } from '@repositories/operational-catalog.repository'

export type CatalogEntityKind = 'unit' | 'specialty' | 'service'

export interface CatalogEntity {
  kind: CatalogEntityKind
  id: string
  name: string
  active: boolean
}

export interface ConsistencyChunk {
  text: string
  source?: string
}

export type ConsistencySeverity = 'critical' | 'medium'

export interface ConsistencyFinding {
  severity: ConsistencySeverity
  kind: CatalogEntityKind
  id: string
  name: string
  message: string
  sources: string[]
}

/**
 * Achata `units` + `specialties` + `services` numa única lista de entidades homogéneas.
 * As três listas partilham a mesma forma (`{ id, name, active }`) no contrato do motor —
 * por isso são tratadas de forma idêntica, sem lógica por tipo.
 */
export function listCatalogEntities(catalog: OperationalCatalogData): CatalogEntity[] {
  return [
    ...catalog.units.map((unit) => ({
      kind: 'unit' as const,
      id: unit.id,
      name: unit.name,
      active: unit.active,
    })),
    ...catalog.specialties.map((specialty) => ({
      kind: 'specialty' as const,
      id: specialty.id,
      name: specialty.name,
      active: specialty.active,
    })),
    ...catalog.services.map((service) => ({
      kind: 'service' as const,
      id: service.id,
      name: service.name,
      active: service.active,
    })),
  ]
}

/**
 * CRÍTICO (dívida de dados, não necessariamente um bug ao vivo) — uma entidade marcada como
 * inactiva no catálogo ainda é mencionada por nome, em prosa afirmativa, num chunk RAG
 * publicado fora da fonte oficial (`catalogo-especialidades`).
 *
 * IMPORTANTE: `catalog-guard.ts` (`getInactiveCatalogEntityNames` +
 * `redactInactiveSpecialtyChunks`) já cobre, em runtime, exactamente esta condição para os 3
 * tipos de entidade (unidade/especialidade/serviço) — cada chunk aqui reportado é filtrado do
 * contexto do LLM em cada pedido de chat, antes deste finding sequer existir. Por isso esta
 * severidade não indica uma fuga a chegar ao utilizador; indica um chunk obsoleto em REPOUSO
 * na base de dados, que devia ser limpo/reingerido (ver `deleteChunksBySource` +
 * `ingest-docs.ts`) para reduzir dívida de dados — não é uma emergência de segurança.
 */
export function findInactiveEntityLeaks(
  entities: readonly CatalogEntity[],
  chunks: readonly ConsistencyChunk[],
  officialSource: string = CATALOG_SPECIALTIES_SOURCE,
): ConsistencyFinding[] {
  const inactiveEntities = entities.filter((entity) => !entity.active)
  if (inactiveEntities.length === 0) return []

  const findings: ConsistencyFinding[] = []
  for (const entity of inactiveEntities) {
    const normalizedName = normalizeCatalogText(entity.name)
    if (!normalizedName) continue

    const leakingSources = chunks
      .filter((chunk) => chunk.source !== officialSource)
      .filter((chunk) => normalizeCatalogText(chunk.text).includes(normalizedName))
      .map((chunk) => chunk.source ?? '(fonte desconhecida)')

    if (leakingSources.length > 0) {
      findings.push({
        severity: 'critical',
        kind: entity.kind,
        id: entity.id,
        name: entity.name,
        message:
          `"${entity.name}" está inactivo(a) no catálogo e ainda é mencionado(a) em prosa ` +
          `afirmativa em ${leakingSources.length} chunk(s) RAG obsoleto(s) fora da fonte ` +
          'oficial. Já protegido em runtime por catalog-guard.ts (não deve chegar ao LLM) — ' +
          'acção recomendada: limpar/reingerir a fonte para reduzir dívida de dados.',
        sources: [...new Set(leakingSources)],
      })
    }
  }
  return findings
}

/**
 * MÉDIO — entidade activa no catálogo mas nunca mencionada em nenhum chunk publicado.
 * Informativo, não implica necessariamente um bug (pode ser uma entidade nova ainda sem
 * documentação, ou uma entidade que só existe para fins de agendamento).
 */
export function findUndocumentedActiveEntities(
  entities: readonly CatalogEntity[],
  chunks: readonly ConsistencyChunk[],
): ConsistencyFinding[] {
  const activeEntities = entities.filter((entity) => entity.active)
  const findings: ConsistencyFinding[] = []

  for (const entity of activeEntities) {
    const normalizedName = normalizeCatalogText(entity.name)
    if (!normalizedName) continue

    const mentioned = chunks.some((chunk) =>
      normalizeCatalogText(chunk.text).includes(normalizedName),
    )
    if (!mentioned) {
      findings.push({
        severity: 'medium',
        kind: entity.kind,
        id: entity.id,
        name: entity.name,
        message: `"${entity.name}" está activo(a) no catálogo mas não é mencionado(a) em nenhum documento RAG publicado.`,
        sources: [],
      })
    }
  }
  return findings
}
