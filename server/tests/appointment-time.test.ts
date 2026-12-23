import { describe, expect, it } from 'vitest'
import { extractStrictTimeSelection, normalizeAppointmentTime } from '../src/utils/appointment-time'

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
})
