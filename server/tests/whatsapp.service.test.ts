import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── Hoisted mocks ─────────────────────────────────────────────────────────────

const mockMessagesCreate = vi.hoisted(() => vi.fn().mockResolvedValue({ sid: 'MM-test' }))
const mockGetTenant = vi.hoisted(() => vi.fn())
const mockRagQuery = vi.hoisted(() => vi.fn())
const mockStreamChat = vi.hoisted(() => vi.fn())
const mockRouteMessage = vi.hoisted(() => vi.fn())
const mockGetHistory = vi.hoisted(() => vi.fn())
const mockAppendMessage = vi.hoisted(() => vi.fn())
const mockFindOrCreate = vi.hoisted(() => vi.fn())
const mockLogWarn = vi.hoisted(() => vi.fn())
const mockLogError = vi.hoisted(() => vi.fn())
const mockLogInfo = vi.hoisted(() => vi.fn())

vi.mock('twilio', () => ({
  default: vi.fn().mockReturnValue({ messages: { create: mockMessagesCreate } }),
}))

vi.mock('../src/services/tenant.service', () => ({ getTenant: mockGetTenant }))
vi.mock('../src/services/rag.service', () => ({ query: mockRagQuery }))
vi.mock('../src/services/llm.service', () => ({ streamChat: mockStreamChat }))
vi.mock('../src/core/agent-router', () => ({ routeMessage: mockRouteMessage }))
vi.mock('../src/repositories/session.repository', () => ({
  getHistory: mockGetHistory,
  appendMessage: mockAppendMessage,
  findOrCreateWhatsAppSession: mockFindOrCreate,
}))
vi.mock('../src/logger', () => ({
  logger: { warn: mockLogWarn, error: mockLogError, info: mockLogInfo, debug: vi.fn() },
}))

import { processWhatsAppMessage } from '../src/services/whatsapp.service'
import type { TenantConfig } from '../../shared/types'

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeConfig(overrides: Partial<TenantConfig> = {}): TenantConfig {
  return {
    slug: 'demo',
    persona: { name: 'Bot', systemPrompt: 'You are a bot.' },
    llm: { model: 'gpt-4o-mini', temperature: 0.7, maxTokens: 512 },
    rag: { topK: 5, namespace: 'demo' },
    ui: { logo: '/logo.svg', primaryColor: '#000', placeholder: '?', displayName: 'Bot' },
    ...overrides,
  }
}

async function* makeGenerator(tokens: string[]) {
  for (const t of tokens) yield { delta: t, done: false }
  yield { delta: '', done: true }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('processWhatsAppMessage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindOrCreate.mockResolvedValue({ sessionId: 'whatsapp:demo:351912000001', actorKey: 'whatsapp:+351912000001' })
    mockGetHistory.mockResolvedValue([])
    mockAppendMessage.mockResolvedValue('created')
    mockRagQuery.mockResolvedValue({ ok: true, value: { context: 'Contexto RAG', chunks: [] } })
  })

  it('envia resposta quando tenant e pipeline funcionam', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockStreamChat.mockResolvedValue({ ok: true, value: makeGenerator(['Olá', '!']) })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Olá', 'MM-001')

    expect(mockMessagesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'whatsapp:+351912000001', body: 'Olá!' }),
    )
    expect(mockAppendMessage).toHaveBeenCalledTimes(2)
  })

  it('não responde quando tenant não existe', async () => {
    mockGetTenant.mockResolvedValue({ ok: false, error: new Error('not found') })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Olá', 'MM-002')

    expect(mockMessagesCreate).not.toHaveBeenCalled()
    expect(mockLogWarn).toHaveBeenCalled()
  })

  it('ignora mensagem duplicada (idempotência)', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockGetHistory.mockResolvedValue([{ role: 'user', content: 'Olá' }])

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Olá', 'MM-003')

    expect(mockStreamChat).not.toHaveBeenCalled()
    expect(mockMessagesCreate).not.toHaveBeenCalled()
    expect(mockLogInfo).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('Duplicate'))
  })

  it('usa routeMessage quando agent.enabled=true', async () => {
    const config = makeConfig({ agent: { enabled: true, intents: [], toolIntents: [] } })
    mockGetTenant.mockResolvedValue({ ok: true, value: config })
    mockRouteMessage.mockResolvedValue({ ok: true, value: makeGenerator(['Resposta']) })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Teste', 'MM-004')

    expect(mockRouteMessage).toHaveBeenCalled()
    expect(mockStreamChat).not.toHaveBeenCalled()
  })

  it('envia mensagem de erro quando pipeline falha', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockStreamChat.mockResolvedValue({ ok: false, error: new Error('LLM error') })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Teste', 'MM-005')

    expect(mockMessagesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringContaining('erro') }),
    )
    expect(mockAppendMessage).not.toHaveBeenCalled()
  })

  it('divide mensagem longa em partes de <= 1600 chars', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    const longText = 'A'.repeat(1700)
    mockStreamChat.mockResolvedValue({ ok: true, value: makeGenerator([longText]) })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Teste', 'MM-006')

    expect(mockMessagesCreate).toHaveBeenCalledTimes(2)
    const calls = mockMessagesCreate.mock.calls as Array<[{ body: string }]>
    for (const [args] of calls) {
      expect(args.body.length).toBeLessThanOrEqual(1600)
    }
  })

  it('continua sem RAG quando ragQuery lança erro', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockRagQuery.mockRejectedValue(new Error('RAG down'))
    mockStreamChat.mockResolvedValue({ ok: true, value: makeGenerator(['OK']) })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Teste', 'MM-007')

    expect(mockStreamChat).toHaveBeenCalled()
    expect(mockMessagesCreate).toHaveBeenCalled()
  })

  it('não guarda mensagens quando resposta LLM está vazia', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockStreamChat.mockResolvedValue({ ok: true, value: makeGenerator([]) })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Teste', 'MM-008')

    expect(mockAppendMessage).not.toHaveBeenCalled()
    expect(mockMessagesCreate).not.toHaveBeenCalled()
  })
})
