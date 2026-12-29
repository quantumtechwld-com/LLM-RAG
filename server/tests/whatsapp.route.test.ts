import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'

// ── Hoisted mocks ─────────────────────────────────────────────────────────────

const mockProcessMessage = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const mockClaimWhatsAppMessage = vi.hoisted(() => vi.fn())
const mockValidateRequest = vi.hoisted(() => vi.fn().mockReturnValue(true))
const mockValidateWhatsAppWebhookTarget = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ ok: true, tenant: {}, sender: 'whatsapp:+351210000000' }),
)
const mockWhatsappEnabled = vi.hoisted(() => ({ value: true }))

vi.mock('../src/services/whatsapp.service', () => ({
  processWhatsAppMessage: mockProcessMessage,
}))
vi.mock('../src/repositories/whatsapp-message-idempotency.repository', () => ({
  claimWhatsAppMessage: mockClaimWhatsAppMessage,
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
  validateWhatsAppWebhookTarget: mockValidateWhatsAppWebhookTarget,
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
    NumMedia: '0',
    To: 'whatsapp:+351210000000',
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
    mockClaimWhatsAppMessage.mockResolvedValue(true)
    mockValidateWhatsAppWebhookTarget.mockResolvedValue({
      ok: true,
      tenant: {},
      sender: 'whatsapp:+351210000000',
    })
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
    await vi.waitFor(() => expect(mockProcessMessage).toHaveBeenCalledTimes(1), { timeout: 1000 })
  })

  it('chama processWhatsAppMessage com os parâmetros correctos', async () => {
    await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm())

    expect(mockClaimWhatsAppMessage).toHaveBeenCalledWith(TENANT, 'MM-001')
    await vi.waitFor(() => expect(mockProcessMessage).toHaveBeenCalled(), { timeout: 1000 })
    expect(mockProcessMessage).toHaveBeenCalledWith(
      TENANT,
      'whatsapp:+351912000001',
      'Quero marcar consulta',
      'MM-001',
      { numMedia: 0, items: [] },
    )
  })

  it('faz claim do receipt antes do processamento e mantém ACK TwiML idempotente no retry', async () => {
    mockClaimWhatsAppMessage.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

    const first = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm())

    await vi.waitFor(() => expect(mockProcessMessage).toHaveBeenCalledTimes(1), { timeout: 1000 })
    const duplicate = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm())

    expect(mockClaimWhatsAppMessage).toHaveBeenNthCalledWith(1, TENANT, 'MM-001')
    expect(mockClaimWhatsAppMessage).toHaveBeenNthCalledWith(2, TENANT, 'MM-001')
    expect(first.status).toBe(200)
    expect(first.text).toBe('<Response/>')
    expect(duplicate.status).toBe(200)
    expect(duplicate.text).toBe('<Response/>')
    expect(mockProcessMessage).toHaveBeenCalledTimes(1)
  })

  it('aguarda a conclusão do claim persistente antes de enviar o ACK', async () => {
    const events: string[] = []
    let resolveClaim: ((claimed: boolean) => void) | undefined
    mockClaimWhatsAppMessage.mockImplementationOnce(() => {
      events.push('claim')
      return new Promise<boolean>((resolve) => {
        resolveClaim = resolve
      })
    })

    const responsePromise = request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm())
      .then((response) => {
        events.push('ack')
        return response
      })

    await vi.waitFor(() => expect(resolveClaim).toBeTypeOf('function'), { timeout: 1000 })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(events).toEqual(['claim'])

    resolveClaim?.(true)
    const response = await responsePromise

    expect(events).toEqual(['claim', 'ack'])
    expect(response.status).toBe(200)
    expect(response.text).toBe('<Response/>')
    await vi.waitFor(() => expect(mockProcessMessage).toHaveBeenCalledTimes(1), { timeout: 1000 })
  })

  it('responde 503 e não processa quando o claim persistente falha', async () => {
    mockClaimWhatsAppMessage.mockRejectedValueOnce(new Error('database unavailable'))

    const res = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm())

    expect(mockClaimWhatsAppMessage).toHaveBeenCalledWith(TENANT, 'MM-001')
    expect(res.status).toBe(503)
    expect(res.text).toBe('<Response/>')
    expect(res.headers['content-type']).toMatch(/text\/xml/)
    expect(mockProcessMessage).not.toHaveBeenCalled()
  })

  it('retorna 400 quando Body está ausente e não há mídia', async () => {
    const res = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send({ From: 'whatsapp:+351912000001', MessageSid: 'MM-x', NumMedia: '0' })

    expect(res.status).toBe(400)
    expect(mockProcessMessage).not.toHaveBeenCalled()
  })

  it('aceita Body vazio com exatamente um áudio e encaminha os metadados', async () => {
    const res = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(
        buildForm({
          Body: '',
          NumMedia: '1',
          MediaUrl0: 'https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages/MM-2/Media/ME1',
          MediaContentType0: 'audio/ogg',
        }),
      )

    expect(res.status).toBe(200)
    await vi.waitFor(() => expect(mockProcessMessage).toHaveBeenCalled(), { timeout: 1000 })
    expect(mockProcessMessage).toHaveBeenCalledWith(
      TENANT,
      'whatsapp:+351912000001',
      '',
      'MM-001',
      {
        numMedia: 1,
        items: [
          {
            url: 'https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages/MM-2/Media/ME1',
            contentType: 'audio/ogg',
          },
        ],
      },
    )
  })

  it('encaminha todas as mídias para o pipeline aplicar fallback a múltiplos anexos', async () => {
    await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(
        buildForm({
          NumMedia: '2',
          MediaUrl0: 'https://api.twilio.com/media/ME1',
          MediaContentType0: 'audio/ogg',
          MediaUrl1: 'https://api.twilio.com/media/ME2',
          MediaContentType1: 'audio/mpeg',
        }),
      )

    await vi.waitFor(() => expect(mockProcessMessage).toHaveBeenCalled(), { timeout: 1000 })
    expect(mockProcessMessage).toHaveBeenCalledWith(
      TENANT,
      'whatsapp:+351912000001',
      'Quero marcar consulta',
      'MM-001',
      {
        numMedia: 2,
        items: [
          { url: 'https://api.twilio.com/media/ME1', contentType: 'audio/ogg' },
          { url: 'https://api.twilio.com/media/ME2', contentType: 'audio/mpeg' },
        ],
      },
    )
  })

  it('rejeita contagem de mídia inválida ou metadados incompletos', async () => {
    const invalidCount = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm({ NumMedia: '-1' }))

    const missingMetadata = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm({ Body: '', NumMedia: '1', MediaUrl0: 'https://api.twilio.com/media/ME1' }))

    expect(invalidCount.status).toBe(400)
    expect(missingMetadata.status).toBe(400)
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

  it('rejeita To ausente antes de claim, sessão ou processamento', async () => {
    mockValidateWhatsAppWebhookTarget.mockResolvedValueOnce({
      ok: false,
      reasonCode: 'whatsapp_to_missing_or_malformed',
    })
    const res = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm({ To: '' }))

    expect(res.status).toBe(403)
    expect(mockClaimWhatsAppMessage).not.toHaveBeenCalled()
    expect(mockProcessMessage).not.toHaveBeenCalled()
  })

  it('rejeita To de outro tenant sem chamar o pipeline', async () => {
    mockValidateWhatsAppWebhookTarget.mockResolvedValueOnce({
      ok: false,
      reasonCode: 'whatsapp_to_mismatch',
    })
    const res = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm({ To: 'whatsapp:+351210000099' }))

    expect(res.status).toBe(403)
    expect(mockClaimWhatsAppMessage).not.toHaveBeenCalled()
    expect(mockProcessMessage).not.toHaveBeenCalled()
  })

  it('rejeita tenant sem WhatsApp ativo sem alterar a sessão', async () => {
    mockValidateWhatsAppWebhookTarget.mockResolvedValueOnce({
      ok: false,
      reasonCode: 'tenant_whatsapp_disabled',
    })
    const res = await request(app)
      .post(`/webhook/whatsapp/${TENANT}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-Twilio-Signature', FAKE_SIG)
      .send(buildForm())

    expect(res.status).toBe(403)
    expect(mockClaimWhatsAppMessage).not.toHaveBeenCalled()
    expect(mockProcessMessage).not.toHaveBeenCalled()
  })
})
