import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Message, TenantConfig } from '../src/../../shared/types'

// All dependencies mocked at module level before import
const mockClassifyIntent = vi.hoisted(() => vi.fn())
const mockCompressHistory = vi.hoisted(() => vi.fn())
const mockEscalate = vi.hoisted(() => vi.fn())
const mockStreamChat = vi.hoisted(() => vi.fn())
const mockHandleScheduling = vi.hoisted(() => vi.fn())
const mockHandleFAQ = vi.hoisted(() => vi.fn())
const mockHandleComplaint = vi.hoisted(() => vi.fn())
const mockGetSessionJourney = vi.hoisted(() => vi.fn())
const mockRequestWhatsAppHumanHandoff = vi.hoisted(() => vi.fn())
const mockClaimWhatsAppHandoffNotification = vi.hoisted(() => vi.fn())
const mockClaimWhatsAppLowConfidenceAlert = vi.hoisted(() => vi.fn())
const mockNotifyHumanHandoffByEmail = vi.hoisted(() => vi.fn())

vi.mock('../src/agents/triage.agent', () => ({ classifyIntent: mockClassifyIntent }))
vi.mock('../src/services/memory.service', () => ({ compressHistory: mockCompressHistory }))
vi.mock('../src/services/escalation.service', () => ({ escalate: mockEscalate }))
vi.mock('../src/services/llm.service', () => ({ streamChat: mockStreamChat }))
vi.mock('../src/agents/scheduling.agent', () => ({ handleScheduling: mockHandleScheduling }))
vi.mock('../src/agents/faq.agent', () => ({ handleFAQ: mockHandleFAQ }))
vi.mock('../src/agents/complaint.agent', () => ({ handleComplaint: mockHandleComplaint }))
vi.mock('../src/repositories/session.repository', () => ({ getSessionJourney: mockGetSessionJourney, requestWhatsAppHumanHandoff: mockRequestWhatsAppHumanHandoff, claimWhatsAppHandoffNotification: mockClaimWhatsAppHandoffNotification, claimWhatsAppLowConfidenceAlert: mockClaimWhatsAppLowConfidenceAlert }))
vi.mock('../src/services/whatsapp-handoff.service', () => ({ humanHandoffMessage: () => 'Pedido recebido', humanHandoffSlaDeadline: () => new Date(Date.now() + 600000), notifyHumanHandoffByEmail: mockNotifyHumanHandoffByEmail }))
vi.mock('../src/models/audit-log.model', () => ({ AuditLogModel: { create: vi.fn() } }))

import { routeMessage } from '../src/core/agent-router'

const MESSAGES: Message[] = [{ role: 'user', content: 'Hello' }]
const CONTEXT = ''

const BASE_CONFIG: TenantConfig = {
  slug: 'test-tenant',
  persona: { name: 'Test', systemPrompt: 'You are Test.' },
  llm: { model: 'gpt-4o-mini', temperature: 0.5, maxTokens: 1024 },
  rag: { topK: 3, namespace: 'test' },
  ui: { logo: '', primaryColor: '#000', placeholder: '', displayName: 'Test' },
  agent: {
    enabled: true,
    escalationPhone: '+351910000000',
    confidenceThreshold: 0.4,
    memoryMaxTokens: 3000,
  },
}

const MOCK_RESULT = { ok: true as const, value: (async function* () { yield { delta: '', done: true } })() }

beforeEach(() => {
  vi.clearAllMocks()
  mockCompressHistory.mockResolvedValue(MESSAGES)
  mockEscalate.mockResolvedValue(undefined)
  mockHandleScheduling.mockResolvedValue(MOCK_RESULT)
  mockHandleFAQ.mockResolvedValue(MOCK_RESULT)
  mockHandleComplaint.mockResolvedValue(MOCK_RESULT)
  mockStreamChat.mockResolvedValue(MOCK_RESULT)
  mockGetSessionJourney.mockResolvedValue(null)
  mockRequestWhatsAppHumanHandoff.mockResolvedValue({ transitioned: true, session: {} })
  mockClaimWhatsAppHandoffNotification.mockResolvedValue(true)
  mockClaimWhatsAppLowConfidenceAlert.mockResolvedValue(true)
  mockNotifyHumanHandoffByEmail.mockResolvedValue(true)
})

describe('routeMessage — intent routing', () => {
  it('routes scheduling intent to handleScheduling', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'scheduling', confidence: 0.9, reasoning: 'booking' })
    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)
    expect(mockHandleScheduling).toHaveBeenCalledOnce()
    expect(mockHandleFAQ).not.toHaveBeenCalled()
    expect(mockHandleComplaint).not.toHaveBeenCalled()
  })

  it('routes faq intent to handleFAQ', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'faq', confidence: 0.85, reasoning: 'question' })
    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)
    expect(mockHandleFAQ).toHaveBeenCalledOnce()
  })

  it('routes complaint intent to handleComplaint', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'complaint', confidence: 0.8, reasoning: 'complaint' })
    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)
    expect(mockHandleComplaint).toHaveBeenCalledOnce()
  })

  it('routes escalation intent to handleComplaint', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'escalation', confidence: 0.9, reasoning: 'human request' })
    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)
    expect(mockHandleComplaint).toHaveBeenCalledOnce()
  })

  it('routes unknown intent to handleFAQ as fallback', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'some_unknown_intent', confidence: 0.7, reasoning: 'unknown' })
    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)
    expect(mockHandleFAQ).toHaveBeenCalledOnce()
  })

  it('passes the classified intent to the specialist agent', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'scheduling', confidence: 0.9, reasoning: 'booking' })
    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)
    expect(mockHandleScheduling).toHaveBeenCalledWith(
      MESSAGES,
      CONTEXT,
      BASE_CONFIG,
      undefined,
      'scheduling',
      undefined,
      undefined,
      undefined,
      undefined,
    )
  })
})

describe('routeMessage — escalation', () => {
  it('cria waiting_human e devolve resposta imediata no WhatsApp para pedido explícito', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'escalation', confidence: 0.9, reasoning: 'pedido humano' })
    const config: TenantConfig = { ...BASE_CONFIG, agent: { ...BASE_CONFIG.agent!, humanHandoff: { enabled: true } } }
    const result = await routeMessage(MESSAGES, CONTEXT, config, undefined, 'session-1', undefined, undefined, 'whatsapp')
    expect(result.ok).toBe(true)
    expect(mockRequestWhatsAppHumanHandoff).toHaveBeenCalledOnce()
    expect(mockEscalate).not.toHaveBeenCalled()
    if (result.ok) expect((await result.value.next()).value).toMatchObject({ delta: 'Pedido recebido', done: false })
  })

  it('mantém o bot activo quando a confiança é baixa no WhatsApp', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'faq', confidence: 0.2, reasoning: 'incerto' })
    await routeMessage(MESSAGES, CONTEXT, { ...BASE_CONFIG, agent: { ...BASE_CONFIG.agent!, humanHandoff: { enabled: true } } }, undefined, 'session-2', undefined, undefined, 'whatsapp')
    expect(mockRequestWhatsAppHumanHandoff).not.toHaveBeenCalled()
    expect(mockHandleFAQ).toHaveBeenCalledOnce()
  })

  it('triggers escalation when confidence is below threshold', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'faq', confidence: 0.2, reasoning: 'low confidence' })
    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)
    // escalate is fire-and-forget — wait for it
    await vi.waitFor(() => expect(mockEscalate).toHaveBeenCalledOnce())
  })

  it('triggers escalation when intent is the escalation intent', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'escalation', confidence: 0.9, reasoning: 'explicit' })
    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)
    await vi.waitFor(() => expect(mockEscalate).toHaveBeenCalledOnce())
  })

  it('does not trigger escalation when confidence is above threshold', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'faq', confidence: 0.8, reasoning: 'high confidence' })
    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)
    await new Promise((r) => setTimeout(r, 20))
    expect(mockEscalate).not.toHaveBeenCalled()
  })

  it('does not trigger escalation when escalationPhone is not configured', async () => {
    const config: TenantConfig = { ...BASE_CONFIG, agent: { enabled: true, confidenceThreshold: 0.4 } }
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'faq', confidence: 0.1, reasoning: 'low' })
    await routeMessage(MESSAGES, CONTEXT, config, undefined)
    await new Promise((r) => setTimeout(r, 20))
    expect(mockEscalate).not.toHaveBeenCalled()
  })
})

describe('routeMessage — generic config (toolIntents, escalationIntent)', () => {
  it('routes custom toolIntents to handleScheduling', async () => {
    const config: TenantConfig = {
      ...BASE_CONFIG,
      agent: { ...BASE_CONFIG.agent!, toolIntents: ['returns'], escalationPhone: undefined },
    }
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'returns', confidence: 0.9, reasoning: 'return' })
    await routeMessage(MESSAGES, CONTEXT, config, undefined)
    expect(mockHandleScheduling).toHaveBeenCalledOnce()
  })

  it('respects custom escalationIntent', async () => {
    const config: TenantConfig = {
      ...BASE_CONFIG,
      agent: { ...BASE_CONFIG.agent!, escalationIntent: 'human_needed' },
    }
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'human_needed', confidence: 0.9, reasoning: 'human' })
    await routeMessage(MESSAGES, CONTEXT, config, undefined)
    // human_needed should route to handleComplaint (escalation → complaint)
    expect(mockHandleComplaint).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(mockEscalate).toHaveBeenCalledOnce())
  })
})

describe('routeMessage — triage failure fallback', () => {
  it('falls back to direct streamChat when classifyIntent throws', async () => {
    mockClassifyIntent.mockRejectedValueOnce(new Error('triage error'))
    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)
    expect(mockStreamChat).toHaveBeenCalledOnce()
    expect(mockHandleScheduling).not.toHaveBeenCalled()
    expect(mockHandleFAQ).not.toHaveBeenCalled()
  })
})

describe('routeMessage — memory compression', () => {
  it('compresses history before classifying intent', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'faq', confidence: 0.8, reasoning: 'test' })
    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)
    expect(mockCompressHistory).toHaveBeenCalledWith(MESSAGES, BASE_CONFIG, 3000)
  })

  it('passes compressed messages to classifyIntent', async () => {
    const compressed: Message[] = [{ role: 'user', content: 'compressed' }]
    mockCompressHistory.mockResolvedValueOnce(compressed)
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'faq', confidence: 0.8, reasoning: 'test' })
    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)
    expect(mockClassifyIntent).toHaveBeenCalledWith(compressed, BASE_CONFIG)
  })
})

describe('routeMessage — journey-aware override (BUG-FIX 2026-07-24)', () => {
  it('overrides a non-scheduling classification to scheduling when journey stage is otp_pending', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'faq', confidence: 0.9, reasoning: 'ambiguous reply' })
    mockGetSessionJourney.mockResolvedValueOnce({ currentStage: 'otp_pending', startedAt: new Date(), lastUpdatedAt: new Date() })

    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined, 'session-1')

    expect(mockHandleScheduling).toHaveBeenCalledOnce()
    expect(mockHandleFAQ).not.toHaveBeenCalled()
  })

  it('overrides a non-scheduling classification to scheduling when journey stage is otp_verified', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'complaint', confidence: 0.9, reasoning: 'ambiguous reply' })
    mockGetSessionJourney.mockResolvedValueOnce({ currentStage: 'otp_verified', startedAt: new Date(), lastUpdatedAt: new Date() })

    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined, 'session-1')

    expect(mockHandleScheduling).toHaveBeenCalledOnce()
    expect(mockHandleComplaint).not.toHaveBeenCalled()
  })

  it('does not override when journey stage is started', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'faq', confidence: 0.9, reasoning: 'question' })
    mockGetSessionJourney.mockResolvedValueOnce({ currentStage: 'started', startedAt: new Date(), lastUpdatedAt: new Date() })

    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined, 'session-1')

    expect(mockHandleFAQ).toHaveBeenCalledOnce()
    expect(mockHandleScheduling).not.toHaveBeenCalled()
  })

  it('does not override when journey stage is appointment_reserved', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'faq', confidence: 0.9, reasoning: 'question' })
    mockGetSessionJourney.mockResolvedValueOnce({ currentStage: 'appointment_reserved', startedAt: new Date(), lastUpdatedAt: new Date() })

    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined, 'session-1')

    expect(mockHandleFAQ).toHaveBeenCalledOnce()
    expect(mockHandleScheduling).not.toHaveBeenCalled()
  })

  it('does not query the journey when the classified intent is already a toolIntent', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'scheduling', confidence: 0.9, reasoning: 'booking' })

    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined, 'session-1')

    expect(mockGetSessionJourney).not.toHaveBeenCalled()
    expect(mockHandleScheduling).toHaveBeenCalledOnce()
  })

  it('does not override when there is no session (no sessionId provided)', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'faq', confidence: 0.9, reasoning: 'question' })

    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined)

    expect(mockGetSessionJourney).not.toHaveBeenCalled()
    expect(mockHandleFAQ).toHaveBeenCalledOnce()
  })

  it('keeps the original classification when the journey lookup itself fails', async () => {
    mockClassifyIntent.mockResolvedValueOnce({ intent: 'faq', confidence: 0.9, reasoning: 'question' })
    mockGetSessionJourney.mockRejectedValueOnce(new Error('db unavailable'))

    await routeMessage(MESSAGES, CONTEXT, BASE_CONFIG, undefined, 'session-1')

    expect(mockHandleFAQ).toHaveBeenCalledOnce()
    expect(mockHandleScheduling).not.toHaveBeenCalled()
  })
})
