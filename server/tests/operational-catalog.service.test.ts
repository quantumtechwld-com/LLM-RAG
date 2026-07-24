import { beforeEach, describe, expect, it } from 'vitest'
import { clinicaDemoCatalog } from '../src/catalogs/clinica-demo.catalog'
import { OperationalCatalogModel } from '../src/models/operational-catalog.model'
import { upsertOperationalCatalog } from '../src/repositories/operational-catalog.repository'
import { WaitlistModel } from '../src/models/waitlist.model'
import { addToWaitlist } from '../src/repositories/waitlist.repository'
import {
  deactivateOfferAndCancelWaitlist,
  evaluateOperationalResponse,
  getActiveOffer,
  quoteActiveOffer,
} from '../src/services/operational-catalog.service'

const TENANT = 'catalog-test'
const OTHER_TENANT = 'catalog-other-test'

beforeEach(async () => {
  await OperationalCatalogModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT] } })
  await WaitlistModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT] } })
  await upsertOperationalCatalog(TENANT, clinicaDemoCatalog)
})

describe('operational catalog', () => {
  it('isolates catalog offers by tenantSlug', async () => {
    await upsertOperationalCatalog(OTHER_TENANT, {
      ...clinicaDemoCatalog,
      offers: [{
        id: 'other-offer',
        unitId: 'uc',
        specialtyId: 'general-practice',
        professionalId: 'helena-duarte',
        serviceId: 'first-consultation',
        priceCents: 100,
        eligibilityRequired: false,
        active: true,
      }],
    })

    await expect(getActiveOffer(TENANT, 'other-offer')).resolves.toBeNull()
    await expect(getActiveOffer(OTHER_TENANT, 'uc-general-helena-first')).resolves.toBeNull()
  })

  it('returns a valid active offer with its resolved catalog entities', async () => {
    const offer = await getActiveOffer(TENANT, 'uc-dermatology-miguel-lesion')

    expect(offer).toMatchObject({
      unitName: 'UC Unidade Centro Lisboa',
      specialtyName: 'Dermatologia',
      professionalName: 'Dr Miguel Azevedo',
      serviceName: 'avaliação de lesão',
      priceCents: 12000,
    })
  })

  it('rejects an offer with an invalid professional and unit combination', async () => {
    const catalogWithInvalidOffer = {
      ...clinicaDemoCatalog,
      offers: [{
        id: 'invalid-combination',
        unitId: 'un',
        specialtyId: 'dermatology',
        professionalId: 'miguel-azevedo',
        serviceId: 'first-consultation',
        priceCents: 9500,
        eligibilityRequired: false,
        active: true,
      }],
    }
    await upsertOperationalCatalog(TENANT, catalogWithInvalidOffer)

    await expect(getActiveOffer(TENANT, 'invalid-combination')).resolves.toBeNull()
  })

  it('calculates partner insurance coverage in cents', async () => {
    const quote = await quoteActiveOffer(TENANT, 'uc-dermatology-miguel-first', 'vida-plena-premium')

    expect(quote).toMatchObject({
      privatePriceCents: 9500,
      coverageCents: 6650,
      patientPriceCents: 2850,
      insurer: { insurerName: 'VidaPlena Premium', coveragePercent: 70 },
    })
  })

  it('treats an insurer outside the catalog as private payment', async () => {
    const quote = await quoteActiveOffer(TENANT, 'uc-psychology-ines-session', 'non-partner')

    expect(quote).toMatchObject({
      insurer: null,
      privatePriceCents: 7000,
      coverageCents: 0,
      patientPriceCents: 7000,
    })
  })

  it('preserves a single catalog document when seeded repeatedly', async () => {
    await upsertOperationalCatalog(TENANT, clinicaDemoCatalog)

    await expect(OperationalCatalogModel.countDocuments({ tenantSlug: TENANT })).resolves.toBe(1)
  })

  it('cancels affected waitlist entries for human follow-up when an offer is deactivated', async () => {
    const offer = {
      offerId: 'uc-dermatology-miguel-first',
      unitId: 'uc',
      specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo',
      serviceId: 'first-consultation',
    }
    const entryId = await addToWaitlist({
      tenantSlug: TENANT,
      paciente: 'Contacto Humano',
      telefone: '+351900000001',
      offer,
      acceptAnyEligibleUnit: true,
    })

    await expect(deactivateOfferAndCancelWaitlist(TENANT, offer.offerId)).resolves.toEqual({
      cancelledWaitlistEntries: 1,
    })
    await expect(getActiveOffer(TENANT, offer.offerId)).resolves.toBeNull()

    const entry = await WaitlistModel.findById(entryId).lean().exec()
    expect(entry).toMatchObject({ status: 'cancelled', humanFollowUpRequired: true })
  })
})

describe('evaluateOperationalResponse — waitlist intent', () => {
  const waitlistMessage = 'Quero entrar na lista de espera para uc dermatology miguel-azevedo first-consultation'

  it('defers to the scheduling tool instead of confirming waitlist facts when the tenant enables agenda', async () => {
    const guardrail = await evaluateOperationalResponse(TENANT, waitlistMessage, { allowAvailabilityToolDeferral: true })

    expect(guardrail.kind).toBe('deferred-to-tool')
  })

  it('falls back instead of confirming waitlist facts when the tenant does not enable agenda', async () => {
    const guardrail = await evaluateOperationalResponse(TENANT, waitlistMessage, { allowAvailabilityToolDeferral: false })

    expect(guardrail.kind).toBe('fallback')
  })

  it('never returns confirmed for a waitlist message, regardless of agenda tool availability', async () => {
    const withTool = await evaluateOperationalResponse(TENANT, waitlistMessage, { allowAvailabilityToolDeferral: true })
    const withoutTool = await evaluateOperationalResponse(TENANT, waitlistMessage, { allowAvailabilityToolDeferral: false })

    expect(withTool.kind).not.toBe('confirmed')
    expect(withoutTool.kind).not.toBe('confirmed')
  })
})

describe('evaluateOperationalResponse — missing catalog (tenant without a seeded catalog)', () => {
  // OTHER_TENANT is cleared in beforeEach but never seeded with a catalog here, so
  // getOperationalCatalog(OTHER_TENANT) resolves to null for every test in this block.

  it('returns not-operational for a pricing question when no catalog exists for the tenant', async () => {
    const guardrail = await evaluateOperationalResponse(
      OTHER_TENANT,
      'qual o preço da consulta de cardiologia?',
    )

    expect(guardrail).toEqual({ kind: 'not-operational' })
  })

  it('returns not-operational (not fallback) for an availability/booking question when no catalog exists', async () => {
    // Regression guard for the bugfix: previously the availability/booking branch ran
    // before the catalog-existence check and always fell back to { kind: 'fallback' }
    // even when the tenant had no structured catalog at all. Now the missing-catalog
    // check runs first, so a tenant without a catalog gets not-operational instead.
    const guardrail = await evaluateOperationalResponse(
      OTHER_TENANT,
      'há disponibilidade para amanhã?',
      { allowAvailabilityToolDeferral: true },
    )

    expect(guardrail).toEqual({ kind: 'not-operational' })
  })

  it('returns not-operational for an availability/booking question when no catalog exists, regardless of agenda tool availability', async () => {
    // Symmetric to the case above: the missing-catalog check must run before any use of
    // allowAvailabilityToolDeferral, so a tenant without a catalog gets not-operational
    // whether the flag is false or omitted, not just when it is true.
    const guardrail = await evaluateOperationalResponse(
      OTHER_TENANT,
      'há disponibilidade para amanhã?',
      { allowAvailabilityToolDeferral: false },
    )

    expect(guardrail).toEqual({ kind: 'not-operational' })
  })
})

describe('evaluateOperationalResponse — catalog present (regression)', () => {
  it('returns not-operational when no catalog entity resolves — lets LLM answer from RAG', async () => {
    // TENANT has clinicaDemoCatalog seeded in beforeEach; "cardiologia" is not a
    // registered specialty in clinicaDemoCatalog, so nothing resolves.
    // Desired behaviour: not-operational (pass to LLM/RAG) rather than blocking
    // with a generic fallback that gives the user no useful information.
    const guardrail = await evaluateOperationalResponse(
      TENANT,
      'qual o preço da consulta de cardiologia?',
    )

    expect(guardrail.kind).toBe('not-operational')
  })

  it('still falls back for an availability/booking request when the tool deferral is not allowed', async () => {
    const guardrail = await evaluateOperationalResponse(
      TENANT,
      'há disponibilidade para amanhã?',
    )

    expect(guardrail.kind).toBe('fallback')
  })

  it('BUG-CHAT-DOCTOR-NAMES: returns confirmed context with the professional name for a "quais são os médicos" question, even without any pricing/booking keyword', async () => {
    // Regression guard: "quais são os médicos de dermatologia" contains no word from
    // OPERATIONAL_INTENT_PATTERN (preço, consulta, unidade, especialidade, etc.) — before the
    // fix this always short-circuited to not-operational, and since RAG docs never mention
    // professional names, the LLM had no information to answer with. PROFESSIONAL_INTENT_PATTERN
    // now catches this phrasing so the catalog's partial-match branch (specialty resolved, other
    // entities missing) returns the professional name(s) as canonical context.
    const guardrail = await evaluateOperationalResponse(
      TENANT,
      'quais são os médicos de dermatologia?',
    )

    expect(guardrail.kind).toBe('confirmed')
    if (guardrail.kind === 'confirmed') {
      expect(guardrail.context).toContain('Dr Miguel Azevedo')
    }
  })
})