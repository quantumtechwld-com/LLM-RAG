import { describe, it, expect } from 'vitest'
import {
  toISODate,
  parseISODate,
  getMonthBounds,
  getWeekBounds,
  getWeekDays,
  getMonthDays,
  groupByDate,
  isInHourSlot,
  HOUR_SLOTS,
} from '../calendarUtils'
import type { Appointment } from '@api/admin'

// ─── toISODate ────────────────────────────────────────────────────────────────

describe('toISODate', () => {
  it('formats a date as YYYY-MM-DD', () => {
    expect(toISODate(new Date(2026, 7, 4))).toBe('2026-08-04')
  })

  it('zero-pads single-digit month and day', () => {
    expect(toISODate(new Date(2026, 0, 9))).toBe('2026-01-09')
  })
})

// ─── parseISODate ─────────────────────────────────────────────────────────────

describe('parseISODate', () => {
  it('parses a YYYY-MM-DD string to a local Date', () => {
    const d = parseISODate('2026-08-04')
    expect(d.getFullYear()).toBe(2026)
    expect(d.getMonth()).toBe(7)
    expect(d.getDate()).toBe(4)
  })

  it('round-trips with toISODate', () => {
    const iso = '2026-12-31'
    expect(toISODate(parseISODate(iso))).toBe(iso)
  })
})

// ─── getMonthBounds ───────────────────────────────────────────────────────────

describe('getMonthBounds', () => {
  it('returns first and last day of the month', () => {
    const { from, to } = getMonthBounds(2026, 7) // August 2026
    expect(from).toBe('2026-08-01')
    expect(to).toBe('2026-08-31')
  })

  it('handles February in a non-leap year', () => {
    const { from, to } = getMonthBounds(2026, 1)
    expect(from).toBe('2026-02-01')
    expect(to).toBe('2026-02-28')
  })

  it('handles February in a leap year', () => {
    const { from, to } = getMonthBounds(2024, 1)
    expect(from).toBe('2024-02-01')
    expect(to).toBe('2024-02-29')
  })
})

// ─── getWeekBounds ────────────────────────────────────────────────────────────

describe('getWeekBounds', () => {
  it('returns the Sunday–Saturday range containing the cursor', () => {
    // 2026-08-04 is a Tuesday
    const { from, to } = getWeekBounds(new Date(2026, 7, 4))
    expect(from).toBe('2026-08-02') // Sunday
    expect(to).toBe('2026-08-08')   // Saturday
  })

  it('cursor on Sunday: week starts that same Sunday', () => {
    // 2026-08-02 is a Sunday
    const { from } = getWeekBounds(new Date(2026, 7, 2))
    expect(from).toBe('2026-08-02')
  })

  it('cursor on Saturday: week ends that same Saturday', () => {
    const { to } = getWeekBounds(new Date(2026, 7, 8))
    expect(to).toBe('2026-08-08')
  })
})

// ─── getWeekDays ──────────────────────────────────────────────────────────────

describe('getWeekDays', () => {
  it('returns 7 consecutive days starting Sunday', () => {
    const days = getWeekDays(new Date(2026, 7, 4)) // Tuesday
    expect(days).toHaveLength(7)
    expect(days[0]?.iso).toBe('2026-08-02') // Sunday
    expect(days[6]?.iso).toBe('2026-08-08') // Saturday
  })

  it('each date object matches its iso string', () => {
    const days = getWeekDays(new Date(2026, 7, 4))
    for (const { date, iso } of days) {
      expect(toISODate(date)).toBe(iso)
    }
  })
})

// ─── getMonthDays ─────────────────────────────────────────────────────────────

describe('getMonthDays', () => {
  it('includes all days in the month with inMonth=true', () => {
    const cells = getMonthDays(2026, 7) // August 2026
    const inMonth = cells.filter((c) => c.inMonth)
    expect(inMonth).toHaveLength(31)
    expect(inMonth[0]?.iso).toBe('2026-08-01')
    expect(inMonth[30]?.iso).toBe('2026-08-31')
  })

  it('total cells is a multiple of 7', () => {
    const cells = getMonthDays(2026, 7)
    expect(cells.length % 7).toBe(0)
  })

  it('starts on the Sunday on or before the 1st', () => {
    // 2026-08-01 is a Saturday (getDay()=6), so grid starts 6 days before = 2026-07-26 (Sunday)
    const cells = getMonthDays(2026, 7)
    expect(cells[0]?.date.getDay()).toBe(0) // Sunday
  })
})

// ─── groupByDate ──────────────────────────────────────────────────────────────

describe('groupByDate', () => {
  const appts = [
    { _id: '1', date: '2026-08-04', time: '09:00', status: 'active', paciente: 'A', createdAt: '' },
    { _id: '2', date: '2026-08-04', time: '10:00', status: 'attended', paciente: 'B', createdAt: '' },
    { _id: '3', date: '2026-08-05', time: '09:00', status: 'active', paciente: 'C', createdAt: '' },
  ] as Appointment[]

  it('groups appointments by date', () => {
    const map = groupByDate(appts)
    expect(map.get('2026-08-04')).toHaveLength(2)
    expect(map.get('2026-08-05')).toHaveLength(1)
  })

  it('returns empty map for empty input', () => {
    expect(groupByDate([])).toEqual(new Map())
  })
})

// ─── isInHourSlot ─────────────────────────────────────────────────────────────

describe('isInHourSlot', () => {
  it('matches when appointment hour equals slot hour', () => {
    expect(isInHourSlot('09:30', '09:00')).toBe(true)
    expect(isInHourSlot('09:00', '09:00')).toBe(true)
  })

  it('does not match different hours', () => {
    expect(isInHourSlot('10:00', '09:00')).toBe(false)
  })
})

// ─── HOUR_SLOTS ───────────────────────────────────────────────────────────────

describe('HOUR_SLOTS', () => {
  it('starts at 08:00 and ends at 20:00', () => {
    expect(HOUR_SLOTS[0]).toBe('08:00')
    expect(HOUR_SLOTS[HOUR_SLOTS.length - 1]).toBe('20:00')
  })

  it('has 13 slots', () => {
    expect(HOUR_SLOTS).toHaveLength(13)
  })
})
