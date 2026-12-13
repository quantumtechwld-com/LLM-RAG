import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'

// ── Hoisted mocks ─────────────────────────────────────────────────────────────

const mockProcessMessage = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const mockValidateRequest = vi.hoisted(() => vi.fn().mockReturnValue(true))
const mockWhatsappEnabled = vi.hoisted(() => ({ value: true }))

vi.mock('../src/services/whatsapp.service', () => ({
  processWhatsAppMessage: mockProcessMessage,
}))
vi.mock('twilio', () => {
  // validateRequest is a property on the default export in the real Twilio SDK
  const twilioFn = vi.fn().mockReturnValue({})
  twilioFn.validateRequest = mockValidateRequest
  return { default: twilioFn }
})
vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: vi.fn() },
    chat: { completions: { create: vi.fn() } },
  })),
}))
vi.mock('../src/services/tenant.service', () => ({
  getTenant: vi.fn(),
  evictTenantCache: vi.fn(),
}))
vi.mock('../src/env', () => ({
  env: new Proxy({} as Record<string, unknown>, {
    get(_t, prop) {
      if (prop === 'WHATSAPP_ENABLED') return mockWhatsappEnabled.value
      if (prop === 'TWILIO_AUTH_TOKEN') return 'test-token'
      if (prop === 'TWILIO_ACCOUNT_SID') return 'ACtest'
      if (prop === 'TWILIO_WHATSAPP_FROM') return '+351210000000'
      if (prop === 'NODE_ENV') return 'test'
      if (prop === 'CORS_ORIGIN') return 'http://localhost:5173'
      return undefined
    },
  }),
}))

import { createApp } from '../src/app'

const app = createApp()
const TENANT = 'wh-route-test'

function buildForm(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    From: 'whatsapp:+351912000001',
    Body: 'Quero marcar consulta',
    MessageSid: 'MM-001',
    ...overrides,
  }
}

const FAKE_SIG = 'fake-valid-sig'

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('POST /webhook/whatsapp/:tenant', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWhatsappEnabled.value = true
    mockValidateRequest.mockReturnValue(true)
    mockProcessMessage.mockResolvedValue(undefined)
  })

  it('responde 200 TwiML imediatamente', async () => {
    const res = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm())

    expect(res.status).toBe(200)
    expect(res.text).toBe('<Response/>')
    expect(res.headers['content-type']).toMatch(/text\/xml/)
  })

  it('chama processWhatsAppMessage com os parâmetros correctos', async () => {
    await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm())

    await vi.waitFor(() => expect(mockProcessMessage).toHaveBeenCalled(), { timeout: 1000 })
    expect(mockProcessMessage).toHaveBeenCalledWith(
      TENANT,
      'whatsapp:+351912000001',
      'Quero marcar consulta',
      'MM-001',
    )
  })

  it('retorna 400 quando Body está ausente', async () => {
    const res = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send({ From: 'whatsapp:+351912000001', MessageSid: 'MM-x' })

    expect(res.status).toBe(400)
    expect(mockProcessMessage).not.toHaveBeenCalled()
  })

  it('retorna 400 quando From não tem prefixo whatsapp:', async () => {
    const res = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm({ From: '+351912000001' }))

    expect(res.status).toBe(400)
  })

  it('retorna 403 quando assinatura Twilio é inválida', async () => {
    mockValidateRequest.mockReturnValueOnce(false)

    const res = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', 'bad-sig')
      .send(buildForm())

    expect(res.status).toBe(403)
    expect(mockProcessMessage).not.toHaveBeenCalled()
  })

  it('retorna 404 quando WHATSAPP_ENABLED=false', async () => {
    mockWhatsappEnabled.value = false

    const res = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm())

    expect(res.status).toBe(404)
    expect(mockProcessMessage).not.toHaveBeenCalled()
  })
})
