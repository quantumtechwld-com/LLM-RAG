import type { Appointment } from '@api/admin'

export function toISODate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function parseISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1)
}

/** Narrow weekday labels starting on Sunday, computed for the given locale. */
export function getWeekdayLabels(locale: string): string[] {
  const fmt = new Intl.DateTimeFormat(locale, { weekday: 'narrow' })
  // 2024-01-07 is a Sunday — anchors the 7-day sequence
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2024, 0, 7 + i)))
}

export function getMonthBounds(year: number, month: number): { from: string; to: string } {
  return {
    from: toISODate(new Date(year, month, 1)),
    to: toISODate(new Date(year, month + 1, 0)),
  }
}

/** Returns Sun–Sat bounds for the week containing `cursor`. */
export function getWeekBounds(cursor: Date): { from: string; to: string } {
  const sunday = new Date(cursor)
  sunday.setDate(cursor.getDate() - cursor.getDay())
  const saturday = new Date(sunday)
  saturday.setDate(sunday.getDate() + 6)
  return { from: toISODate(sunday), to: toISODate(saturday) }
}

/** 7 cells (Sun–Sat) for the week containing `cursor`. */
export function getWeekDays(cursor: Date): Array<{ date: Date; iso: string }> {
  const sunday = new Date(cursor)
  sunday.setDate(cursor.getDate() - cursor.getDay())
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(sunday)
    d.setDate(sunday.getDate() + i)
    return { date: new Date(d), iso: toISODate(d) }
  })
}

export function getAgendaBounds(from: Date): { from: string; to: string } {
  const end = new Date(from)
  end.setDate(from.getDate() + 29)
  return { from: toISODate(from), to: toISODate(end) }
}

export interface MonthCell {
  date: Date
  iso: string
  inMonth: boolean
}

export function getMonthDays(year: number, month: number): MonthCell[] {
  const first = new Date(year, month, 1)
  const last = new Date(year, month + 1, 0)
  const gridStart = new Date(first)
  gridStart.setDate(first.getDate() - first.getDay())
  const gridEnd = new Date(last)
  gridEnd.setDate(last.getDate() + (6 - last.getDay()))

  const cells: MonthCell[] = []
  for (const d = new Date(gridStart); d <= gridEnd; d.setDate(d.getDate() + 1)) {
    cells.push({ date: new Date(d), iso: toISODate(d), inMonth: d.getMonth() === month })
  }
  return cells
}

export function groupByDate(appointments: Appointment[]): Map<string, Appointment[]> {
  const map = new Map<string, Appointment[]>()
  for (const appt of appointments) {
    const list = map.get(appt.date) ?? []
    list.push(appt)
    map.set(appt.date, list)
  }
  return map
}

/** True when appointment.time falls within the given "HH:00" hour slot. */
export function isInHourSlot(appointmentTime: string, slotHour: string): boolean {
  return appointmentTime.split(':')[0] === slotHour.split(':')[0]
}

/** Hour labels 08:00 → 20:00 for the time grid. */
export const HOUR_SLOTS: readonly string[] = Array.from(
  { length: 13 },
  (_, i) => `${String(i + 8).padStart(2, '0')}:00`,
)

export const STATUS_DOT: Record<string, string> = {
  active: 'bg-blue-500',
  attended: 'bg-green-500',
  no_show: 'bg-red-500',
  cancelled: 'bg-gray-400',
  pending_payment: 'bg-yellow-500',
}

export const STATUS_BLOCK: Record<string, string> = {
  active: 'bg-blue-50 border-blue-200 text-blue-800',
  attended: 'bg-green-50 border-green-200 text-green-800',
  no_show: 'bg-red-50 border-red-200 text-red-800',
  cancelled: 'bg-gray-50 border-gray-200 text-gray-500',
  pending_payment: 'bg-yellow-50 border-yellow-200 text-yellow-800',
}
