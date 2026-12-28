const PHONE_RE = /(?:\+?\d[\d\s().-]{7,}\d)/
const NAME_RE = /^\p{L}+(?:[ '\u2019-]\p{L}+){1,5}$/u

function cleanName(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .replace(/^[,:;-]+|[,:;-]+$/g, '')
    .trim()
}

export function normalizePatientName(value: string): string {
  return cleanName(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

export function patientNamesMatch(left: string, right: string): boolean {
  return normalizePatientName(left) === normalizePatientName(right)
}

/** Extract a name only from the name+phone turn that starts OTP. */
export function extractPatientNameFromOtpTurn(text: string | undefined): string | null {
  if (!text) return null
  const match = PHONE_RE.exec(text)
  if (!match || match.index === undefined) return null
  const prefix = text.slice(0, match.index)
  const name = cleanName(prefix)
    .replace(/^(?:meu\s+nome\s+(?:e|é)|o\s+meu\s+nome\s+(?:e|é)|nome\s*:|sou)\s*/i, '')
    .replace(/[,:;]+$/, '')
    .trim()
  return NAME_RE.test(name) ? name : null
}

/** Extract a standalone name after OTP when an old session has no saved name. */
export function extractStandalonePatientName(text: string | undefined): string | null {
  if (!text) return null
  const name = cleanName(text)
  if (!NAME_RE.test(name)) return null
  if (/^(?:sim|nao|não|prossiga|ok|confirmo|amanh[ãa]|hoje)$/i.test(name)) return null
  return name
}
