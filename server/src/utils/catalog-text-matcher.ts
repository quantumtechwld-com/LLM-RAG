/**
 * Shared free-text matching helpers for the operational catalog.
 *
 * Extracted so `operational-catalog.service.ts` (guardrail evaluation for free-text chat
 * messages) and `agenda.tool.ts` (`listar_opcoes_agenda`) use the EXACT same normalization
 * and referencing logic — avoiding drift between the two matching paths.
 */

/** Normalizes accents/casing so free-text matching is diacritic- and case-insensitive. */
export function normalizeCatalogText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // strip combining diacritics
    .replace(/[\u2013\u2014]/g, ' ') // en dash (\u2013) and em dash (\u2014) \u2192 space
    .replace(/\s+/g, ' ') // collapse multiple spaces
    .trim()
    .toLocaleLowerCase('pt-PT')
}

/**
 * True when `message` references the given catalog entity — either by its canonical `id`
 * (as a whole word) or by its display `name` (substring match after normalization).
 */
export function isReferenced(message: string, id: string, name: string): boolean {
  const normalizedMessage = normalizeCatalogText(message)
  const normalizedId = normalizeCatalogText(id)
  const escapedId = normalizedId.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
  return (
    new RegExp(String.raw`\b${escapedId}\b`).test(normalizedMessage) ||
    normalizedMessage.includes(normalizeCatalogText(name))
  )
}

/**
 * Alias table: maps common Portuguese professional titles / derived forms (already
 * normalized — no accents, lowercase) to the canonical specialty name fragment
 * (also normalized) that must appear in the specialty's display name.
 *
 * Used by `isReferencedWithAliases` so that a message containing "cardiologista"
 * is treated as a reference to the specialty "Cardiologia" even when the word
 * "cardiologia" itself does not appear verbatim in the message.
 */
const SPECIALTY_ALIASES: Record<string, string> = {
  cardiologista: 'cardiologia',
  pediatra: 'pediatria',
  dermatologista: 'dermatologia',
  ortopedista: 'ortopedia',
  ginecologista: 'ginecologia',
  oftalmologista: 'oftalmologia',
  urologista: 'urologia',
  gastroenterologista: 'gastroenterologia',
  nutricionista: 'nutricao',
  psicologo: 'psicologia',
  psicologa: 'psicologia',
  neurologista: 'neurologia',
  psiquiatra: 'psiquiatria',
  reumatologista: 'reumatologia',
  pneumologista: 'pneumologia',
}

export type CatalogResolutionStatus = 'matched' | 'ambiguous' | 'not_found'
export type CatalogMatchKind = 'exact' | 'alias' | 'partial' | 'none'

export interface CatalogResolution<T> {
  status: CatalogResolutionStatus
  ambiguous: boolean
  candidates: T[]
  matches: T[]
  matchedBy: CatalogMatchKind
}

export type CatalogResolutionInput = 'filter' | 'message'

function aliasMatchesFilter(filter: string, name: string): boolean {
  const normalizedFilter = normalizeCatalogText(filter)
  const normalizedName = normalizeCatalogText(name)
  const target = SPECIALTY_ALIASES[normalizedFilter]
  if (!target) return false
  const escapedTarget = target.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
  return new RegExp(String.raw`\b${escapedTarget}\b`).test(normalizedName)
}

function messagePartiallyReferences(message: string, id: string, name: string): boolean {
  if (isReferenced(message, id, name)) return true

  const messageTokens = new Set(normalizeCatalogText(message).split(/\s+/).filter(Boolean))
  return normalizeCatalogText(name)
    .split(/\s+/)
    .some((token) => token.length >= 3 && messageTokens.has(token))
}

/**
 * Resolves catalog candidates with one precedence rule shared by agenda and informational
 * guardrails: exact ID/name, then a known specialty alias, then a normalized partial match.
 * For message mode, exact means the canonical ID/name is explicitly referenced in the message;
 * partial mode additionally accepts a shared meaningful token, but never silently selects one
 * candidate when several remain.
 */
export function resolveCatalogCandidates<T extends { id: string; name: string }>(
  items: readonly T[],
  input: string | undefined,
  options: { activeOnly?: boolean; inputType?: CatalogResolutionInput } = {},
): CatalogResolution<T> {
  const candidates =
    options.activeOnly === false
      ? [...items]
      : items.filter((item) => {
          return 'active' in item ? Boolean((item as T & { active?: boolean }).active) : true
        })
  const notFound = (matchedBy: CatalogMatchKind = 'none'): CatalogResolution<T> => ({
    status: 'not_found',
    ambiguous: false,
    candidates: [],
    matches: [],
    matchedBy,
  })

  if (!input) {
    return {
      status:
        candidates.length > 1 ? 'ambiguous' : candidates.length === 1 ? 'matched' : 'not_found',
      ambiguous: candidates.length > 1,
      candidates,
      matches: candidates,
      matchedBy: candidates.length > 0 ? 'partial' : 'none',
    }
  }

  const inputType = options.inputType ?? 'filter'
  const exact = candidates.filter((item) =>
    inputType === 'message'
      ? isReferenced(input, item.id, item.name)
      : isExactCatalogMatch(input, item.id, item.name),
  )
  if (exact.length > 0) {
    return {
      status: exact.length > 1 ? 'ambiguous' : 'matched',
      ambiguous: exact.length > 1,
      candidates: exact,
      matches: exact,
      matchedBy: 'exact',
    }
  }

  const aliases = candidates.filter((item) =>
    inputType === 'message'
      ? isReferencedWithAliases(input, item.id, item.name)
      : aliasMatchesFilter(input, item.name),
  )
  if (aliases.length > 0) {
    return {
      status: aliases.length > 1 ? 'ambiguous' : 'matched',
      ambiguous: aliases.length > 1,
      candidates: aliases,
      matches: aliases,
      matchedBy: 'alias',
    }
  }

  const partial = candidates.filter((item) =>
    inputType === 'message'
      ? messagePartiallyReferences(input, item.id, item.name)
      : matchesCatalogFilter(input, item.id, item.name),
  )
  if (partial.length === 0) return notFound('partial')
  return {
    status: partial.length > 1 ? 'ambiguous' : 'matched',
    ambiguous: partial.length > 1,
    candidates: partial,
    matches: partial,
    matchedBy: 'partial',
  }
}

/**
 * Extends `isReferenced` with a Portuguese medical alias table: a message that contains
 * a professional denomination (e.g. "cardiologista") is treated as a reference to the
 * matching canonical specialty (e.g. "Cardiologia") even when the specialty's canonical
 * name does not appear verbatim in the message.
 *
 * `isReferenced` is left unchanged so callers that must not expand to aliases (e.g.
 * insurance lookups and existing tests that assert exact catalog names) continue to
 * behave identically.
 */
export function isReferencedWithAliases(message: string, id: string, name: string): boolean {
  if (isReferenced(message, id, name)) return true

  const normalizedMessage = normalizeCatalogText(message)
  const normalizedName = normalizeCatalogText(name)

  for (const [alias, target] of Object.entries(SPECIALTY_ALIASES)) {
    const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
    if (
      new RegExp(String.raw`\b${escapedAlias}\b`).test(normalizedMessage) &&
      new RegExp(String.raw`\b${target.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}\b`).test(
        normalizedName,
      )
    ) {
      return true
    }
  }

  return false
}

/**
 * True when a short free-text `filter` (as supplied by the LLM to a catalog lookup tool)
 * matches a catalog entity — either as an exact/whole-word match against `id`, or as a
 * substring match in EITHER direction against `name` (filter-in-name for partial name
 * fragments like "norte", name-in-filter for cases where the filter IS the full name).
 */
export function matchesCatalogFilter(filter: string, id: string, name: string): boolean {
  const normalizedFilter = normalizeCatalogText(filter)
  const normalizedId = normalizeCatalogText(id)
  const normalizedName = normalizeCatalogText(name)
  const escapedId = normalizedId.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
  return (
    new RegExp(String.raw`\b${escapedId}\b`).test(normalizedFilter) ||
    normalizedName.includes(normalizedFilter) ||
    normalizedFilter.includes(normalizedName)
  )
}

/**
 * True when `filter` is an EXACT match (after normalization) for the entity's `id` or `name` —
 * as opposed to `matchesCatalogFilter`'s looser substring-in-either-direction test.
 *
 * Used by callers that resolve a filter against a list of candidates (e.g.
 * `resolveCatalogFilter` in `agenda.tool.ts`) to prioritize an exact match over merely partial
 * ones. This matters whenever one catalog entity's name is a substring of another's (e.g.
 * "Psiquiatria" is contained in "Pedopsiquiatria") — `matchesCatalogFilter` alone would report
 * BOTH as matching either filter text, making the pair permanently ambiguous no matter what the
 * caller types (including the canonical id, since it also embeds the shorter name). Prioritizing
 * an exact match resolves this deterministically: `filter="Psiquiatria"` picks only the entity
 * whose name is literally "Psiquiatria", and `filter="Pedopsiquiatria"` (or its id) picks only
 * the entity whose name/id is literally "Pedopsiquiatria" — even though `matchesCatalogFilter`
 * itself still (correctly, for its own looser semantics) reports both as candidates.
 */
export function isExactCatalogMatch(filter: string, id: string, name: string): boolean {
  const normalizedFilter = normalizeCatalogText(filter)
  return (
    normalizedFilter === normalizeCatalogText(id) || normalizedFilter === normalizeCatalogText(name)
  )
}

/** Minimal shape needed from the operational catalog to match a free-text question. */
export interface MatchableCatalog {
  specialties: ReadonlyArray<{ id: string; name: string }>
  services: ReadonlyArray<{ id: string; name: string }>
}

export interface MatchedCatalogEntity {
  entityType: 'specialty' | 'service'
  entityId: string
}

/**
 * T1-01: identifies which catalog entity (if any) a free-text question refers to.
 * Used by the gap-feedback flow (`feedback.route.ts`) to tag a gap chunk with
 * `relatedEntityType`/`relatedEntityId`, enabling generic entity-based invalidation
 * (`deleteGapsByRelatedEntity`) that works regardless of which RAG document/source is
 * textually similar — required because the operational catalog (specialties, services)
 * is a separate source of truth from RAG documents.
 * Checks specialties first (more common in this domain), then services.
 * Returns `undefined` when no catalog is available or no entity is referenced.
 */
export function matchEntityFromQuestion(
  question: string,
  catalog: MatchableCatalog | null | undefined,
): MatchedCatalogEntity | undefined {
  if (!catalog) return undefined

  for (const specialty of catalog.specialties) {
    if (isReferencedWithAliases(question, specialty.id, specialty.name)) {
      return { entityType: 'specialty', entityId: specialty.id }
    }
  }
  for (const service of catalog.services) {
    if (isReferenced(question, service.id, service.name)) {
      return { entityType: 'service', entityId: service.id }
    }
  }
  return undefined
}
