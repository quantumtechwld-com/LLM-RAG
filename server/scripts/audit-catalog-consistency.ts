/**
 * Auditoria de consistência do catálogo operacional vs. documentos RAG — engine-genérica.
 *
 * Uso: npx tsx --tsconfig tsconfig.json scripts/audit-catalog-consistency.ts <tenantSlug>
 *
 * Não recebe nenhum tenantSlug hardcoded — funciona para qualquer tenant existente. Tenants
 * sem catálogo operacional (ex.: FAQ-only, como "demo") são reportados como "nada a auditar"
 * em vez de erro, porque nem cada negócio usa o catálogo de agendamento.
 *
 * Read-only: não escreve em nada, apenas lê `OperationalCatalogModel` e `ChunkModel`.
 */
import { config } from 'dotenv'
config({ quiet: true })

import { connectDatabase, disconnectDatabase } from '../src/db'
import { getOperationalCatalog } from '../src/repositories/operational-catalog.repository'
import { ChunkModel } from '../src/models/chunk.model'
import {
  listCatalogEntities,
  findInactiveEntityLeaks,
  findUndocumentedActiveEntities,
  type ConsistencyChunk,
} from '../src/core/catalog-consistency'

const TENANT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

async function main(): Promise<number> {
  const tenantSlug = process.argv[2]
  if (!tenantSlug || !TENANT_SLUG_PATTERN.test(tenantSlug)) {
    console.error('Uso: npx tsx --tsconfig tsconfig.json scripts/audit-catalog-consistency.ts <tenantSlug>')
    return 1
  }

  await connectDatabase()

  try {
    const catalog = await getOperationalCatalog(tenantSlug)
    if (!catalog) {
      console.log(
        `Tenant "${tenantSlug}" não tem catálogo operacional configurado — nada a auditar `
        + '(provavelmente um tenant FAQ-only, sem agendamento).',
      )
      return 0
    }

    const chunkDocs = await ChunkModel.find({ namespace: tenantSlug, status: 'published' })
      .select('text metadata')
      .lean()
      .exec()

    const chunks: ConsistencyChunk[] = chunkDocs.map((doc) => ({
      text: doc.text,
      source: typeof doc.metadata?.source === 'string' ? doc.metadata.source : undefined,
    }))

    const entities = listCatalogEntities(catalog)
    const leaks = findInactiveEntityLeaks(entities, chunks)
    const undocumented = findUndocumentedActiveEntities(entities, chunks)

    console.log(`\n=== Auditoria de Consistência do Catálogo — tenant "${tenantSlug}" ===`)
    console.log(
      `Entidades no catálogo: ${entities.length} `
      + `(unidades: ${catalog.units.length}, especialidades: ${catalog.specialties.length}, `
      + `serviços: ${catalog.services.length})`,
    )
    console.log(`Chunks RAG publicados: ${chunks.length}\n`)

    if (leaks.length === 0) {
      console.log('✅ Nenhuma entidade inactiva encontrada em prosa fora da fonte oficial.')
    } else {
      console.log(
        `🟠 ${leaks.length} chunk(s) obsoleto(s) em REPOUSO — já protegido(s) em runtime por `
        + 'catalog-guard.ts (não chegam ao LLM), mas devem ser limpos/reingeridos:',
      )
      for (const finding of leaks) {
        console.log(`  - [${finding.kind}] ${finding.name} (${finding.id})`)
        console.log(`    fontes: ${finding.sources.join(', ')}`)
      }
    }

    console.log('')
    if (undocumented.length === 0) {
      console.log('✅ Todas as entidades activas estão documentadas em pelo menos um chunk.')
    } else {
      console.log(`🟡 ${undocumented.length} entidade(s) activa(s) sem documentação RAG (informativo):`)
      for (const finding of undocumented) {
        console.log(`  - [${finding.kind}] ${finding.name} (${finding.id})`)
      }
    }
    console.log('')

    return leaks.length > 0 ? 1 : 0
  } finally {
    await disconnectDatabase()
  }
}

main()
  .then((exitCode) => process.exit(exitCode))
  .catch((error) => {
    console.error('Erro ao correr auditoria:', error)
    process.exit(1)
  })
