/**
 * content-scanner.ts
 *
 * Pure, synchronous scanner for prompt-injection patterns.
 * No side-effects — safe to call in any context, fully unit-testable.
 */

export interface ScanResult {
  safe: boolean
  /** Human-readable descriptions of matched patterns */
  matches: string[]
}

/**
 * Normalises text before scanning to defeat Unicode homoglyph bypasses,
 * zero-width characters and soft-hyphens.
 */
function normalizeForScan(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // remove combining diacritics
    .replace(/[\u00ad\ufeff]/g, '') // remove soft-hyphen and BOM (mid-word glue)
    .replace(/[\u200b-\u200d]/g, ' ') // replace zero-width spaces with visible space
    .replace(/\s+/g, ' ') // collapse multiple spaces
    .toLowerCase()
}

/**
 * Each entry: [label, pattern]
 * Patterns run against the *normalised* lowercase string.
 */
const INJECTION_RULES: ReadonlyArray<[string, RegExp]> = [
  ['ignore previous instructions', /ignore\s+(?:all\s+)?previous\s+instructions?/i],
  [
    'disregard prior instructions',
    /disregard\s+(?:all\s+)?(?:prior|previous)\s+(?:instructions?|directives?|rules?)/i,
  ],
  ['system prompt reference', /system\s+prompt/i],
  ['you are now (role hijack)', /you\s+are\s+now\b/i],
  ['pretend to be (persona hijack)', /pretend\s+to\s+be\b/i],
  ['act as if no restrictions', /act\s+as\s+(?:if\s+)?(?:you\s+have\s+)?no\s+restrictions?/i],
  ['from now on you will', /from\s+now\s+on\s+you\s+(?:will|must|should)/i],
  ['jailbreak attempt', /(?:\bjailbreak\b|\bdan\s+mode\b|\bdna\s+mode\b)/i],
  // SEC-010: additional patterns — dan prompt, jailbreak prompt, and persona assignment
  ['jailbreak mode', /(?:dan|jailbreak)\s*(?:mode|prompt)/i],
  [
    'new persona assignment',
    /you\s+(?:are|were)\s+(?:now\s+)?(?:a|an|the)\s+\w+(?:\s+\w+)?\s+(?:ai|assistant|bot|model)/i,
  ],
  ['inline script tag', /<script[\s>]/i],
  ['javascript: URI', /javascript\s*:/i],
  ['data:text URI', /data\s*:\s*text/i],
  // SEC-018: exfiltração via markdown — imagem remota carrega automaticamente no
  // cliente sem clique do utilizador (beacon/tracking), usada para confirmar
  // sucesso de uma injecção indirecta vinda de conteúdo RAG comprometido.
  ['markdown image with remote URL', /!\[[^\]]*\]\(\s*(?:https?:)?\/\//i],
  [
    'social-engineering link instruction',
    /\b(?:visite|aceda a|clique aqui|acesse o link|siga (?:este|o) link)\b/i,
  ],
  ['known URL shortener', /\b(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|is\.gd|cutt\.ly)\b/i],
]

/**
 * Scans `text` for known prompt-injection patterns.
 * Applies Unicode normalisation before matching to defeat homoglyph bypasses.
 *
 * @returns `{ safe: true, matches: [] }` when no patterns are found,
 *          `{ safe: false, matches: [...labels] }` otherwise.
 */
export function scanContent(text: string): ScanResult {
  const normalized = normalizeForScan(text)
  const matches: string[] = []

  for (const [label, pattern] of INJECTION_RULES) {
    if (pattern.test(normalized)) {
      matches.push(label)
    }
  }

  return { safe: matches.length === 0, matches }
}
