import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockGetOperationalCatalog = vi.hoisted(() => vi.fn())

vi.mock('@repositories/operational-catalog.repository', () => ({
  getOperationalCatalog: mockGetOperationalCatalog,
}))

import {
  getInactiveSpecialtyNames,
  getInactiveCatalogEntityNames,
  redactInactiveSpecialtyChunks,
} from '../src/core/catalog-guard'
import { CATALOG_SPECIALTIES_SOURCE } from '../src/repositories/chunk.repository'

describe('redactInactiveSpecialtyChunks', () => {
  it('removes a chunk that mentions an inactive specialty by name', () => {
    const chunks = [
      { text: 'A Cirurgia Plástica é uma das nossas especialidades mais procuradas.', source: 'especialidades-servicos.md' },
      { text: 'A Cardiologia trata doenças do coração.', source: 'especialidades-servicos.md' },
    ]

    const result = redactInactiveSpecialtyChunks(chunks, ['Cirurgia Plástica'])

    expect(result).toHaveLength(1)
    expect(result[0]?.text).toContain('Cardiologia')
  })

  it('is diacritic- and case-insensitive when matching specialty names', () => {
    const chunks = [{ text: 'Oferecemos CIRURGIA PLASTICA sem acentos no texto.', source: 'x.md' }]

    const result = redactInactiveSpecialtyChunks(chunks, ['Cirurgia Plástica'])

    expect(result).toHaveLength(0)
  })

  it('never redacts the official catalog source chunk, even if it names the inactive specialty', () => {
    const chunks = [
      { text: 'Cirurgia Plástica: NÃO disponível.', source: CATALOG_SPECIALTIES_SOURCE },
      { text: 'Descrição detalhada da Cirurgia Plástica disponível na clínica.', source: 'especialidades-servicos.md' },
    ]

    const result = redactInactiveSpecialtyChunks(chunks, ['Cirurgia Plástica'])

    expect(result).toHaveLength(1)
    expect(result[0]?.source).toBe(CATALOG_SPECIALTIES_SOURCE)
  })

  it('returns all chunks unchanged when there are no inactive specialties', () => {
    const chunks = [{ text: 'Qualquer texto.', source: 'x.md' }]

    const result = redactInactiveSpecialtyChunks(chunks, [])

    expect(result).toEqual(chunks)
  })

  it('does not redact chunks that merely mention an unrelated specialty', () => {
    const chunks = [{ text: 'A Pediatria atende crianças até 18 anos.', source: 'x.md' }]

    const result = redactInactiveSpecialtyChunks(chunks, ['Cirurgia Plástica'])

    expect(result).toHaveLength(1)
  })
})

describe('getInactiveSpecialtyNames', () => {
  beforeEach(() => {
    mockGetOperationalCatalog.mockReset()
  })

  it('returns names of specialties marked as inactive', async () => {
    mockGetOperationalCatalog.mockResolvedValue({
      tenantSlug: 'cmp',
      specialties: [
        { id: 'esp-cardiologia', name: 'Cardiologia', active: true },
        { id: 'esp-cirurgia-plastica', name: 'Cirurgia Plástica', active: false },
      ],
      units: [], professionals: [], services: [], offers: [], insuranceCoverages: [],
    })

    const result = await getInactiveSpecialtyNames('cmp')

    expect(result).toEqual(['Cirurgia Plástica'])
  })

  it('returns an empty array when the tenant has no operational catalog', async () => {
    mockGetOperationalCatalog.mockResolvedValue(null)

    const result = await getInactiveSpecialtyNames('sem-catalogo')

    expect(result).toEqual([])
  })
})

describe('getInactiveCatalogEntityNames', () => {
  beforeEach(() => {
    mockGetOperationalCatalog.mockReset()
  })

  it('combina unidades, especialidades e serviços inactivos numa única lista', async () => {
    mockGetOperationalCatalog.mockResolvedValue({
      tenantSlug: 'cmp',
      units: [
        { id: 'unidade-oeste-cascais', name: 'Unidade Oeste — Cascais', active: false },
        { id: 'unidade-central-lisboa', name: 'Unidade Central — Lisboa', active: true },
      ],
      specialties: [
        { id: 'esp-cardiologia', name: 'Cardiologia', active: true },
        { id: 'esp-cirurgia-plastica', name: 'Cirurgia Plástica', active: false },
      ],
      services: [{ id: 'analysis-basic-panel', name: 'Análises Clínicas', active: false }],
      professionals: [], offers: [], insuranceCoverages: [],
    })

    const result = await getInactiveCatalogEntityNames('cmp')

    expect(result).toEqual(['Unidade Oeste — Cascais', 'Cirurgia Plástica', 'Análises Clínicas'])
  })

  it('returns an empty array when the tenant has no operational catalog', async () => {
    mockGetOperationalCatalog.mockResolvedValue(null)

    const result = await getInactiveCatalogEntityNames('sem-catalogo')

    expect(result).toEqual([])
  })
})
