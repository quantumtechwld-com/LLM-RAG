import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Message, TenantConfig } from '../../shared/types'
import type { ClassificationResult } from '../src/agents/triage.agent'

// Mock notification.service so no real Twilio calls
const mockSendAlert = vi.hoisted(() => vi.fn())
vi.mock('../src/services/notification.service', () => ({
  sendAlert: mockSendAlert,
  sendReminder: vi.fn(),
  sendWaitlistNotification: vi.fn(),
}))

import { escalate } from '../src/services/escalation.service'

const TENANT_CONFIG: TenantConfig = {
  slug: 'cmp',
  persona: { name: 'Ana', systemPrompt: 'You are Ana.' },
  llm: { model: 'gpt-4o-mini', temperature: 0.3, maxTokens: 1000 },
  rag: { topK: 5, namespace: 'cmp' },
  ui: { logo: '/logo.svg', primaryColor: '#005b99', placeholder: 'Help?', displayName: 'Ana' },
}

const CLASSIFICATION: ClassificationResult = {
  intent: 'escalation',
  confidence: 0.95,
  reasoning: 'User requested human agent',
}

const MESSAGES: Message[] = [
  { role: 'user',      content: 'Quero falar com um humano.' },
  { role: 'assistant', content: 'Entendido, vou encaminhar.' },
]

beforeEach(() => {
  mockSendAlert.mockReset()
  mockSendAlert.mockResolvedValue(undefined)
})

describe('escalate', () => {
  it('calls sendAlert with the escalation phone number', async () => {
    await escalate(MESSAGES, CLASSIFICATION, '+351912000099', TENANT_CONFIG)

    expect(mockSendAlert).toHaveBeenCalledOnce()
    expect(mockSendAlert).toHaveBeenCalledWith('+351912000099', expect.any(String))
  })

  it('includes tenant slug, intent, confidence and preview in the alert message', async () => {
    await escalate(MESSAGES, CLASSIFICATION, '+351912000099', TENANT_CONFIG)

    const body = mockSendAlert.mock.calls[0]?.[1] as string
    expect(body).toContain('cmp')
    expect(body).toContain('escalation')
    expect(body).toContain('95')
    expect(body).toContain('Quero falar com um humano')
  })

  it('uses custom escalationAlert template when provided in tenant config', async () => {
    const configWithTemplate: TenantConfig = {
      ...TENANT_CONFIG,
      notifications: {
        escalationAlert: 'CUSTOM — tenant:{tenant} intent:{intent}',
      },
    }

    await escalate(MESSAGES, CLASSIFICATION, '+351912000099', configWithTemplate)

    const body = mockSendAlert.mock.calls[0]?.[1] as string
    expect(body).toContain('CUSTOM')
    expect(body).toContain('cmp')
  })

  it('falls back to preview "(no message)" when messages array is empty', async () => {
    await escalate([], CLASSIFICATION, '+351912000099', TENANT_CONFIG)

    const body = mockSendAlert.mock.calls[0]?.[1] as string
    expect(body).toContain('(no message)')
  })

  it('truncates long user messages to 200 chars in preview', async () => {
    const longMsg: Message[] = [{ role: 'user', content: 'A'.repeat(300) }]

    await escalate(longMsg, CLASSIFICATION, '+351912000099', TENANT_CONFIG)

    const body = mockSendAlert.mock.calls[0]?.[1] as string
    const preview = 'A'.repeat(200)
    expect(body).toContain(preview)
    expect(body).not.toContain('A'.repeat(201))
  })
})
