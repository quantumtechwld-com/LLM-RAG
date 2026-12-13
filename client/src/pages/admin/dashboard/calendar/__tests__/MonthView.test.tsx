/**
 * Regression test: clicking different days in MonthView must update the day panel.
 * Reproduces: "first click works, second click does not update appointments"
 */
import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import React from 'react'
import { MonthView } from '../MonthView'
import type { Appointment } from '@api/admin'
import { groupByDate } from '../calendarUtils'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { changeLanguage: vi.fn() } }),
}))
vi.mock('@components/ui/badge', () => ({
  Badge: ({ children }: { children: React.ReactNode }) => <span data-testid="badge">{children}</span>,
}))
vi.mock('@lib/utils', () => ({
  cn: (...args: unknown[]) => args.filter(Boolean).join(' '),
}))

const LOCALE = 'pt-PT'

function makeAppt(id: string, date: string, time: string): Appointment {
  return { _id: id, paciente: `Paciente ${id}`, date, time, status: 'active', createdAt: '' }
}

const apptA = makeAppt('a1', '2026-08-10', '09:00')
const apptB = makeAppt('b1', '2026-08-15', '14:00')
const byDate = groupByDate([apptA, apptB])

const baseProps = {
  year: 2026,
  month: 7,
  byDate,
  todayIso: '2026-08-04',
  locale: LOCALE,
  loading: false,
  onSelectDate: vi.fn(),
  onSelectAppointment: vi.fn(),
}

// Queries scoped to the day panel only, bypassing the month grid cells
function panelButtonTexts(container: HTMLElement): string[] {
  const panel = container.querySelector('[data-testid="day-panel"]')
  return Array.from(panel?.querySelectorAll('button') ?? []).map((b) => b.textContent ?? '')
}

describe('MonthView — multiple day changes update panel', () => {
  it('initial state: no appointment buttons in panel', () => {
    const { container } = render(<MonthView {...baseProps} selectedDate="2026-08-04" />)
    expect(panelButtonTexts(container)).toHaveLength(0)
  })

  it('after first prop change to Day A: shows Day A appointment', () => {
    const { container, rerender } = render(<MonthView {...baseProps} selectedDate="2026-08-04" />)
    rerender(<MonthView {...baseProps} selectedDate="2026-08-10" />)
    const texts = panelButtonTexts(container)
    expect(texts.some((t) => t.includes('Paciente a1'))).toBe(true)
    expect(texts.some((t) => t.includes('Paciente b1'))).toBe(false)
  })

  it('REGRESSION: second prop change to Day B shows Day B and removes Day A', () => {
    const { container, rerender } = render(<MonthView {...baseProps} selectedDate="2026-08-04" />)
    // First change (mirrors first day click)
    rerender(<MonthView {...baseProps} selectedDate="2026-08-10" />)
    expect(panelButtonTexts(container).some((t) => t.includes('Paciente a1'))).toBe(true)
    // Second change — this was the broken case in production
    rerender(<MonthView {...baseProps} selectedDate="2026-08-15" />)
    const texts = panelButtonTexts(container)
    expect(texts.some((t) => t.includes('Paciente b1'))).toBe(true)
    expect(texts.some((t) => t.includes('Paciente a1'))).toBe(false)
  })

  it('three consecutive changes all update correctly', () => {
    const { container, rerender } = render(<MonthView {...baseProps} selectedDate="2026-08-04" />)
    rerender(<MonthView {...baseProps} selectedDate="2026-08-10" />)
    expect(panelButtonTexts(container).some((t) => t.includes('Paciente a1'))).toBe(true)
    rerender(<MonthView {...baseProps} selectedDate="2026-08-15" />)
    expect(panelButtonTexts(container).some((t) => t.includes('Paciente b1'))).toBe(true)
    expect(panelButtonTexts(container).some((t) => t.includes('Paciente a1'))).toBe(false)
    rerender(<MonthView {...baseProps} selectedDate="2026-08-10" />)
    expect(panelButtonTexts(container).some((t) => t.includes('Paciente a1'))).toBe(true)
    expect(panelButtonTexts(container).some((t) => t.includes('Paciente b1'))).toBe(false)
  })
})

