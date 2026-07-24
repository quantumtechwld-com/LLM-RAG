import { describe, it, expect, beforeEach } from 'vitest'
import { OperationalCatalogModel } from '../src/models/operational-catalog.model'
import {
  getOperationalCatalog,
  upsertOperationalCatalog,
  setCatalogSpecialtyActive,
  type OperationalCatalogData,
} from '../src/repositories/operational-catalog.repository'

const TENANT = 'catalog-repo-test'

const BASE_CATALOG: OperationalCatalogData = {
  units: [{ id: 'unit-1', name: 'Unidade Central', active: true }],
  specialties: [
    { id: 'esp-cardiologia', name: 'Cardiologia', active: true },
    { id: 'esp-dentaria', name: 'Medicina Dentária', active: true },
  ],
  professionals: [],
  services: [],
  offers: [],
  insuranceCoverages: [],
}

beforeEach(async () => {
  await OperationalCatalogModel.deleteMany({ tenantSlug: { $in: [TENANT, 'outro-tenant'] } })
  await upsertOperationalCatalog(TENANT, BASE_CATALOG)
})

describe('setCatalogSpecialtyActive', () => {
  it('deactivates a specialty by id', async () => {
    const updated = await setCatalogSpecialtyActive(TENANT, 'esp-dentaria', false)

    expect(updated).toBe(true)
    const catalog = await getOperationalCatalog(TENANT)
    const dentaria = catalog?.specialties.find((s) => s.id === 'esp-dentaria')
    expect(dentaria?.active).toBe(false)
    // Other specialties are untouched
    const cardio = catalog?.specialties.find((s) => s.id === 'esp-cardiologia')
    expect(cardio?.active).toBe(true)
  })

  it('reactivates a specialty by id', async () => {
    await setCatalogSpecialtyActive(TENANT, 'esp-dentaria', false)
    const updated = await setCatalogSpecialtyActive(TENANT, 'esp-dentaria', true)

    expect(updated).toBe(true)
    const catalog = await getOperationalCatalog(TENANT)
    expect(catalog?.specialties.find((s) => s.id === 'esp-dentaria')?.active).toBe(true)
  })

  it('returns false when the specialty id does not exist', async () => {
    const updated = await setCatalogSpecialtyActive(TENANT, 'esp-inexistente', false)
    expect(updated).toBe(false)
  })

  it('returns false when the tenant does not exist', async () => {
    const updated = await setCatalogSpecialtyActive('tenant-inexistente', 'esp-cardiologia', false)
    expect(updated).toBe(false)
  })

  it('does not affect other tenants', async () => {
    await upsertOperationalCatalog('outro-tenant', BASE_CATALOG)

    await setCatalogSpecialtyActive(TENANT, 'esp-cardiologia', false)

    const other = await getOperationalCatalog('outro-tenant')
    expect(other?.specialties.find((s) => s.id === 'esp-cardiologia')?.active).toBe(true)
  })
})
