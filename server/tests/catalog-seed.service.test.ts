import { describe, expect, it } from 'vitest'
import { assertSafeToReseed, loadCatalogForTenant, toCamelCase } from '../src/services/catalog-seed.service'

describe('toCamelCase', () => {
  it('converts a single-word slug unchanged', () => {
    expect(toCamelCase('cmp')).toBe('cmp')
  })

  it('converts a kebab-case slug to camelCase', () => {
    expect(toCamelCase('clinica-demo')).toBe('clinicaDemo')
  })
})

describe('loadCatalogForTenant', () => {
  it('throws for an invalid tenantSlug format', () => {
    expect(() => loadCatalogForTenant('Invalid_Slug!')).toThrow(/tenantSlug inválido/)
  })

  it('throws with a clear message when no catalog module exists for the tenant', () => {
    expect(() => loadCatalogForTenant('nao-existe-este-tenant')).toThrow(/Nenhum catálogo encontrado/)
  })
})

describe('assertSafeToReseed', () => {
  it('does not throw when the tenant has no existing catalog yet', () => {
    expect(() => assertSafeToReseed('cmp', false, false)).not.toThrow()
  })

  it('throws when the tenant already has a catalog and --force was not passed', () => {
    expect(() => assertSafeToReseed('cmp', true, false)).toThrow(/já tem catálogo operacional em BD/)
  })

  it('does not throw when the tenant already has a catalog but --force was passed', () => {
    expect(() => assertSafeToReseed('cmp', true, true)).not.toThrow()
  })

  it('includes the --force instruction with the tenantSlug in the error message', () => {
    expect(() => assertSafeToReseed('clinica-demo', true, false)).toThrow(
      /npm run seed:catalog -- clinica-demo --force/,
    )
  })
})
