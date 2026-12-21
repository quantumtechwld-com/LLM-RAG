import { describe, expect, it } from 'vitest'
import {
  InvalidTenantTimezoneError,
  localDateBounds,
  localDateTimeToEpoch,
} from '../src/utils/tenant-datetime'

describe('tenant IANA datetime conversion', () => {
  it('uses the local midnight and next local midnight in Sao Paulo', () => {
    const bounds = localDateBounds('2026-07-06', 'America/Sao_Paulo')
    expect(bounds.start.toISOString()).toBe('2026-07-06T03:00:00.000Z')
    expect(bounds.end.toISOString()).toBe('2026-07-07T03:00:00.000Z')
  })

  it('resolves Lisbon DST with the tenant offset', () => {
    expect(localDateTimeToEpoch('2026-03-29', '10:00', 'Europe/Lisbon')).toBe(
      Date.parse('2026-03-29T09:00:00.000Z'),
    )
    expect(localDateTimeToEpoch('2026-03-28', '10:00', 'Europe/Lisbon')).toBe(
      Date.parse('2026-03-28T10:00:00.000Z'),
    )
  })

  it('rejects invalid IANA zones instead of falling back to the VPS timezone', () => {
    expect(() => localDateBounds('2026-07-06', 'not/a-timezone')).toThrow(
      InvalidTenantTimezoneError,
    )
  })
})
