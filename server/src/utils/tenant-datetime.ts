import { isValidIanaTimezone } from './iana-timezone'

export class InvalidTenantTimezoneError extends Error {
  constructor(timezone: string | undefined) {
    super(`Invalid tenant timezone: ${timezone ?? 'missing'}`)
    this.name = 'InvalidTenantTimezoneError'
  }
}

function getLocalParts(
  epochMilliseconds: number,
  timezone: string,
): {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
} {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(epochMilliseconds))
  const values = new Map(parts.map((part) => [part.type, Number(part.value)]))
  return {
    year: values.get('year') ?? 0,
    month: values.get('month') ?? 0,
    day: values.get('day') ?? 0,
    hour: values.get('hour') ?? 0,
    minute: values.get('minute') ?? 0,
    second: values.get('second') ?? 0,
  }
}

export function localDateTimeToEpoch(date: string, time: string, timezone: string): number {
  if (!isValidIanaTimezone(timezone)) throw new InvalidTenantTimezoneError(timezone)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    throw new Error('Invalid local date or time')
  }
  const [year, month, day] = date.split('-').map(Number)
  const [hour, minute] = time.split(':').map(Number)
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59
  ) {
    throw new Error('Invalid local date or time')
  }
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute)
  const checkDate = new Date(targetUtc)
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    throw new Error('Invalid calendar date')
  }
  let epoch = targetUtc
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const local = getLocalParts(epoch, timezone)
    const representedUtc = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second,
    )
    epoch = targetUtc - (representedUtc - epoch)
  }
  const resolved = getLocalParts(epoch, timezone)
  if (
    resolved.year !== year ||
    resolved.month !== month ||
    resolved.day !== day ||
    resolved.hour !== hour ||
    resolved.minute !== minute
  ) {
    throw new Error('Local time does not exist in configured timezone')
  }
  return epoch
}

export function localDateBounds(date: string, timezone: string): { start: Date; end: Date } {
  const parsed = new Date(`${date}T12:00:00Z`)
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error('Invalid calendar date')
  }
  parsed.setUTCDate(parsed.getUTCDate() + 1)
  const nextDate = parsed.toISOString().slice(0, 10)
  return {
    start: new Date(localDateTimeToEpoch(date, '00:00', timezone)),
    end: new Date(localDateTimeToEpoch(nextDate, '00:00', timezone)),
  }
}

export function getTenantToday(timezone: string, now = new Date()): string {
  if (!isValidIanaTimezone(timezone)) throw new InvalidTenantTimezoneError(timezone)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const values = new Map(parts.map((part) => [part.type, part.value]))
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`
}
