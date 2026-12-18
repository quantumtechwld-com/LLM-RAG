import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockCreate = vi.hoisted(() => vi.fn())
const mockGetTenant = vi.hoisted(() => vi.fn())
const mockEnv = vi.hoisted(() => ({
  WHATSAPP_ENABLED: true,
  TWILIO_ACCOUNT_SID: 'AC-test',
  TWILIO_AUTH_TOKEN: 'token-test',
}))

vi.mock('twilio', () => ({
  default: vi.fn().mockReturnValue({ messages: { create: mockCreate } }),
}))
vi.mock('../src/env', () => ({ env: mockEnv }))
vi.mock('../src/services/tenant.service', () => ({ getTenant: mockGetTenant }))

import { sendTenantWhatsAppMessage, splitWhatsAppMessage } from '../src/services/whatsapp-outbound.service'
import { ok } from '../src/core/result'

beforeEach(() => {
  vi.clearAllMocks()
  mockEnv.WHATSAPP_ENABLED = true
  mockEnv.TWILIO_ACCOUNT_SID = 'AC-test'
  mockEnv.TWILIO_AUTH_TOKEN = 'token-test'
  mockGetTenant.mockResolvedValue(
    ok({
      slug: 'demo',
      persona: { name: 'Bot', systemPrompt: 'test' },
      llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
      rag: { topK: 5, namespace: 'demo' },
      ui: { logo: '/l.svg', primaryColor: '#000', placeholder: '?', displayName: 'Bot' },
      whatsapp: { fromEnv: 'TWILIO_DEMO_WHATSAPP_FROM' },
    }),
  )
  process.env['TWILIO_DEMO_WHATSAPP_FROM'] = '+351210000000'
  mockCreate.mockResolvedValue({ sid: 'SM-outbound-1' })
})

describe('sendTenantWhatsAppMessage', () => {
  it('bloqueia completamente o envio quando WHATSAPP_ENABLED=false', async () => {
    mockEnv.WHATSAPP_ENABLED = false
    await expect(sendTenantWhatsAppMessage('demo', '+351912000001', 'Olá')).rejects.toThrow(/desactivado/i)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('valida texto e número antes de chamar Twilio', async () => {
    await expect(sendTenantWhatsAppMessage('demo', 'not-a-phone', 'Olá')).rejects.toThrow(/número/i)
    await expect(sendTenantWhatsAppMessage('demo', '+351912000001', '   ')).rejects.toThrow(/vazia/i)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('usa o número oficial referenciado pelo tenant e segmenta mensagens longas', async () => {
    const body = 'x'.repeat(1601)
    await expect(sendTenantWhatsAppMessage('demo', '+351912000001', body)).resolves.toEqual({ messageSids: ['SM-outbound-1', 'SM-outbound-1'] })
    expect(mockCreate).toHaveBeenCalledTimes(2)
    expect(mockCreate).toHaveBeenNthCalledWith(1, expect.objectContaining({
      from: 'whatsapp:+351210000000',
      to: 'whatsapp:+351912000001',
      body: expect.any(String),
    }))
  })

  it('propaga falha Twilio sem converter o envio em sucesso', async () => {
    mockCreate.mockRejectedValueOnce(new Error('Twilio timeout'))
    await expect(sendTenantWhatsAppMessage('demo', '+351912000001', 'Olá')).rejects.toThrow('Twilio timeout')
  })
})

describe('splitWhatsAppMessage', () => {
  it('mantém cada segmento no limite de 1600 caracteres', () => {
    const parts = splitWhatsAppMessage('x'.repeat(3201))
    expect(parts.length).toBe(3)
    expect(parts.every((part) => part.length <= 1600)).toBe(true)
  })
})
