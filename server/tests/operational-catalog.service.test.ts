import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clinicaDemoCatalog } from '../src/catalogs/clinica-demo.catalog'
import { OperationalCatalogModel } from '../src/models/operational-catalog.model'
import { upsertOperationalCatalog } from '../src/repositories/operational-catalog.repository'
import { WaitlistModel } from '../src/models/waitlist.model'
import { addToWaitlist } from '../src/repositories/waitlist.repository'
import {
  createOperationalOffer,
  deactivateOfferAndCancelWaitlist,
  evaluateOperationalResponse,
  getActiveOffer,
  listManagedOffers,
  quoteActiveOffer,
  updateOperationalOfferDetails,
} from '../src/services/operational-catalog.service'
import { getTenant } from '../src/services/tenant.service'
import { ok, err } from '../src/core/result'
import { AppError, ErrorCode } from '../src/core/errors'
import type { TenantConfig } from '../../shared/types'

vi.mock('../src/services/tenant.service', () => ({ getTenant: vi.fn() }))

const TENANT = 'catalog-test'
const OTHER_TENANT = 'catalog-other-test'

beforeEach(async () => {
  vi.mocked(getTenant).mockResolvedValue(
    ok({
      slug: TENANT,
      persona: { name: 'Bot', systemPrompt: 'test' },
      llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
      rag: { topK: 5, namespace: TENANT },
      ui: { logo: '', primaryColor: '#000000', displayName: 'Bot' },
    }),
  )
  await OperationalCatalogModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT] } })
  await WaitlistModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT] } })
  await upsertOperationalCatalog(TENANT, {
    ...clinicaDemoCatalog,
    services: [...clinicaDemoCatalog.services, { id: 'custom-service', name: 'custom', active: true }],
  })
})

describe('operational catalog', () => {
  it('creates an offer with a generated ID and updates editable fields without changing its ID', async () => {
    const created = await createOperationalOffer(TENANT, {
      unitId: 'uc',
      specialtyId: 'psychology',
      professionalId: 'ines-carvalho',
      serviceId: 'custom-service',
      priceCents: 12500,
      eligibilityRequired: false,
      returnEligibilityRole: 'none',
    })
    expect(created.id).toMatch(/^offer-[0-9a-f-]{36}$/i)

    const updated = await updateOperationalOfferDetails(TENANT, created.id, { priceCents: 13000 })
    expect(updated.offer).toMatchObject({ id: created.id, priceCents: 13000 })
  })

  it('rejects duplicate offer tuples on create and update', async () => {
    await expect(
      createOperationalOffer(TENANT, {
        unitId: 'uc',
        specialtyId: 'dermatology',
        professionalId: 'miguel-azevedo',
        serviceId: 'first-consultation',
        priceCents: 10000,
        eligibilityRequired: false,
        returnEligibilityRole: 'none',
      }),
    ).rejects.toMatchObject({ statusHttp: 409 })

    await expect(
      updateOperationalOfferDetails(TENANT, 'uc-dermatology-miguel-follow-up', {
        serviceId: 'first-consultation',
      }),
    ).rejects.toMatchObject({ statusHttp: 409 })
  })

  it('prevents concurrent duplicate tuple creation with tenant-scoped repository filters', async () => {
    const input = {
      unitId: 'uc',
      specialtyId: 'psychology',
      professionalId: 'ines-carvalho',
      serviceId: 'custom-service',
      priceCents: 5000,
      eligibilityRequired: false,
      returnEligibilityRole: 'none' as const,
    }
    const attempts = await Promise.allSettled([
      createOperationalOffer(TENANT, input),
      createOperationalOffer(TENANT, input),
    ])
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1)
    expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(1)
  })

  it('rejects references that are missing, inactive, or do not match professional specialty/unit', async () => {
    await expect(
      createOperationalOffer(TENANT, {
        unitId: 'un',
        specialtyId: 'dermatology',
        professionalId: 'miguel-azevedo',
        serviceId: 'first-consultation',
        priceCents: 10000,
        eligibilityRequired: false,
        returnEligibilityRole: 'none',
      }),
    ).rejects.toMatchObject({ statusHttp: 400 })
  })

  it('allows deactivating an offer after a referenced specialty becomes inactive', async () => {
    await OperationalCatalogModel.updateOne(
      { tenantSlug: TENANT },
      { $set: { 'specialties.$[specialty].active': false } },
      { arrayFilters: [{ 'specialty.id': 'dermatology' }] },
    ).exec()

    await expect(
      updateOperationalOfferDetails(TENANT, 'uc-dermatology-miguel-first', { active: false }),
    ).resolves.toMatchObject({ offer: { active: false } })
  })

  it('does not expose or update another tenant offer', async () => {
    const foreign = {
      ...clinicaDemoCatalog.offers[0]!,
      id: 'foreign-offer-id',
    }
    await upsertOperationalCatalog(OTHER_TENANT, { ...clinicaDemoCatalog, offers: [foreign] })

    await expect(updateOperationalOfferDetails(TENANT, foreign.id, { priceCents: 1 }))
      .rejects.toMatchObject({ statusHttp: 404 })
    await expect(listManagedOffers(TENANT)).resolves.toMatchObject({
      offers: expect.not.arrayContaining([expect.objectContaining({ id: foreign.id })]),
    })
  })

  it('returns tenant BRL currency/locale and formats canonical prices without EUR', async () => {
    const config: TenantConfig = {
      slug: TENANT,
      persona: { name: 'Bot', systemPrompt: 'test' },
      llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
      rag: { topK: 5, namespace: TENANT },
      ui: { logo: '', primaryColor: '#000000', displayName: 'Bot', locale: 'pt-BR' },
      payment: { enabled: false, provider: 'stripe', currency: 'BRL' },
    }
    vi.mocked(getTenant).mockResolvedValue(ok(config))

    await expect(listManagedOffers(TENANT)).resolves.toMatchObject({
      currency: 'BRL',
      locale: 'pt-BR',
    })

    const response = await evaluateOperationalResponse(
      TENANT,
      'qual o preço na unidade uc da dermatology com miguel-azevedo para first-consultation?',
    )
    expect(response.kind).toBe('confirmed')
    if (response.kind === 'confirmed') {
      expect(response.context).toContain('R$')
      expect(response.context).not.toContain('€')
    }
  })

  it('normalizes catalog currency whitespace and casing', async () => {
    const config: TenantConfig = {
      slug: TENANT,
      persona: { name: 'Bot', systemPrompt: 'test' },
      llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
      rag: { topK: 5, namespace: TENANT },
      ui: { logo: '', primaryColor: '#000000', displayName: 'Bot', locale: 'pt-PT' },
      payment: { enabled: false, provider: 'stripe', currency: ' eur ' },
    }
    vi.mocked(getTenant).mockResolvedValue(ok(config))

    await expect(listManagedOffers(TENANT)).resolves.toMatchObject({ currency: 'EUR' })
  })

  it('surfaces an unavailable tenant config instead of silently formatting prices as EUR', async () => {
    vi.mocked(getTenant).mockResolvedValue(
      err(new AppError(ErrorCode.TENANT_CONFIG_INVALID, 'config missing', 500)),
    )
    await expect(listManagedOffers(TENANT)).rejects.toMatchObject({
      code: ErrorCode.TENANT_CONFIG_INVALID,
    })
  })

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

  it('cancels waitlist entries when an offer is deactivated through the management update service', async () => {
    const offerId = 'uc-dermatology-miguel-first'
    const entryId = await addToWaitlist({
      tenantSlug: TENANT,
      paciente: 'Contacto Humano',
      telefone: '+351900000002',
      offer: {
        offerId,
        unitId: 'uc',
        specialtyId: 'dermatology',
        professionalId: 'miguel-azevedo',
        serviceId: 'first-consultation',
      },
      acceptAnyEligibleUnit: true,
    })

    await expect(
      updateOperationalOfferDetails(TENANT, offerId, { active: false }),
    ).resolves.toMatchObject({
      offer: { active: false },
      cancelledWaitlistEntries: 1,
    })
    await expect(WaitlistModel.findById(entryId).lean().exec()).resolves.toMatchObject({
      status: 'cancelled',
      humanFollowUpRequired: true,
    })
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

  it('returns all homonymous professionals with differentiating specialty context', async () => {
    await upsertOperationalCatalog(TENANT, {
      ...clinicaDemoCatalog,
      professionals: [
        ...clinicaDemoCatalog.professionals,
        { id: 'ana-general', name: 'Dra Ana Silva', specialtyId: 'general-practice', unitIds: ['uc'], active: true },
        { id: 'ana-dermatology', name: 'Dra Ana Silva', specialtyId: 'dermatology', unitIds: ['uc'], active: true },
      ],
    })

    const guardrail = await evaluateOperationalResponse(TENANT, 'quais profissionais são a Dra Ana?')

    expect(guardrail.kind).toBe('ambiguous')
    if (guardrail.kind === 'ambiguous') {
      expect(guardrail.context).toContain('Dra Ana Silva')
      expect(guardrail.context).toContain('Clínica Geral')
      expect(guardrail.context).toContain('Dermatologia')
    }
  })

  it('returns ambiguous units for a partial informational match instead of selecting one', async () => {
    await upsertOperationalCatalog(TENANT, {
      ...clinicaDemoCatalog,
      units: [
        ...clinicaDemoCatalog.units,
        { id: 'uc-lisboa-centro', name: 'Unidade Lisboa Centro', active: true },
        { id: 'uc-lisboa-norte', name: 'Unidade Lisboa Norte', active: true },
      ],
    })

    const guardrail = await evaluateOperationalResponse(TENANT, 'qual unidade tem atendimento em Lisboa?')

    expect(guardrail.kind).toBe('ambiguous')
    if (guardrail.kind === 'ambiguous') {
      expect(guardrail.context).toContain('Unidade Lisboa Centro')
      expect(guardrail.context).toContain('Unidade Lisboa Norte')
    }
  })
})
