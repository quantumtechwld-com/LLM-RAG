/**
 * cmp.catalog — teste de regressão de preços por especialidade+serviço
 *
 * Bug corrigido: `evaluateOperationalResponse` calculava minPrice/maxPrice entre
 * as offers de uma especialidade quando o profissional/unidade não era identificado,
 * levando o chat a responder com uma "faixa de preço" (ex.: "60 a 75 euros") em vez
 * de um valor único. A correcção normalizou `priceCents` para ser uniforme por
 * combinação `specialtyId` + `serviceId`, independentemente de `unitId`/`professionalId`.
 *
 * Este teste garante que essa uniformidade nunca é quebrada novamente.
 *
 * Teste puramente unitário — sem MongoDB nem setup de servidor.
 */
import { describe, it, expect } from 'vitest'
import { cmpCatalog } from '../../src/catalogs/cmp.catalog'

describe('cmpCatalog — uniformidade de preços por especialidade+serviço', () => {
  it('tem pelo menos um grupo specialtyId+serviceId com múltiplas offers activas', () => {
    // Guarda-costas: se este teste passar vazio, a asserção principal não testa nada
    const groups = new Map<string, number>()
    for (const offer of cmpCatalog.offers) {
      if (!offer.active) continue
      const key = `${offer.specialtyId}::${offer.serviceId}`
      groups.set(key, (groups.get(key) ?? 0) + 1)
    }
    const groupsWithMultipleOffers = [...groups.values()].filter((count) => count > 1)
    expect(groupsWithMultipleOffers.length).toBeGreaterThan(0)
  })

  it('todas as offers activas do mesmo specialtyId+serviceId têm o mesmo priceCents', () => {
    const groups = new Map<string, { priceCents: number; offerId: string }[]>()

    for (const offer of cmpCatalog.offers) {
      if (!offer.active) continue
      const key = `${offer.specialtyId}::${offer.serviceId}`
      const entries = groups.get(key) ?? []
      entries.push({ priceCents: offer.priceCents, offerId: offer.id })
      groups.set(key, entries)
    }

    for (const [key, entries] of groups) {
      if (entries.length <= 1) continue

      // Grupos totalmente gratuitos (ex.: 'follow-up' com returnEligibilityRole 'eligible_return')
      // não representam faixa de preço a validar.
      const allFree = entries.every((entry) => entry.priceCents === 0)
      if (allFree) continue

      const prices = entries.map((entry) => entry.priceCents)
      const min = Math.min(...prices)
      const max = Math.max(...prices)

      expect(
        min,
        `specialtyId+serviceId "${key}" tem preços divergentes entre offers: ${entries
          .map((entry) => `${entry.offerId}=${entry.priceCents}`)
          .join(', ')}`,
      ).toBe(max)
    }
  })
})
