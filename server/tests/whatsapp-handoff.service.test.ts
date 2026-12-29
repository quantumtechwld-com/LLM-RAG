import { describe, expect, it } from 'vitest'
import { humanHandoffMessage, humanHandoffSlaDeadline, isTenantWithinHumanHours } from '../src/services/whatsapp-handoff.service'
import type { TenantConfig } from '../../shared/types'

const base: TenantConfig = {
  slug: 'hours-test',
  timezone: 'Europe/Lisbon',
  persona: { name: 'Bot', systemPrompt: 'test' },
  llm: { model: 'test', temperature: 0, maxTokens: 10 },
  rag: { topK: 1, namespace: 'test' },
  ui: { logo: '', primaryColor: '', displayName: 'Test' },
  agent: { enabled: true, humanHandoff: { businessHours: { '1': { open: '09:00', close: '17:00' } } } },
}

describe('WhatsApp human handoff business hours', () => {
  it('uses the tenant IANA timezone rather than the VPS timezone', () => {
    expect(isTenantWithinHumanHours(base, new Date('2026-12-28T09:30:00.000Z'))).toBe(true)
    expect(isTenantWithinHumanHours(base, new Date('2026-12-28T18:30:00.000Z'))).toBe(false)
  })

  it('counts an overnight tenant window correctly', () => {
    const config = { ...base, agent: { enabled: true, humanHandoff: { businessHours: { '1': { open: '22:00', close: '02:00' } } } } }
    expect(isTenantWithinHumanHours(config, new Date('2026-12-28T22:30:00.000Z'))).toBe(true)
  })

  it('returns the configured fallback outside hours and counts SLA in business minutes', () => {
    const config = { ...base, agent: { enabled: true, humanHandoff: { fallbackPhone: '+351210000000', businessHours: { '1': { open: '09:00', close: '17:00' }, '2': { open: '09:00', close: '17:00' } }, slaMinutes: 10 } } }
    expect(humanHandoffMessage(config, new Date('2026-12-28T18:00:00.000Z'))).toContain('+351210000000')
    const deadline = humanHandoffSlaDeadline(config, new Date('2026-12-28T16:55:00.000Z'))
    expect(deadline.toISOString()).toBe('2026-12-29T09:05:00.000Z')
  })
})
