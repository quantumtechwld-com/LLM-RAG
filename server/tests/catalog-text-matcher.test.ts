/**
 * catalog-text-matcher — testes unitários para isReferencedWithAliases
 *
 * Testa a tabela de aliases médicos introduzida para que denominações profissionais
 * como "cardiologista" sejam reconhecidas como referências à especialidade "Cardiologia"
 * sem alterar o comportamento de isReferenced (que permanece sem aliases).
 *
 * Estes são testes puramente unitários — sem MongoDB nem setup de servidor.
 */
import { describe, it, expect } from 'vitest'
import {
  isReferencedWithAliases,
  matchEntityFromQuestion,
  isExactCatalogMatch,
  resolveCatalogCandidates,
  type MatchableCatalog,
} from '@utils/catalog-text-matcher'

describe('isReferencedWithAliases — alias table matching', () => {
  it("'cardiologista' corresponde a entidade com name='Cardiologia'", () => {
    expect(
      isReferencedWithAliases('quero ver um cardiologista', 'cardiology', 'Cardiologia'),
    ).toBe(true)
  })

  it("'dermatologista' corresponde a entidade com name='Dermatologia e Venereologia'", () => {
    // O target do alias é 'dermatologia' e o nome da entidade contém essa substring
    expect(
      isReferencedWithAliases(
        'consulta com dermatologista',
        'dermatology-venereology',
        'Dermatologia e Venereologia',
      ),
    ).toBe(true)
  })

  it("'pediatra' corresponde a entidade com name='Pediatria'", () => {
    expect(
      isReferencedWithAliases('preciso de um pediatra para o meu filho', 'pediatrics', 'Pediatria'),
    ).toBe(true)
  })

  it("'Cardiologia' (nome directo) ainda corresponde mesmo com a nova função", () => {
    // isReferencedWithAliases deve preservar o comportamento de isReferenced para nomes directos
    expect(
      isReferencedWithAliases('quero uma consulta de cardiologia', 'cardiology', 'Cardiologia'),
    ).toBe(true)
  })

  it("'cardio' NÃO corresponde (substring de 'cardiologia' mas não é alias nem nome completo)", () => {
    // Regressão: match por substring parcial causaria falsos positivos noutras especialidades
    expect(
      isReferencedWithAliases('qual a especialidade de cardio', 'cardiology', 'Cardiologia'),
    ).toBe(false)
  })

  it("'acupuntura' não tem alias registado — faz match pelo nome directo normalmente", () => {
    // Garante que a função não quebra entidades sem entrada na tabela de aliases
    expect(
      isReferencedWithAliases('quero uma sessão de acupuntura', 'acupuncture', 'Acupuntura'),
    ).toBe(true)
  })

  it("'psicologo' NÃO deve corresponder a entidade 'Neuropsicologia' via substring", () => {
    expect(
      isReferencedWithAliases('preciso de um psicologo', 'neuro-psych', 'Neuropsicologia'),
    ).toBe(false)
  })
})

// T1-01: matchEntityFromQuestion — identifica a entidade de catálogo referida numa pergunta.
describe('matchEntityFromQuestion', () => {
  const catalog: MatchableCatalog = {
    specialties: [
      { id: 'esp-medicina-dentaria', name: 'Medicina Dentária' },
      { id: 'esp-cardiologia', name: 'Cardiologia' },
    ],
    services: [
      { id: 'srv-consulta-geral', name: 'Consulta Geral' },
    ],
  }

  it('retorna undefined quando o catálogo não está disponível', () => {
    expect(matchEntityFromQuestion('têm dentista?', null)).toBeUndefined()
    expect(matchEntityFromQuestion('têm dentista?', undefined)).toBeUndefined()
  })

  it('identifica uma especialidade referida via alias (ex: "cardiologista" → Cardiologia)', () => {
    expect(matchEntityFromQuestion('têm consultas de cardiologista?', catalog)).toEqual({
      entityType: 'specialty',
      entityId: 'esp-cardiologia',
    })
  })

  it('identifica uma especialidade referida pelo nome directo', () => {
    expect(matchEntityFromQuestion('quero marcar medicina dentária', catalog)).toEqual({
      entityType: 'specialty',
      entityId: 'esp-medicina-dentaria',
    })
  })

  it('identifica um serviço quando nenhuma especialidade corresponde', () => {
    expect(matchEntityFromQuestion('o que inclui a consulta geral?', catalog)).toEqual({
      entityType: 'service',
      entityId: 'srv-consulta-geral',
    })
  })

  it('retorna undefined quando a pergunta não referencia nenhuma entidade do catálogo', () => {
    expect(matchEntityFromQuestion('qual o horário de funcionamento?', catalog)).toBeUndefined()
  })
})

// Fix Psiquiatria/Pedopsiquiatria: isExactCatalogMatch é o desempate usado por
// resolveCatalogFilter (agenda.tool.ts) para priorizar uma correspondência exacta sobre uma
// meramente parcial, quando um nome de catálogo está contido dentro doutro.
describe('isExactCatalogMatch', () => {
  it('é true quando o filtro é literalmente igual ao nome (ignorando acentos/maiúsculas)', () => {
    expect(isExactCatalogMatch('psiquiatria', 'esp-psiquiatria', 'Psiquiatria')).toBe(true)
    expect(isExactCatalogMatch('PSIQUIATRIA', 'esp-psiquiatria', 'Psiquiatria')).toBe(true)
  })

  it('é true quando o filtro é literalmente igual ao id', () => {
    expect(isExactCatalogMatch('esp-pedopsiquiatria', 'esp-pedopsiquiatria', 'Pedopsiquiatria')).toBe(
      true,
    )
  })

  it('é false para uma correspondência apenas parcial/substring (mesmo que matchesCatalogFilter a aceite)', () => {
    // "Psiquiatria" é substring de "Pedopsiquiatria", mas não é uma correspondência exacta.
    expect(isExactCatalogMatch('psiquiatria', 'esp-pedopsiquiatria', 'Pedopsiquiatria')).toBe(false)
    // O inverso também: "Pedopsiquiatria" contém "psiquiatria", mas não é igual a "Psiquiatria".
    expect(isExactCatalogMatch('pedopsiquiatria', 'esp-psiquiatria', 'Psiquiatria')).toBe(false)
  })

  it('é false para um fragmento genuinamente parcial que não é igual a nada', () => {
    expect(isExactCatalogMatch('quiatria', 'esp-psiquiatria', 'Psiquiatria')).toBe(false)
  })
})

describe('resolveCatalogCandidates — unified precedence', () => {
  const specialties = [
    { id: 'psychiatry', name: 'Psiquiatria', active: true },
    { id: 'child-psychiatry', name: 'Pedopsiquiatria', active: true },
    { id: 'pediatrics', name: 'Pediatria', active: true },
    { id: 'cardiology', name: 'Cardiologia', active: true },
  ]

  it('uses exact name before a partial collision', () => {
    const result = resolveCatalogCandidates(specialties, 'Psiquiatria')
    expect(result).toMatchObject({ status: 'matched', matchedBy: 'exact', ambiguous: false })
    expect(result.matches.map((item) => item.id)).toEqual(['psychiatry'])
  })

  it('resolves specialty aliases without colliding with longer specialty names', () => {
    expect(resolveCatalogCandidates(specialties, 'pediatra').matches.map((item) => item.id)).toEqual([
      'pediatrics',
    ])
    expect(resolveCatalogCandidates(specialties, 'psiquiatra').matches.map((item) => item.id)).toEqual([
      'psychiatry',
    ])
    expect(resolveCatalogCandidates(specialties, 'cardiologista').matches.map((item) => item.id)).toEqual([
      'cardiology',
    ])
  })

  it('returns all partial candidates as ambiguous instead of selecting the first', () => {
    const result = resolveCatalogCandidates(
      [
        { id: 'ana-1', name: 'Dra Ana Silva', active: true },
        { id: 'ana-2', name: 'Dra Ana Santos', active: true },
      ],
      'Ana',
    )
    expect(result.status).toBe('ambiguous')
    expect(result.candidates.map((item) => item.id)).toEqual(['ana-1', 'ana-2'])
  })

  it('returns an explicit not_found state', () => {
    expect(resolveCatalogCandidates(specialties, 'endocrinologia')).toMatchObject({
      status: 'not_found',
      matchedBy: 'partial',
      candidates: [],
      matches: [],
    })
  })
})
