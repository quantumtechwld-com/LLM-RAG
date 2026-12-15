export interface Slot {
  id: string
  time: string
  duration: number
}

export function generateSlotsForDate(date: string, professionalId: string): Slot[] {
  const parsed = new Date(`${date}T12:00:00Z`)
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return []
  const weekday = parsed.getUTCDay()
  if (weekday === 0) return []

  const times =
    weekday === 6
      ? ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '13:00', '13:30']
      : [
          '08:00',
          '08:30',
          '09:00',
          '09:30',
          '10:00',
          '10:30',
          '11:00',
          '11:30',
          '14:00',
          '14:30',
          '15:00',
          '15:30',
          '16:00',
          '16:30',
          '17:00',
          '17:30',
        ]

  return times.map((time) => ({
    id: `slot-${date}-${time.replace(':', '')}-${professionalId}`,
    time,
    duration: 30,
  }))
}
