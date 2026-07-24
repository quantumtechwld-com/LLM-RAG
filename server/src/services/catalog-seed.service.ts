import { existsSync } from 'node:fs'
import path from 'node:path'
import type { OperationalCatalogData } from '@repositories/operational-catalog.repository'

// Same pattern as `TenantSlugSchema` in server/src/services/tenant.service.ts. Duplicated
// locally because that schema is not exported and its public signature must not change.
export const TENANT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * Converts a kebab-case tenantSlug (e.g. "clinica-demo") into the camelCase export name
 * convention used by catalog modules (e.g. "clinicaDemoCatalog").
 */
export function toCamelCase(slug: string): string {
  return slug
    .split(/[-_]/)
    .filter(Boolean)
    .map((part, index) => (index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('')
}

/**
 * Loads the operational catalog module for any tenantSlug. Engine-level: no tenantSlug is
 * ever hardcoded here — the module path and export name are both derived from the argument.
 * Convention: server/src/catalogs/<tenantSlug>.catalog.ts exporting `<camelCase>Catalog`.
 */
export function loadCatalogForTenant(tenantSlug: string): OperationalCatalogData {
  if (!TENANT_SLUG_PATTERN.test(tenantSlug)) {
    throw new Error(
      `tenantSlug inválido: "${tenantSlug}". Deve corresponder ao padrão ` +
        `${TENANT_SLUG_PATTERN.source} (letras minúsculas, números e hífens).`,
    )
  }

  const catalogsDir = path.join(__dirname, '..', 'catalogs')
  const modulePath = path.join(catalogsDir, `${tenantSlug}.catalog`)

  const relativeToCatalogsDir = path.relative(catalogsDir, modulePath)
  if (relativeToCatalogsDir.startsWith('..')) {
    throw new Error(
      `Caminho de catálogo resolvido fora de server/src/catalogs/ para o tenant "${tenantSlug}".`,
    )
  }

  if (!existsSync(`${modulePath}.ts`)) {
    throw new Error(
      `Nenhum catálogo encontrado para o tenant "${tenantSlug}". ` +
        `Crie server/src/catalogs/${tenantSlug}.catalog.ts exportando ` +
        `"${toCamelCase(tenantSlug)}Catalog: OperationalCatalogData".`,
    )
  }

  const exportName = `${toCamelCase(tenantSlug)}Catalog`
  // eslint-disable-next-line @typescript-eslint/no-var-requires -- dynamic per-tenant module load, path derived from CLI arg
  const loadedModule = require(modulePath) as Record<string, unknown>
  const catalog = loadedModule[exportName]

  if (!catalog) {
    throw new Error(
      `server/src/catalogs/${tenantSlug}.catalog.ts não exporta "${exportName}". ` +
        'Verifique o nome da exportação (deve seguir o camelCase do tenantSlug + "Catalog").',
    )
  }

  return catalog as OperationalCatalogData
}

/**
 * Garante que reexecutar o seed contra um tenant que já tem catálogo em BD é uma decisão
 * explícita, nunca acidental. `upsertOperationalCatalog` faz `$set` do documento inteiro —
 * sem esta guarda, reexecutar o script reverteria silenciosamente qualquer
 * activação/desactivação feita ao vivo pelo Admin para os defaults estáticos do ficheiro
 * `<tenantSlug>.catalog.ts`. Função pura (sem I/O) para ser testável sem BD.
 */
export function assertSafeToReseed(
  tenantSlug: string,
  catalogAlreadyExists: boolean,
  force: boolean,
): void {
  if (catalogAlreadyExists && !force) {
    throw new Error(
      `Tenant "${tenantSlug}" já tem catálogo operacional em BD. ` +
        'Correr este script substituiria (upsert $set) o estado actual, incluindo qualquer ' +
        'activação/desactivação feita ao vivo pelo Admin. Se tem a certeza de que quer ' +
        `repor os defaults estáticos de server/src/catalogs/${tenantSlug}.catalog.ts, ` +
        `corra novamente com --force: npm run seed:catalog -- ${tenantSlug} --force`,
    )
  }
}
