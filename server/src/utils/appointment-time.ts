export type AppointmentTimeParseResult =
  | { ok: true; time: string }
  | { ok: false; code: 'INVALID_TIME_FORMAT'; message: string }

const TIME_RE = /^(\d{1,2})(?::|\.)(\d{1,2})$/
const HOUR_ONLY_RE = /^(\d{1,2})h$/i
const HOUR_MINUTE_RE = /^(\d{1,2})h(\d{1,2})$/i

/** Normalizes only unambiguous patient-entered times to the application's HH:mm grid. */
export function normalizeAppointmentTime(value: string): AppointmentTimeParseResult {
  const raw = value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '')
  let hour: number
  let minute: number

  if (/^\d{4}$/.test(raw)) {
    hour = Number(raw.slice(0, 2))
    minute = Number(raw.slice(2))
  } else {
    const match = TIME_RE.exec(raw) ?? HOUR_MINUTE_RE.exec(raw)
    if (match) {
      hour = Number(match[1])
      minute = Number(match[2])
    } else {
      const hourOnly = HOUR_ONLY_RE.exec(raw)
      if (!hourOnly) {
        return {
          ok: false,
          code: 'INVALID_TIME_FORMAT',
          message: 'Indique um horário como 10:00 ou 1000.',
        }
      }
      hour = Number(hourOnly[1])
      minute = 0
    }
  }

  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return { ok: false, code: 'INVALID_TIME_FORMAT', message: 'O horário indicado não é válido.' }
  }
  if (minute !== 0 && minute !== 30) {
    return {
      ok: false,
      code: 'INVALID_TIME_FORMAT',
      message: 'Escolha um horário disponível de 30 em 30 minutos.',
    }
  }

  return { ok: true, time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` }
}

/** Returns a normalized time only when the entire turn is a time selection. */
export function extractStrictTimeSelection(
  value: string | undefined,
): AppointmentTimeParseResult | null {
  if (!value) return null
  const raw = value.normalize('NFKC').trim().toLowerCase()
  if (/^\d{6}$/.test(raw) || /\b(?:otp|código|codigo)\b/i.test(raw)) return null
  const candidate = raw.replace(/^(?:às|as|a)\s+/i, '')
  if (!/^(?:\d{1,2}(?::|\.)\d{1,2}|\d{1,2}h(?:\d{1,2})?)$/i.test(candidate)) {
    if (!/^\d{4}$/.test(candidate)) return null
    const hour = Number(candidate.slice(0, 2))
    const minute = Number(candidate.slice(2))
    if (hour > 23 || ![0, 30].includes(minute)) return null
  }
  return normalizeAppointmentTime(candidate)
}

/** Extracts an explicit time embedded in a natural scheduling sentence. */
export function extractNaturalTimeSelection(
  value: string | undefined,
): AppointmentTimeParseResult | null {
  if (!value) return null
  const raw = value.normalize('NFKC').trim().toLowerCase()
  if (/^\d{6}$/.test(raw) || /\b(?:otp|código|codigo)\b/i.test(raw)) return null
  const match = raw.match(/(?:^|\s)(\d{1,2}(?::|\.)\d{1,2}|\d{1,2}h\d{0,2}|\d{4})(?=$|[\s,.;!?])/i)
  if (!match?.[1]) return null
  const candidate = match[1]
  if (/^\d{4}$/.test(candidate)) {
    const hour = Number(candidate.slice(0, 2))
    const minute = Number(candidate.slice(2))
    if (hour > 23 || ![0, 30].includes(minute)) return null
  }
  return normalizeAppointmentTime(candidate)
}
