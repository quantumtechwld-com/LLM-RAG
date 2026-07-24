import { config } from 'dotenv'
config({ quiet: true })
import { connectDatabase } from '../src/db'
import { getOperationalCatalog, upsertOperationalCatalog } from '../src/repositories/operational-catalog.repository'
import { assertSafeToReseed, loadCatalogForTenant } from '../src/services/catalog-seed.service'

async function main(): Promise<void> {
  const tenantSlug = process.argv[2]
  if (!tenantSlug) {
    throw new Error('Usage: npm run seed:catalog -- <tenantSlug> [--force]')
  }
  const force = process.argv.includes('--force')

  const catalog = loadCatalogForTenant(tenantSlug)

  await connectDatabase()

  // upsertOperationalCatalog faz $set do documento inteiro — corre-lo contra um tenant que já
  // tem catálogo em produção apaga silenciosamente qualquer alteração feita ao vivo pelo Admin
  // (ex.: uma especialidade desactivada via Admin volta a "active: true" do ficheiro estático).
  // Este script destina-se a popular o catálogo pela PRIMEIRA vez; para repetir contra um
  // catálogo já existente, --force tem de ser passado explicitamente.
  const existing = await getOperationalCatalog(tenantSlug)
  assertSafeToReseed(tenantSlug, existing !== null, force)

  await upsertOperationalCatalog(tenantSlug, catalog)
  process.stdout.write(`Operational catalog seeded for ${tenantSlug}\n`)
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Unexpected error'}\n`)
  process.exit(1)
})
