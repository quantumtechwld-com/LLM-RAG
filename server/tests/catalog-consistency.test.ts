import { describe, it, expect } from 'vitest'
import {
  listCatalogEntities,
  findInactiveEntityLeaks,
  findUndocumentedActiveEntities,
} from '../src/core/catalog-consistency'
import { CATALOG_SPECIALTIES_SOURCE } from '../src/repositories/chunk.repository'
import type { OperationalCatalogData } from '../src/repositories/operational-catalog.repository'

function buildCatalog(overrides: Partial<OperationalCatalogData> = {}): OperationalCatalogData {
  return {
    units: [],
    specialties: [],
    professionals: [],
    services: [],
    offers: [],
    insuranceCoverages: [],
    ...overrides,
  }
}

describe('listCatalogEntities', () => {
  it('achata units, specialties e services numa única lista homogénea', () => {
    const catalog = buildCatalog({
      units: [{ id: 'u1', name: 'Unidade Central', active: true }],
      specialties: [{ id: 'esp-1', name: 'Cardiologia', active: false }],
      services: [{ id: 'srv-1', name: 'Consulta Inicial', active: true }],
    })

    const entities = listCatalogEntities(catalog)

    expect(entities).toHaveLength(3)
    expect(entities.map((e) => e.kind)).toEqual(['unit', 'specialty', 'service'])
  })

  it('é genérico quanto ao domínio de negócio — não assume vocabulário médico', () => {
    // Tenant hipotético de um salão de beleza — mesma forma de dados, negócio diferente.
    const catalog = buildCatalog({
      units: [{ id: 'loja-centro', name: 'Loja Centro', active: true }],
      specialties: [{ id: 'cat-coloracao', name: 'Coloração', active: false }],
      services: [{ id: 'srv-corte', name: 'Corte de Cabelo', active: true }],
    })

    const entities = listCatalogEntities(catalog)

    expect(entities).toHaveLength(3)
    expect(entities.some((e) => e.name === 'Coloração' && !e.active)).toBe(true)
  })
})

describe('findInactiveEntityLeaks', () => {
  it('detecta CRÍTICO quando uma especialidade inactiva é afirmada fora da fonte oficial', () => {
    const catalog = buildCatalog({
      specialties: [{ id: 'esp-cirurgia-plastica', name: 'Cirurgia Plástica', active: false }],
    })
    const chunks = [
      { text: 'A Cirurgia Plástica é uma das nossas especialidades mais procuradas.', source: 'especialidades-servicos.md' },
    ]

    const findings = findInactiveEntityLeaks(listCatalogEntities(catalog), chunks)

    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('critical')
    expect(findings[0]?.kind).toBe('specialty')
    expect(findings[0]?.sources).toContain('especialidades-servicos.md')
    expect(findings[0]?.message).toMatch(/catalog-guard\.ts/)
  })

  it('generaliza a mesma detecção para uma UNIDADE inactiva (não só especialidades)', () => {
    const catalog = buildCatalog({
      units: [{ id: 'unidade-oeste-cascais', name: 'Unidade Oeste — Cascais', active: false }],
    })
    const chunks = [
      { text: 'A Unidade Oeste — Cascais tem estacionamento próprio com 30 lugares.', source: 'unidades.md' },
    ]

    const findings = findInactiveEntityLeaks(listCatalogEntities(catalog), chunks)

    expect(findings).toHaveLength(1)
    expect(findings[0]?.kind).toBe('unit')
  })

  it('generaliza a mesma detecção para um SERVIÇO inactivo', () => {
    const catalog = buildCatalog({
      services: [{ id: 'analysis-basic-panel', name: 'Análises Clínicas — Painel Básico', active: false }],
    })
    const chunks = [
      { text: 'Fazemos Análises Clínicas — Painel Básico todos os dias.', source: 'laboratorio-analises.md' },
    ]

    const findings = findInactiveEntityLeaks(listCatalogEntities(catalog), chunks)

    expect(findings).toHaveLength(1)
    expect(findings[0]?.kind).toBe('service')
  })

  it('nunca reporta fuga a partir do chunk oficial do catálogo', () => {
    const catalog = buildCatalog({
      specialties: [{ id: 'esp-cirurgia-plastica', name: 'Cirurgia Plástica', active: false }],
    })
    const chunks = [{ text: 'Cirurgia Plástica: NÃO disponível.', source: CATALOG_SPECIALTIES_SOURCE }]

    const findings = findInactiveEntityLeaks(listCatalogEntities(catalog), chunks)

    expect(findings).toHaveLength(0)
  })

  it('não reporta nada quando não há entidades inactivas', () => {
    const catalog = buildCatalog({
      specialties: [{ id: 'esp-cardiologia', name: 'Cardiologia', active: true }],
    })
    const chunks = [{ text: 'A Cardiologia trata doenças do coração.', source: 'x.md' }]

    const findings = findInactiveEntityLeaks(listCatalogEntities(catalog), chunks)

    expect(findings).toHaveLength(0)
  })
})

describe('findUndocumentedActiveEntities', () => {
  it('reporta MÉDIO quando uma entidade activa nunca é mencionada em nenhum chunk', () => {
    const catalog = buildCatalog({
      specialties: [{ id: 'esp-reiki', name: 'Reiki', active: true }],
    })
    const chunks = [{ text: 'Texto que não menciona a entidade em causa.', source: 'x.md' }]

    const findings = findUndocumentedActiveEntities(listCatalogEntities(catalog), chunks)

    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('medium')
  })

  it('não reporta nada quando a entidade activa está documentada', () => {
    const catalog = buildCatalog({
      specialties: [{ id: 'esp-cardiologia', name: 'Cardiologia', active: true }],
    })
    const chunks = [{ text: 'A Cardiologia trata doenças do coração.', source: 'x.md' }]

    const findings = findUndocumentedActiveEntities(listCatalogEntities(catalog), chunks)

    expect(findings).toHaveLength(0)
  })
})
