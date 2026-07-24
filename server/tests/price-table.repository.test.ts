import { describe, it, expect, beforeEach } from 'vitest'
import { PriceTableModel } from '../src/models/price-table.model'
import { getPriceTable, upsertPriceTable } from '../src/repositories/price-table.repository'

const TENANT = 'price-repo-test'

beforeEach(async () => {
  await PriceTableModel.deleteMany({ tenantSlug: TENANT })
})

describe('getPriceTable', () => {
  it('returns an empty array when no table exists for tenant', async () => {
    const rows = await getPriceTable(TENANT)
    expect(rows).toEqual([])
  })

  it('returns saved rows for the tenant', async () => {
    await PriceTableModel.create({
      tenantSlug: TENANT,
      rows: [{ especialidade: 'Cardiologia', particular: '80€', adse: '60€', seguro: '50€' }],
    })

    const rows = await getPriceTable(TENANT)

    expect(rows).toHaveLength(1)
    expect(rows[0]?.especialidade).toBe('Cardiologia')
    expect(rows[0]?.particular).toBe('80€')
  })

  it('does not return rows from a different tenant', async () => {
    await PriceTableModel.create({
      tenantSlug: 'outro-tenant',
      rows: [{ especialidade: 'Neurologia', particular: '90€', adse: '70€', seguro: '55€' }],
    })

    const rows = await getPriceTable(TENANT)
    expect(rows).toEqual([])
  })
})

describe('upsertPriceTable', () => {
  it('creates a new table when none exists', async () => {
    const rows = [{ especialidade: 'Ortopedia', particular: '75€', adse: '58€', seguro: '48€' }]

    await upsertPriceTable(TENANT, rows)

    const saved = await getPriceTable(TENANT)
    expect(saved).toHaveLength(1)
    expect(saved[0]?.especialidade).toBe('Ortopedia')
  })

  it('allows rows without adse/seguro (campos opcionais)', async () => {
    const rows = [{ especialidade: 'Gastroenterologia', particular: '100€' }]

    await upsertPriceTable(TENANT, rows)

    const saved = await getPriceTable(TENANT)
    expect(saved).toHaveLength(1)
    expect(saved[0]?.especialidade).toBe('Gastroenterologia')
    expect(saved[0]?.adse).toBeUndefined()
    expect(saved[0]?.seguro).toBeUndefined()
  })

  it('replaces all rows when called a second time', async () => {
    const rows1 = [{ especialidade: 'Cardiologia', particular: '80€', adse: '60€', seguro: '50€' }]
    const rows2 = [
      { especialidade: 'Dermatologia', particular: '65€', adse: '50€', seguro: '40€' },
      { especialidade: 'Oftalmologia',  particular: '70€', adse: '55€', seguro: '45€' },
    ]

    await upsertPriceTable(TENANT, rows1)
    await upsertPriceTable(TENANT, rows2)

    const saved = await getPriceTable(TENANT)
    expect(saved).toHaveLength(2)
    expect(saved.some((r) => r.especialidade === 'Cardiologia')).toBe(false)
    expect(saved.some((r) => r.especialidade === 'Dermatologia')).toBe(true)
  })

  it('stores optional notas field', async () => {
    const rows = [{ especialidade: 'Psicologia', particular: '55€', adse: '40€', seguro: '35€', notas: 'Sessão de 50 min' }]

    await upsertPriceTable(TENANT, rows)

    const saved = await getPriceTable(TENANT)
    expect(saved[0]?.notas).toBe('Sessão de 50 min')
  })

  it('accepts an empty rows array', async () => {
    await upsertPriceTable(TENANT, [])

    const saved = await getPriceTable(TENANT)
    expect(saved).toEqual([])
  })

  it('does not affect other tenants', async () => {
    await upsertPriceTable('outro-tenant', [{ especialidade: 'Neurologia', particular: '90€', adse: '70€', seguro: '55€' }])

    const rows = await getPriceTable(TENANT)
    expect(rows).toEqual([])
  })
})
