import type { ICatalogInsuranceCoverage, ICatalogOffer } from '@models/operational-catalog.model'
import { randomUUID } from 'node:crypto'
import { AppError, ErrorCode } from '@core/errors'
import {
  getOperationalCatalog,
  insertOperationalOffer,
  setOperationalOfferActive,
  updateOperationalOffer,
  type OperationalOfferUpdate,
  type OperationalCatalog,
} from '@repositories/operational-catalog.repository'
import { cancelWaitlistEntriesForOffer } from '@repositories/waitlist.repository'
import { isReferenced, resolveCatalogCandidates } from '@utils/catalog-text-matcher'
import { getTenant } from './tenant.service'
import type { CatalogOffersResponse } from '@shared/types'

export interface ActiveOffer extends ICatalogOffer {
  unitName: string
  unitAddress?: string
  specialtyName: string
  professionalName: string
  serviceName: string
}

export interface ExplicitCatalogIntent {
  professionalId?: string
  specialtyId?: string
  unitId?: string
  serviceId?: string
}

/** Extract only unambiguous entities explicitly mentioned in one user turn. */
export function extractExplicitCatalogIntent(
  catalog: OperationalCatalog,
  message: string,
): ExplicitCatalogIntent {
  const professional = resolveCatalogCandidates(catalog.professionals, message, {
    inputType: 'message',
  })
  const specialty = resolveCatalogCandidates(catalog.specialties, message, { inputType: 'message' })
  const unit = resolveCatalogCandidates(catalog.units, message, { inputType: 'message' })
  const service = resolveCatalogCandidates(catalog.services, message, { inputType: 'message' })

  return {
    ...(professional.matches.length === 1 ? { professionalId: professional.matches[0]!.id } : {}),
    ...(specialty.matches.length === 1 ? { specialtyId: specialty.matches[0]!.id } : {}),
    ...(unit.matches.length === 1 ? { unitId: unit.matches[0]!.id } : {}),
    ...(service.matches.length === 1 ? { serviceId: service.matches[0]!.id } : {}),
  }
}

export interface OfferSelection {
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
}

export interface OfferQuote {
  offer: ActiveOffer
  insurer: Pick<ICatalogInsuranceCoverage, 'insurerId' | 'insurerName' | 'coveragePercent'> | null
  privatePriceCents: number
  coverageCents: number
  patientPriceCents: number
}

export type OperationalResponseGuardrail =
  | { kind: 'not-operational' }
  | { kind: 'fallback'; message: string }
  | { kind: 'ambiguous'; context: string }
  | { kind: 'confirmed'; context: string }
  | { kind: 'deferred-to-tool'; context: string }

export interface EvaluateOperationalResponseOptions {
  /**
   * Only when true (tenant has the `agenda` tool enabled) — and only for a message that
   * resolves to a genuinely valid, active catalog offer — real-time availability/booking
   * questions are deferred to the scheduling tool instead of being blocked outright.
   * An invalid combination, missing catalog, or missing offer ALWAYS falls back, regardless
   * of this flag: this option never disables operational fact validation, it only recognises
   * that real-time slot availability is authoritative in the agenda tool, not in the catalog.
   */
  allowAvailabilityToolDeferral?: boolean
}

// Used when: (a) the offer quote fails for a full 4-entity match, or (b) the insurance
// quote lookup fails. Not used for partial matches (those return not-operational or confirmed).
const OPERATIONAL_FALLBACK =
  'Não tenho confirmação suficiente para responder com segurança. Posso verificar as opções registadas ou encaminhar para validação.'
const SUPPORTED_CURRENCIES = new Set(Intl.supportedValuesOf('currency'))

const OPERATIONAL_INTENT_PATTERN =
  /\b(preço|preco|valor|custo|disponibilidade|disponível|disponivel|vaga|agendar|marcar|consulta|unidade|especialidade|seguro|convênio|convenio|waitlist|lista de espera)\b/i
// BUG-CHAT-DOCTOR-NAMES: perguntas do tipo "quais são os médicos de cardiologia" não contêm
// nenhuma palavra de OPERATIONAL_INTENT_PATTERN — sem esta segunda verificação, a mensagem
// nunca chega à lógica de correspondência de especialidade que devolve os nomes dos
// profissionais do catálogo, e o LLM responde apenas com base nos documentos RAG (que nunca
// mencionam nomes de médicos), dizendo "não tenho essa informação".
const PROFESSIONAL_INTENT_PATTERN =
  /\b(médico|medico|médicos|medicos|médica|medica|médicas|medicas|doutor|doutora|profissional|profissionais)\b/i
// CR-003: waitlist/lista de espera precisam do MESMO caminho de fallback/deferred-to-tool que
// disponibilidade/agendamento — o catálogo não tem autoridade sobre posição em lista de espera
// (isso vive em WaitlistModel, exposto apenas via ferramentas de agenda em tempo real).
const AVAILABILITY_OR_BOOKING_INTENT_PATTERN =
  /\b(disponibilidade|disponível|disponivel|vaga|agendar|marcar|waitlist|lista de espera)\b/i

function formatCurrency(cents: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(cents / 100)
}

async function getCurrencyAndLocale(
  tenantSlug: string,
): Promise<{ currency: string; locale: string }> {
  const tenant = await getTenant(tenantSlug)
  if (!tenant.ok) throw tenant.error
  const currency = (tenant.value.payment?.currency ?? 'EUR').trim().toUpperCase()
  if (!SUPPORTED_CURRENCIES.has(currency)) {
    throw new AppError(
      ErrorCode.TENANT_CONFIG_INVALID,
      `Tenant '${tenantSlug}' has an unsupported catalog currency.`,
      500,
      { tenantSlug, currency },
    )
  }
  return {
    currency,
    locale: tenant.value.ui.locale ?? 'pt-PT',
  }
}

export async function evaluateOperationalResponse(
  tenantSlug: string,
  message: string,
  options: EvaluateOperationalResponseOptions = {},
): Promise<OperationalResponseGuardrail> {
  if (!OPERATIONAL_INTENT_PATTERN.test(message) && !PROFESSIONAL_INTENT_PATTERN.test(message)) {
    return { kind: 'not-operational' }
  }

  // CR-001: sem catálogo estruturado para este tenant, não há autoridade de dados operacionais a
  // validar — a mensagem não é bloqueada com fallback; o fluxo normal de RAG/FAQ decide a
  // resposta. Evita penalizar tenants (ex.: cmp) que ainda não têm OperationalCatalogModel.
  const catalog = await getOperationalCatalog(tenantSlug)
  if (!catalog) {
    return { kind: 'not-operational' }
  }
  const { currency, locale } = await getCurrencyAndLocale(tenantSlug)
  const formatPrice = (cents: number): string => formatCurrency(cents, currency, locale)

  const isAvailabilityOrBookingIntent = AVAILABILITY_OR_BOOKING_INTENT_PATTERN.test(message)
  const deferAvailabilityToTool =
    isAvailabilityOrBookingIntent && (options.allowAvailabilityToolDeferral ?? false)

  // The catalog validates offers and commercial facts, not real-time agenda slots.
  // Unless the scheduling tool can take over (deferAvailabilityToTool), never confirm
  // availability/booking from catalog data alone.
  if (isAvailabilityOrBookingIntent && !deferAvailabilityToTool) {
    return { kind: 'fallback', message: OPERATIONAL_FALLBACK }
  }

  const unitResolution = resolveCatalogCandidates(catalog.units, message, { inputType: 'message' })
  const specialtyResolution = resolveCatalogCandidates(catalog.specialties, message, {
    inputType: 'message',
  })
  const professionalResolution = resolveCatalogCandidates(catalog.professionals, message, {
    inputType: 'message',
  })
  const serviceResolution = resolveCatalogCandidates(catalog.services, message, {
    inputType: 'message',
  })

  const ambiguousResolutions = [
    {
      label: 'unidades',
      candidates: unitResolution.candidates,
      ambiguous: unitResolution.ambiguous,
    },
    {
      label: 'especialidades',
      candidates: specialtyResolution.candidates,
      ambiguous: specialtyResolution.ambiguous,
    },
    {
      label: 'profissionais',
      candidates: professionalResolution.candidates,
      ambiguous: professionalResolution.ambiguous,
    },
    {
      label: 'serviços',
      candidates: serviceResolution.candidates,
      ambiguous: serviceResolution.ambiguous,
    },
  ].filter((entry) => entry.ambiguous)

  if (ambiguousResolutions.length > 0) {
    return {
      kind: 'ambiguous',
      context: [
        'DESAMBIGUAÇÃO OBRIGATÓRIA DO CATÁLOGO OPERACIONAL:',
        ...ambiguousResolutions.map((entry) => {
          const details = entry.candidates.map((candidate) => {
            if (entry.label !== 'profissionais') return candidate.name
            const professional = candidate as (typeof catalog.professionals)[number]
            const specialtyName = catalog.specialties.find(
              (s) => s.id === professional.specialtyId,
            )?.name
            const unitNames = catalog.units
              .filter((u) => professional.unitIds.includes(u.id))
              .map((u) => u.name)
              .join(', ')
            return `${professional.name}${specialtyName ? ` — ${specialtyName}` : ''}${unitNames ? ` (${unitNames})` : ''}`
          })
          return `Candidatos de ${entry.label}: ${details.join('; ')}.`
        }),
        'Não escolha nenhum candidato sozinho. Peça ao utilizador que esclareça a opção pretendida antes de responder ou agendar.',
      ].join('\n'),
    }
  }

  const unit = unitResolution.matches[0]
  const specialty = specialtyResolution.matches[0]
  const professional = professionalResolution.matches[0]
  const service = serviceResolution.matches[0]

  if (!unit || !specialty || !professional || !service) {
    if (specialty) {
      const specialtyProfessionals = catalog.professionals.filter(
        (p) => p.active && p.specialtyId === specialty.id,
      )

      // Specialty exists but has no active professionals — the RAG docs already cover this
      // correctly ("nem todas as especialidades estão disponíveis em todas as unidades —
      // confirme pelo 958 300 000"). Let the LLM answer from RAG instead of blocking.
      if (specialtyProfessionals.length === 0) {
        return { kind: 'not-operational' }
      }

      const specialtyUnitIds = new Set(specialtyProfessionals.flatMap((p) => p.unitIds))
      const specialtyUnits = catalog.units.filter((u) => u.active && specialtyUnitIds.has(u.id))
      const firstConsultOffers = catalog.offers.filter(
        (o) => o.active && o.specialtyId === specialty.id && o.serviceId === 'first-consultation',
      )
      const prices = firstConsultOffers.map((o) => o.priceCents)
      const minPrice = prices.length > 0 ? Math.min(...prices) : null
      const maxPrice = prices.length > 0 ? Math.max(...prices) : null
      const priceRange =
        minPrice !== null && maxPrice !== null
          ? minPrice === maxPrice
            ? formatPrice(minPrice)
            : `${formatPrice(minPrice)}–${formatPrice(maxPrice)}`
          : null

      return {
        kind: 'confirmed',
        context: [
          'DADOS DO CATÁLOGO OPERACIONAL — ESPECIALIDADE IDENTIFICADA (contexto parcial):',
          `Especialidade: ${specialty.name}.`,
          `Profissional(is) registado(s) no catálogo: ${specialtyProfessionals.map((p) => p.name).join(', ')}.`,
          specialtyUnits.length > 0
            ? `Unidade(s) onde atende: ${specialtyUnits.map((u) => u.name).join(', ')}.`
            : null,
          priceRange
            ? `Preço de referência da 1ª consulta: ${priceRange} (pagamento particular).`
            : null,
          'Com estes dados CANÓNICOS responde à pergunta do utilizador. Se for para marcar, pede que escolha a unidade.',
          'OBRIGATÓRIO PARA MARCAÇÃO: antes de chamar reservar_consulta, chama SEMPRE listar_opcoes_agenda com a unidade e especialidade escolhidas para obter os IDs canónicos reais (unitId, specialtyId, professionalId, serviceId). Nunca uses nomes como IDs.',
          'Não confirmes disponibilidade de horário ou marcação concluída sem o resultado das ferramentas de agenda.',
        ]
          .filter((line): line is string => line !== null)
          .join('\n'),
      }
    }

    // Nothing resolved — the pattern matched on a generic word (e.g. "consulta", "preço")
    // but the message is not about a specific catalogued entity. Let the LLM answer from RAG.
    return { kind: 'not-operational' }
  }

  const quote = await quoteActiveOfferBySelection(tenantSlug, {
    unitId: unit.id,
    specialtyId: specialty.id,
    professionalId: professional.id,
    serviceId: service.id,
  })
  if (!quote) {
    return { kind: 'fallback', message: OPERATIONAL_FALLBACK }
  }

  // Offer is valid and active, but real-time slot availability and reservation are only
  // authoritative through the scheduling tool calls — never assert them from catalog text.
  if (deferAvailabilityToTool) {
    return {
      kind: 'deferred-to-tool',
      context: [
        'FATOS OPERACIONAIS CANÔNICOS (autoridade para preço, unidade, especialidade, seguro; NÃO para disponibilidade em tempo real):',
        `Oferta ativa: ${quote.offer.id}.`,
        `Unidade: ${quote.offer.unitName}. Especialidade: ${quote.offer.specialtyName}. Profissional: ${quote.offer.professionalName}. Serviço: ${quote.offer.serviceName}.`,
        'A disponibilidade real de horários e a confirmação de reserva só podem vir do resultado das ferramentas buscar_disponibilidade e reservar_consulta.',
        'Nunca afirme vaga, horário livre ou reserva concluída sem o resultado dessas ferramentas.',
      ].join('\n'),
    }
  }

  const requestedInsurance = /\b(seguro|conv[eê]nio)\b/i.test(message)
  const insurer = requestedInsurance
    ? catalog.insuranceCoverages.find(
        (candidate) =>
          candidate.active && isReferenced(message, candidate.insurerId, candidate.insurerName),
      )
    : undefined
  const insuredQuote = await quoteActiveOfferBySelection(
    tenantSlug,
    {
      unitId: unit.id,
      specialtyId: specialty.id,
      professionalId: professional.id,
      serviceId: service.id,
    },
    insurer?.insurerId,
  )

  if (!insuredQuote) {
    return { kind: 'fallback', message: OPERATIONAL_FALLBACK }
  }

  let insuranceFact = 'Nenhum seguro foi confirmado para este pedido.'
  if (requestedInsurance) {
    insuranceFact = insurer
      ? `Seguro parceiro confirmado: ${insuredQuote.insurer?.insurerName}; valor a pagar: ${formatPrice(insuredQuote.patientPriceCents)}.`
      : `O seguro indicado não é parceiro registado; aplica-se pagamento particular de ${formatPrice(insuredQuote.privatePriceCents)}.`
  }

  return {
    kind: 'confirmed',
    context: [
      // CR-003: este ramo nunca passou por disponibilidade/agendamento/waitlist (esses casos
      // retornam 'fallback' ou 'deferred-to-tool' mais acima) — o texto não pode reivindicar
      // autoridade sobre disponibilidade ou lista de espera, que não fazem parte deste deferral.
      'FATOS OPERACIONAIS CANÔNICOS (autoridade para preço, unidade, especialidade e seguro; NÃO para disponibilidade ou lista de espera):',
      `Oferta ativa: ${quote.offer.id}.`,
      `Unidade: ${quote.offer.unitName}. Especialidade: ${quote.offer.specialtyName}. Profissional: ${quote.offer.professionalName}. Serviço: ${quote.offer.serviceName}.`,
      `Preço particular: ${formatPrice(quote.privatePriceCents)}.`,
      insuranceFact,
      'A disponibilidade de vagas e a posição em lista de espera só podem vir do resultado das ferramentas de agenda em tempo real; nunca afirme vaga, horário livre ou posição em lista de espera sem esse resultado.',
      'Não confirme fatos operacionais fora destes dados. Documentos RAG podem apenas explicar informações gerais.',
    ].join('\n'),
  }
}

function resolveActiveOffer(
  catalog: NonNullable<Awaited<ReturnType<typeof getOperationalCatalog>>>,
  offer: ICatalogOffer | undefined,
): ActiveOffer | null {
  if (!offer?.active) return null

  const unit = catalog.units.find((candidate) => candidate.id === offer.unitId && candidate.active)
  const specialty = catalog.specialties.find(
    (candidate) => candidate.id === offer.specialtyId && candidate.active,
  )
  const professional = catalog.professionals.find(
    (candidate) =>
      candidate.id === offer.professionalId &&
      candidate.active &&
      candidate.specialtyId === offer.specialtyId &&
      candidate.unitIds.includes(offer.unitId),
  )
  const service = catalog.services.find(
    (candidate) => candidate.id === offer.serviceId && candidate.active,
  )

  if (!unit || !specialty || !professional || !service) return null

  return {
    ...offer,
    unitName: unit.name,
    ...(unit.address ? { unitAddress: unit.address } : {}),
    specialtyName: specialty.name,
    professionalName: professional.name,
    serviceName: service.name,
  }
}

export async function getActiveOffer(
  tenantSlug: string,
  offerId: string,
): Promise<ActiveOffer | null> {
  const catalog = await getOperationalCatalog(tenantSlug)
  if (!catalog) return null

  return resolveActiveOffer(
    catalog,
    catalog.offers.find((candidate) => candidate.id === offerId),
  )
}

/**
 * F3 — lista todas as ofertas activas (com unidade/especialidade/profissional/serviço
 * resolvidos e activos) do catálogo. Usada pelo formulário de criação manual de consultas
 * no Admin, para que o utilizador escolha directamente uma oferta válida em vez de compor
 * 4 IDs manualmente.
 */
export async function listActiveOffers(tenantSlug: string): Promise<ActiveOffer[]> {
  const catalog = await getOperationalCatalog(tenantSlug)
  if (!catalog) return []

  return catalog.offers
    .map((offer) => resolveActiveOffer(catalog, offer))
    .filter((offer): offer is ActiveOffer => offer !== null)
}

export async function getActiveOfferBySelection(
  tenantSlug: string,
  selection: OfferSelection,
): Promise<ActiveOffer | null> {
  const catalog = await getOperationalCatalog(tenantSlug)
  if (!catalog) return null

  return resolveActiveOffer(
    catalog,
    catalog.offers.find(
      (candidate) =>
        candidate.unitId === selection.unitId &&
        candidate.specialtyId === selection.specialtyId &&
        candidate.professionalId === selection.professionalId &&
        candidate.serviceId === selection.serviceId,
    ),
  )
}

export async function quoteActiveOffer(
  tenantSlug: string,
  offerId: string,
  insurerId?: string,
): Promise<OfferQuote | null> {
  const [catalog, offer] = await Promise.all([
    getOperationalCatalog(tenantSlug),
    getActiveOffer(tenantSlug, offerId),
  ])
  if (!catalog || !offer) return null

  const coverage = insurerId
    ? catalog.insuranceCoverages.find(
        (candidate) => candidate.insurerId === insurerId && candidate.active,
      )
    : undefined
  const coverageCents = coverage
    ? Math.round((offer.priceCents * coverage.coveragePercent) / 100)
    : 0

  return {
    offer,
    insurer: coverage
      ? {
          insurerId: coverage.insurerId,
          insurerName: coverage.insurerName,
          coveragePercent: coverage.coveragePercent,
        }
      : null,
    privatePriceCents: offer.priceCents,
    coverageCents,
    patientPriceCents: offer.priceCents - coverageCents,
  }
}

export async function quoteActiveOfferBySelection(
  tenantSlug: string,
  selection: OfferSelection,
  insurerId?: string,
): Promise<OfferQuote | null> {
  const [catalog, offer] = await Promise.all([
    getOperationalCatalog(tenantSlug),
    getActiveOfferBySelection(tenantSlug, selection),
  ])
  if (!catalog || !offer) return null

  const coverage = insurerId
    ? catalog.insuranceCoverages.find(
        (candidate) => candidate.insurerId === insurerId && candidate.active,
      )
    : undefined
  const coverageCents = coverage
    ? Math.round((offer.priceCents * coverage.coveragePercent) / 100)
    : 0

  return {
    offer,
    insurer: coverage
      ? {
          insurerId: coverage.insurerId,
          insurerName: coverage.insurerName,
          coveragePercent: coverage.coveragePercent,
        }
      : null,
    privatePriceCents: offer.priceCents,
    coverageCents,
    patientPriceCents: offer.priceCents - coverageCents,
  }
}

export async function deactivateOfferAndCancelWaitlist(
  tenantSlug: string,
  offerId: string,
): Promise<{ cancelledWaitlistEntries: number } | null> {
  const updated = await setOperationalOfferActive(tenantSlug, offerId, false)
  if (!updated) return null

  const cancelledWaitlistEntries = await cancelWaitlistEntriesForOffer(tenantSlug, offerId)
  return { cancelledWaitlistEntries }
}

export interface OfferManagementInput {
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
  priceCents: number
  eligibilityRequired: boolean
  returnEligibilityRole: ICatalogOffer['returnEligibilityRole']
}

function assertActiveOfferReferences(
  catalog: NonNullable<Awaited<ReturnType<typeof getOperationalCatalog>>>,
  input: Pick<OfferManagementInput, 'unitId' | 'specialtyId' | 'professionalId' | 'serviceId'>,
): void {
  const unit = catalog.units.find((item) => item.id === input.unitId && item.active)
  const specialty = catalog.specialties.find((item) => item.id === input.specialtyId && item.active)
  const professional = catalog.professionals.find(
    (item) =>
      item.id === input.professionalId &&
      item.active &&
      item.specialtyId === input.specialtyId &&
      item.unitIds.includes(input.unitId),
  )
  const service = catalog.services.find((item) => item.id === input.serviceId && item.active)
  if (!unit || !specialty || !professional || !service) {
    throw new AppError(
      ErrorCode.BAD_REQUEST,
      'A oferta deve referenciar entidades activas e um profissional da unidade e especialidade seleccionadas.',
      400,
    )
  }
}

function assertUniqueOfferSelection(
  catalog: NonNullable<Awaited<ReturnType<typeof getOperationalCatalog>>>,
  selection: Pick<OfferManagementInput, 'unitId' | 'specialtyId' | 'professionalId' | 'serviceId'>,
  excludedOfferId?: string,
): void {
  const duplicate = catalog.offers.some(
    (offer) =>
      offer.id !== excludedOfferId &&
      offer.unitId === selection.unitId &&
      offer.specialtyId === selection.specialtyId &&
      offer.professionalId === selection.professionalId &&
      offer.serviceId === selection.serviceId,
  )
  if (duplicate) {
    throw new AppError(
      ErrorCode.CONFLICT,
      'Já existe uma oferta com esta combinação de unidade, especialidade, profissional e serviço.',
      409,
    )
  }
}

export async function createOperationalOffer(
  tenantSlug: string,
  input: OfferManagementInput,
): Promise<ICatalogOffer> {
  const catalog = await getOperationalCatalog(tenantSlug)
  if (!catalog) {
    throw new AppError(ErrorCode.TENANT_NOT_FOUND, 'Catálogo operacional não encontrado.', 404)
  }
  assertActiveOfferReferences(catalog, input)
  assertUniqueOfferSelection(catalog, input)

  const offer: ICatalogOffer = {
    id: `offer-${randomUUID()}`,
    ...input,
    active: true,
  }
  const inserted = await insertOperationalOffer(tenantSlug, offer)
  if (!inserted) {
    throw new AppError(
      ErrorCode.CONFLICT,
      'Já existe uma oferta com esta combinação de unidade, especialidade, profissional e serviço.',
      409,
    )
  }
  return offer
}

export async function updateOperationalOfferDetails(
  tenantSlug: string,
  offerId: string,
  changes: OperationalOfferUpdate,
): Promise<{ offer: ICatalogOffer; cancelledWaitlistEntries: number }> {
  const catalog = await getOperationalCatalog(tenantSlug)
  if (!catalog) {
    throw new AppError(ErrorCode.TENANT_NOT_FOUND, 'Catálogo operacional não encontrado.', 404)
  }
  const current = catalog.offers.find((offer) => offer.id === offerId)
  if (!current) {
    throw new AppError(ErrorCode.TENANT_NOT_FOUND, 'Oferta não encontrada.', 404)
  }
  const selected = {
    unitId: changes.unitId ?? current.unitId,
    specialtyId: changes.specialtyId ?? current.specialtyId,
    professionalId: changes.professionalId ?? current.professionalId,
    serviceId: changes.serviceId ?? current.serviceId,
  }
  const isDeactivationOnly =
    changes.active === false && Object.keys(changes).every((key) => key === 'active')
  if (!isDeactivationOnly) {
    assertActiveOfferReferences(catalog, selected)
    assertUniqueOfferSelection(catalog, selected, offerId)
  }

  const updated = await updateOperationalOffer(
    tenantSlug,
    offerId,
    changes,
    selected,
    !isDeactivationOnly,
  )
  if (!updated) {
    throw new AppError(
      ErrorCode.CONFLICT,
      'A oferta entrou em conflito com outra oferta ou foi alterada concorrentemente.',
      409,
    )
  }
  const cancelledWaitlistEntries =
    changes.active === false ? await cancelWaitlistEntriesForOffer(tenantSlug, offerId) : 0
  return { offer: updated, cancelledWaitlistEntries }
}

export async function listManagedOffers(
  tenantSlug: string,
): Promise<Omit<CatalogOffersResponse, 'tenant'>> {
  const [catalog, configuration] = await Promise.all([
    getOperationalCatalog(tenantSlug),
    getCurrencyAndLocale(tenantSlug),
  ])
  return {
    offers: catalog?.offers ?? [],
    units: catalog?.units ?? [],
    specialties: catalog?.specialties ?? [],
    professionals: catalog?.professionals ?? [],
    services: catalog?.services ?? [],
    currency: configuration.currency,
    locale: configuration.locale,
  }
}
