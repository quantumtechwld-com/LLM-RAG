import { describe, expect, it } from 'vitest'
import {
  extractNaturalTimeSelection,
  extractStrictTimeSelection,
  normalizeAppointmentTime,
} from '../src/utils/appointment-time'

describe('appointment time normalization', () => {
  it.each([
    ['10:00', '10:00'],
    ['1000', '10:00'],
    ['10:0', '10:00'],
    ['10.00', '10:00'],
    ['10h', '10:00'],
    ['10h30', '10:30'],
    ['1400', '14:00'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeAppointmentTime(input)).toEqual({ ok: true, time: expected })
  })

  it.each(['10:15', '14:45', '254955', 'telefone', '2026-12-24'])('%s is rejected', (input) => {
    expect(normalizeAppointmentTime(input).ok).toBe(false)
  })

  it('recognizes only a complete time-selection turn', () => {
    expect(extractStrictTimeSelection('1000')).toMatchObject({ ok: true, time: '10:00' })
    expect(extractStrictTimeSelection('às 14h')).toMatchObject({ ok: true, time: '14:00' })
    expect(extractStrictTimeSelection('quanto custa às 10h?')).toBeNull()
    expect(extractStrictTimeSelection('254955')).toBeNull()
    expect(extractStrictTimeSelection('2026')).toBeNull()
    expect(extractStrictTimeSelection('1000')).toMatchObject({ ok: true, time: '10:00' })
    expect(extractStrictTimeSelection('10:15')).toMatchObject({
      ok: false,
      code: 'INVALID_TIME_FORMAT',
    })
  })

  it.each([
    ['pode ser às 16:00', '16:00'],
    ['quero marcar, pode ser 16h', '16:00'],
    ['às 14.30, por favor', '14:30'],
    ['quero com a Dra. Ana Monteiro às 16:00', '16:00'],
    ['pode ser às 00:00', '00:00'],
    ['pode ser à 01:00', '01:00'],
  ])('extracts %s from a natural scheduling sentence', (input, expected) => {
    expect(extractNaturalTimeSelection(input)).toEqual({ ok: true, time: expected })
  })

  it('does not interpret OTP or a year as a natural appointment time', () => {
    expect(extractNaturalTimeSelection('756011')).toBeNull()
    expect(extractNaturalTimeSelection('2026')).toBeNull()
  })

  it('rejects natural years and off-grid times without turning them into appointments', () => {
    expect(extractNaturalTimeSelection('o ano é 2026')).toBeNull()
    expect(extractNaturalTimeSelection('pode ser às 10:15')).toMatchObject({
      ok: false,
      code: 'INVALID_TIME_FORMAT',
    })
  })
})
