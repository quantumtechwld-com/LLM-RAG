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
const mockGetSessionConsent = vi.hoisted(() => vi.fn())
const mockGetSessionJourney = vi.hoisted(() => vi.fn())
const mockUpdateSessionJourney = vi.hoisted(() => vi.fn())
const mockRecordSessionConsent = vi.hoisted(() => vi.fn())
const mockGetWhatsAppHandoff = vi.hoisted(() => vi.fn())
const mockTranscribeWhatsAppAudio = vi.hoisted(() => vi.fn())
const mockLogWarn = vi.hoisted(() => vi.fn())
const mockLogError = vi.hoisted(() => vi.fn())
const mockLogInfo = vi.hoisted(() => vi.fn())
const mockAuditCreate = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const mockFinishWhatsAppHumanMessage = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const mockReserveWhatsAppHumanMessage = vi.hoisted(() => vi.fn().mockResolvedValue({ reserved: true }))
const mockPrepareExistingWhatsAppBotMessage = vi.hoisted(() => vi.fn().mockResolvedValue(false))
const mockGetWhatsAppBotMessageByClientMessageId = vi.hoisted(() => vi.fn().mockResolvedValue(null))
const mockGetOperationalCatalog = vi.hoisted(() => vi.fn().mockResolvedValue(null))
const mockSavePatientBirthDate = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const mockMarkInboundPrepared = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const mockMarkInboundRetry = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const mockMarkInboundTerminal = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const mockMarkInboundSendStarted = vi.hoisted(() => vi.fn().mockResolvedValue(true))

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
  getSessionConsent: mockGetSessionConsent,
  getSessionJourney: mockGetSessionJourney,
  updateSessionJourney: mockUpdateSessionJourney,
  recordSessionConsent: mockRecordSessionConsent,
  getWhatsAppHandoff: mockGetWhatsAppHandoff,
  finishWhatsAppHumanMessage: mockFinishWhatsAppHumanMessage,
  reserveWhatsAppHumanMessage: mockReserveWhatsAppHumanMessage,
  prepareExistingWhatsAppBotMessage: mockPrepareExistingWhatsAppBotMessage,
  getWhatsAppBotMessageByClientMessageId: mockGetWhatsAppBotMessageByClientMessageId,
}))
vi.mock('../src/repositories/operational-catalog.repository', () => ({
  getOperationalCatalog: mockGetOperationalCatalog,
}))
vi.mock('../src/repositories/patient-profile.repository', () => ({
  savePatientBirthDate: mockSavePatientBirthDate,
}))
const mockEnv = vi.hoisted(() => ({
  WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED: true,
  WHATSAPP_ENABLED: true,
  TWILIO_ACCOUNT_SID: 'AC-test',
  TWILIO_AUTH_TOKEN: 'token-test',
  TWILIO_WHATSAPP_FROM: '',
}))
vi.mock('../src/env', () => ({ env: mockEnv }))
vi.mock('../src/services/whatsapp-audio.service', () => ({
  transcribeWhatsAppAudio: mockTranscribeWhatsAppAudio,
}))
vi.mock('../src/logger', () => ({
  logger: { warn: mockLogWarn, error: mockLogError, info: mockLogInfo, debug: vi.fn() },
}))
vi.mock('../src/models/audit-log.model', () => ({ AuditLogModel: { create: mockAuditCreate } }))
vi.mock('../src/repositories/whatsapp-inbound-job.repository', () => ({
  markWhatsAppInboundPrepared: mockMarkInboundPrepared,
  markWhatsAppInboundRetry: mockMarkInboundRetry,
  markWhatsAppInboundTerminal: mockMarkInboundTerminal,
  markWhatsAppInboundSendStarted: mockMarkInboundSendStarted,
  WHATSAPP_JOB_MAX_ATTEMPTS: 3,
}))

import { deliverPreparedWhatsAppReply, processWhatsAppMessage } from '../src/services/whatsapp.service'
import type { TenantConfig } from '../../shared/types'

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeConfig(overrides: Partial<TenantConfig> = {}): TenantConfig {
  return {
    slug: 'demo',
    persona: { name: 'Bot', systemPrompt: 'You are a bot.' },
    llm: { model: 'gpt-4o-mini', temperature: 0.7, maxTokens: 512 },
    rag: { topK: 5, namespace: 'demo' },
    ui: { logo: '/logo.svg', primaryColor: '#000', placeholder: '?', displayName: 'Bot' },
    whatsapp: { fromEnv: 'TWILIO_DEMO_WHATSAPP_FROM' },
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
    mockEnv.WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED = true
    mockFindOrCreate.mockResolvedValue({ sessionId: 'whatsapp:demo:351912000001', actorKey: 'whatsapp:+351912000001' })
    mockGetSessionConsent.mockResolvedValue(true)
    mockGetSessionJourney.mockResolvedValue({ currentStage: 'started' })
    mockGetWhatsAppHandoff.mockResolvedValue({ status: 'bot' })
    process.env['TWILIO_DEMO_WHATSAPP_FROM'] = '+351210000000'
    mockRecordSessionConsent.mockResolvedValue('updated')
    mockGetHistory.mockResolvedValue([])
    mockAppendMessage.mockResolvedValue('created')
    mockMessagesCreate.mockResolvedValue({ sid: 'MM-test' })
    mockFinishWhatsAppHumanMessage.mockResolvedValue(undefined)
    mockMarkInboundRetry.mockResolvedValue(undefined)
    mockMarkInboundTerminal.mockResolvedValue(undefined)
    mockMarkInboundSendStarted.mockResolvedValue(true)
    mockGetWhatsAppBotMessageByClientMessageId.mockResolvedValue(null)
    mockGetOperationalCatalog.mockResolvedValue(null)
    mockRagQuery.mockResolvedValue({ ok: true, value: { context: 'Contexto RAG', chunks: [] } })
  })

  it('envia resposta quando tenant e pipeline funcionam', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockStreamChat.mockResolvedValue({ ok: true, value: makeGenerator(['Olá', '!']) })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Olá', 'MM-001')

    expect(mockMessagesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'whatsapp:+351912000001', body: 'Olá!' }),
    )
    expect(mockReserveWhatsAppHumanMessage).toHaveBeenCalledWith(expect.objectContaining({
      body: 'Olá!',
      senderType: 'bot',
    }))
  })

  it('faz retry apenas do transporte em erro transitório', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    const transient = Object.assign(new Error('Twilio indisponível'), { status: 503 })
    mockMessagesCreate.mockRejectedValueOnce(transient)

    await deliverPreparedWhatsAppReply({
      jobId: 'job-transient',
      tenantSlug: 'demo',
      to: 'whatsapp:+351912000001',
      sessionId: 'whatsapp:demo:351912000001',
      actorKey: 'whatsapp:+351912000001',
      clientMessageId: 'outbound:job-transient',
      body: 'Resposta pronta',
      attempts: 0,
    })

    expect(mockMarkInboundSendStarted).toHaveBeenCalledTimes(1)
    expect(mockMarkInboundRetry).toHaveBeenCalledWith('job-transient', expect.any(String))
    expect(mockFinishWhatsAppHumanMessage).not.toHaveBeenCalled()
  })

  it('converte timeout ambíguo em delivery_unknown sem retry', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockMessagesCreate.mockRejectedValueOnce(new Error('Twilio timeout'))

    await deliverPreparedWhatsAppReply({
      jobId: 'job-timeout',
      tenantSlug: 'demo',
      to: 'whatsapp:+351912000001',
      sessionId: 'whatsapp:demo:351912000001',
      actorKey: 'whatsapp:+351912000001',
      clientMessageId: 'outbound:job-timeout',
      body: 'Resposta pronta',
      attempts: 0,
    })

    expect(mockMarkInboundRetry).not.toHaveBeenCalled()
    expect(mockFinishWhatsAppHumanMessage).toHaveBeenCalledWith(expect.objectContaining({ status: 'delivery_unknown' }))
    expect(mockMarkInboundTerminal).toHaveBeenCalledWith('job-timeout', 'delivery_unknown', expect.any(String))
  })

  it('reaproveita resposta bot pending após crash sem chamar LLM novamente', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockGetWhatsAppBotMessageByClientMessageId.mockResolvedValue({ content: 'Resposta recuperada', deliveryStatus: 'pending' })

    await processWhatsAppMessage(
      'demo',
      'whatsapp:+351912000001',
      'Olá novamente',
      'MM-RECOVER-1',
      undefined,
      { jobId: 'job-recover', leaseId: 'lease-1' },
    )

    expect(mockStreamChat).not.toHaveBeenCalled()
    expect(mockMessagesCreate).toHaveBeenCalledTimes(1)
    expect(mockMessagesCreate).toHaveBeenCalledWith(expect.objectContaining({ body: 'Resposta recuperada' }))
    expect(mockMarkInboundPrepared).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'job-recover', responseBody: 'Resposta recuperada' }))
  })

  it('não chama Twilio quando perde o lease antes do envio', async () => {
    mockMarkInboundSendStarted.mockResolvedValueOnce(false)

    await deliverPreparedWhatsAppReply({
      jobId: 'job-lease-lost',
      tenantSlug: 'demo',
      to: 'whatsapp:+351912000001',
      sessionId: 'whatsapp:demo:351912000001',
      actorKey: 'whatsapp:+351912000001',
      clientMessageId: 'outbound:job-lease-lost',
      body: 'Não enviar',
      attempts: 0,
    })

    expect(mockMessagesCreate).not.toHaveBeenCalled()
    expect(mockFinishWhatsAppHumanMessage).not.toHaveBeenCalled()
  })

  it('suprime o envio preparado se o atendimento humano for assumido antes da Fase 2', async () => {
    mockGetWhatsAppHandoff.mockResolvedValueOnce({ status: 'human_active' })

    await deliverPreparedWhatsAppReply({
      jobId: 'job-human-active',
      tenantSlug: 'demo',
      to: 'whatsapp:+351912000001',
      sessionId: 'whatsapp:demo:351912000001',
      actorKey: 'whatsapp:+351912000001',
      clientMessageId: 'outbound:job-human-active',
      body: 'Resposta conflitante',
      attempts: 0,
    })

    expect(mockMessagesCreate).not.toHaveBeenCalled()
    expect(mockMarkInboundSendStarted).not.toHaveBeenCalled()
    expect(mockFinishWhatsAppHumanMessage).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', errorCode: 'WHATSAPP_BOT_SUPPRESSED_HUMAN_ACTIVE' }),
    )
    expect(mockMarkInboundTerminal).toHaveBeenCalledWith(
      'job-human-active',
      'completed',
      'WHATSAPP_BOT_SUPPRESSED_HUMAN_ACTIVE',
    )
  })

  it('responde a emergência antes do consentimento, LLM ou handoff', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockGetSessionConsent.mockResolvedValue(false)

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Não consigo respirar agora', 'MM-EMERGENCY-1')

    expect(mockStreamChat).not.toHaveBeenCalled()
    expect(mockRouteMessage).not.toHaveBeenCalled()
    expect(mockGetWhatsAppHandoff).not.toHaveBeenCalled()
    expect(mockMessagesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringContaining('112') }),
    )
    expect(mockAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'whatsapp_emergency_detected' }),
    )
  })

  it('marca falha de entrega em caminho antecipado quando a Twilio falha', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockMessagesCreate.mockRejectedValueOnce(Object.assign(new Error('Twilio indisponível'), { status: 503 }))

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Não consigo respirar agora', 'MM-EMERGENCY-FAILED')

    expect(mockReserveWhatsAppHumanMessage).toHaveBeenCalledWith(expect.objectContaining({
      clientMessageId: 'whatsapp-message:MM-EMERGENCY-FAILED',
    }))
    expect(mockFinishWhatsAppHumanMessage).toHaveBeenCalledWith(expect.objectContaining({
      clientMessageId: 'whatsapp-message:MM-EMERGENCY-FAILED',
      status: 'failed',
    }))
  })

  it('classifica timeout com status 503 como delivery_unknown sem retry', async () => {
    mockMessagesCreate.mockRejectedValueOnce(Object.assign(new Error('socket hang up'), { status: 503, code: 'ECONNRESET' }))

    await deliverPreparedWhatsAppReply({
      jobId: 'job-ambiguous-503',
      tenantSlug: 'demo',
      to: 'whatsapp:+351912000001',
      sessionId: 'whatsapp:demo:351912000001',
      actorKey: 'whatsapp:+351912000001',
      clientMessageId: 'outbound:job-ambiguous-503',
      body: 'Resposta',
      attempts: 0,
    })

    expect(mockMarkInboundRetry).not.toHaveBeenCalled()
    expect(mockFinishWhatsAppHumanMessage).toHaveBeenCalledWith(expect.objectContaining({ status: 'delivery_unknown' }))
  })

  it('faz duas tentativas de transporte sem reexecutar o LLM e conclui sent', async () => {
    mockMessagesCreate.mockRejectedValueOnce(Object.assign(new Error('Twilio 503'), { status: 503 }))

    await deliverPreparedWhatsAppReply({
      jobId: 'job-retry-complete', tenantSlug: 'demo', to: 'whatsapp:+351912000001',
      sessionId: 'whatsapp:demo:351912000001', actorKey: 'whatsapp:+351912000001',
      clientMessageId: 'outbound:job-retry-complete', body: 'Resposta', attempts: 0,
    })
    await deliverPreparedWhatsAppReply({
      jobId: 'job-retry-complete', tenantSlug: 'demo', to: 'whatsapp:+351912000001',
      sessionId: 'whatsapp:demo:351912000001', actorKey: 'whatsapp:+351912000001',
      clientMessageId: 'outbound:job-retry-complete', body: 'Resposta', attempts: 1,
    })

    expect(mockStreamChat).not.toHaveBeenCalled()
    expect(mockMessagesCreate).toHaveBeenCalledTimes(2)
    expect(mockFinishWhatsAppHumanMessage).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'sent', messageSid: 'MM-test' }))
  })

  it('não envia resposta do bot se a receção assumir durante a geração', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockGetWhatsAppHandoff
      .mockResolvedValueOnce({ status: 'bot' })
      .mockResolvedValueOnce({ status: 'human_active', pausedUntil: new Date(Date.now() + 60_000) })
    mockStreamChat.mockResolvedValue({ ok: true, value: makeGenerator(['Resposta gerada antes do takeover']) })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Olá', 'MM-TAKEOVER-1')

    expect(mockGetWhatsAppHandoff).toHaveBeenCalledTimes(2)
    expect(mockMessagesCreate).not.toHaveBeenCalled()
    expect(mockAppendMessage).toHaveBeenCalledTimes(1)
    expect(mockAppendMessage).toHaveBeenCalledWith(
      'whatsapp:demo:351912000001',
      'demo',
      'whatsapp:+351912000001',
      expect.objectContaining({ role: 'user', content: 'Olá', senderType: 'patient' }),
    )
  })

  it('responde a outro assunto enquanto aguarda atendimento humano', async () => {
    const config = makeConfig({ agent: { enabled: true, intents: [], toolIntents: [], humanHandoff: { enabled: true } } })
    mockGetTenant.mockResolvedValue({ ok: true, value: config })
    mockGetWhatsAppHandoff
      .mockResolvedValueOnce({ status: 'waiting_human' })
      .mockResolvedValueOnce({ status: 'waiting_human' })
    mockRouteMessage.mockResolvedValue({ ok: true, value: makeGenerator(['Posso ajudar com a sua dúvida.']) })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Quais são os horários?', 'MM-WAITING-REPLY')

    expect(mockMessagesCreate).toHaveBeenCalledWith(expect.objectContaining({ body: 'Posso ajudar com a sua dúvida.' }))
  })

  it('pede o serviço antes de buscar disponibilidade quando há múltiplos serviços no WhatsApp', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig({ tools: ['agenda'] }) })
    mockGetSessionJourney.mockResolvedValue({ pendingProfessionalId: 'ricardo' })
    mockGetOperationalCatalog.mockResolvedValue({
      professionals: [{ id: 'ricardo', name: 'Dr. Ricardo', active: true, unitIds: ['central'], specialtyId: 'cardio' }],
      units: [{ id: 'central', name: 'Central', active: true }],
      services: [
        { id: 'first', name: 'Primeira consulta', active: true },
        { id: 'return', name: 'Retorno', active: true },
      ],
      offers: [
        { id: 'offer-first', active: true, eligibilityRequired: false, professionalId: 'ricardo', unitId: 'central', specialtyId: 'cardio', serviceId: 'first' },
        { id: 'offer-return', active: true, eligibilityRequired: false, professionalId: 'ricardo', unitId: 'central', specialtyId: 'cardio', serviceId: 'return' },
      ],
      specialties: [{ id: 'cardio', name: 'Cardiologia', active: true }],
    })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Quais horários existem?', 'MM-SERVICE-1')

    expect(mockRouteMessage).not.toHaveBeenCalled()
    expect(mockStreamChat).not.toHaveBeenCalled()
    expect(mockMessagesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringContaining('Qual serviço pretende marcar') }),
    )
  })

  it('persiste o nome informado no WhatsApp sem pedir telefone nem disparar OTP', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockStreamChat.mockResolvedValue({ ok: true, value: makeGenerator(['Posso ajudar.']) })

    await processWhatsAppMessage(
      'demo',
      'whatsapp:+351912000001',
      'Ricardo Leandro +351 912091197',
      'MM-NAME-1',
    )

    expect(mockUpdateSessionJourney).toHaveBeenCalledWith(
      'whatsapp:demo:351912000001',
      'demo',
      'whatsapp:+351912000001',
      { patientName: 'Ricardo Leandro' },
    )
    expect(mockMessagesCreate).not.toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringMatching(/telefone|código|codigo/i) }))
  })

  it('persiste a data de nascimento normalizada sem incrementar consultas', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockGetSessionJourney.mockResolvedValue({ currentStage: 'started', patientName: 'Ricardo Leandro' })
    mockStreamChat.mockResolvedValue({ ok: true, value: makeGenerator(['Posso ajudar.']) })

    await processWhatsAppMessage(
      'demo',
      'whatsapp:+351912000001',
      '01/02/1980',
      'MM-BIRTH-DATE-1',
    )

    expect(mockUpdateSessionJourney).toHaveBeenCalledWith(
      'whatsapp:demo:351912000001',
      'demo',
      'whatsapp:+351912000001',
      { birthDate: '1980-02-01' },
    )
    expect(mockSavePatientBirthDate).toHaveBeenCalledWith({
      telefone: '+351912000001',
      tenantSlug: 'demo',
      nome: 'Ricardo Leandro',
      birthDate: '1980-02-01',
    })
  })

  it('limpa contexto de agenda obsoleto no fluxo WhatsApp ao escolher novo profissional', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig({ tools: ['agenda'] }) })
    mockGetSessionJourney.mockResolvedValue({
      resolvedProfessionalId: 'old',
      resolvedDate: '2020-01-01',
      resolvedTime: '09:00',
      pendingServiceId: 'old-service',
    })
    mockGetOperationalCatalog.mockResolvedValue({
      professionals: [{ id: 'ricardo', name: 'Dr. Ricardo', active: true, unitIds: ['central'], specialtyId: 'cardio' }],
      units: [{ id: 'central', name: 'Central', active: true }],
      specialties: [{ id: 'cardio', name: 'Cardiologia', active: true }],
      services: [{ id: 'first', name: 'Primeira consulta', active: true }],
      offers: [],
    })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Quero marcar com Dr. Ricardo', 'MM-NEW-PRO')

    expect(mockUpdateSessionJourney).toHaveBeenCalledWith(
      'whatsapp:demo:351912000001',
      'demo',
      'whatsapp:+351912000001',
      expect.objectContaining({
        pendingProfessionalId: 'ricardo',
        resolvedProfessionalId: null,
        resolvedDate: null,
        resolvedTime: null,
        pendingServiceId: null,
      }),
    )
  })

  it('usa a fronteira de entrega do job sem persistir a resposta do bot como já enviada', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockStreamChat.mockResolvedValue({ ok: true, value: makeGenerator(['Resposta pendente']) })

    await processWhatsAppMessage(
      'demo',
      'whatsapp:+351912000001',
      'Olá',
      'MM-PENDING-FRONTIER',
      undefined,
      { jobId: 'job-pending-frontier', leaseId: 'lease-pending-frontier' },
    )

    expect(mockReserveWhatsAppHumanMessage).toHaveBeenCalledWith(expect.objectContaining({ body: 'Resposta pendente', senderType: 'bot' }))
    expect(mockAppendMessage.mock.calls.filter(([, , , message]) => message?.role === 'assistant')).toHaveLength(0)
  })

  it('não responde quando tenant não existe', async () => {
    mockGetTenant.mockResolvedValue({ ok: false, error: new Error('not found') })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Olá', 'MM-002')

    expect(mockMessagesCreate).not.toHaveBeenCalled()
    expect(mockLogWarn).toHaveBeenCalled()
  })

  it('processa o mesmo Body novamente quando o MessageSid é diferente', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockGetHistory.mockResolvedValue([{ role: 'user', content: 'Olá' }])
    mockStreamChat.mockResolvedValue({ ok: true, value: makeGenerator(['Resposta nova']) })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Olá', 'MM-003-DIFFERENT-SID')

    expect(mockStreamChat).toHaveBeenCalled()
    expect(mockMessagesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Resposta nova' }),
    )
    expect(mockReserveWhatsAppHumanMessage).toHaveBeenCalledWith(expect.objectContaining({
      body: 'Resposta nova',
      senderType: 'bot',
    }))
  })

  it('usa routeMessage quando agent.enabled=true', async () => {
    const config = makeConfig({ agent: { enabled: true, intents: [], toolIntents: [] } })
    mockGetTenant.mockResolvedValue({ ok: true, value: config })
    mockRouteMessage.mockResolvedValue({ ok: true, value: makeGenerator(['Resposta']) })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Teste', 'MM-004')

    expect(mockRouteMessage).toHaveBeenCalled()
    expect(mockStreamChat).not.toHaveBeenCalled()
  })

  it('envia a confirmação imediata do pedido humano na primeira transição', async () => {
    const config = makeConfig({ agent: { enabled: true, intents: [], toolIntents: [], humanHandoff: { enabled: true } } })
    mockGetTenant.mockResolvedValue({ ok: true, value: config })
    mockGetWhatsAppHandoff
      .mockResolvedValueOnce({ status: 'bot' })
      .mockResolvedValueOnce({ status: 'waiting_human' })
    mockRouteMessage.mockResolvedValue({ ok: true, value: makeGenerator(['Pedido recebido']) })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Preciso de uma pessoa', 'MM-HANDOFF-1')

    expect(mockMessagesCreate).toHaveBeenCalledWith(expect.objectContaining({ body: 'Pedido recebido' }))
    expect(mockReserveWhatsAppHumanMessage).toHaveBeenCalledWith(expect.objectContaining({
      body: 'Pedido recebido',
      senderType: 'bot',
    }))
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

  it('combina Body e transcrição de áudio antes de enviar ao pipeline conversacional', async () => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockTranscribeWhatsAppAudio.mockResolvedValue('na próxima semana')
    mockStreamChat.mockResolvedValue({ ok: true, value: makeGenerator(['Vou verificar.']) })

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', 'Quero consulta', 'MM-AUDIO-1', {
      numMedia: 1,
      items: [{ url: 'https://api.twilio.com/media/ME-audio-1', contentType: 'audio/ogg' }],
    })

    expect(mockTranscribeWhatsAppAudio).toHaveBeenCalledWith(
      'https://api.twilio.com/media/ME-audio-1',
      'audio/ogg',
    )
    expect(mockStreamChat.mock.calls[0]?.[0]).toContainEqual({
      role: 'user',
      content: 'Quero consulta\nna próxima semana',
    })
  })

  it('não transcreve áudio até consentimento explícito e regista a aceitação textual', async () => {
    mockGetSessionConsent.mockResolvedValue(false)
    mockRecordSessionConsent.mockResolvedValue('created')

    await processWhatsAppMessage(
      'demo',
      'whatsapp:+351912000001',
      'ACEITO O TRATAMENTO DOS MEUS DADOS PESSOAIS',
      'MM-CONSENT-1',
    )

    expect(mockRecordSessionConsent).toHaveBeenCalledWith({
      sessionId: 'whatsapp:demo:351912000001',
      tenantSlug: 'demo',
      actorKey: 'whatsapp:+351912000001',
      channel: 'whatsapp',
    })
    expect(mockStreamChat).not.toHaveBeenCalled()
    expect(mockTranscribeWhatsAppAudio).not.toHaveBeenCalled()
    expect(mockMessagesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringContaining('Consentimento registado') }),
    )
  })

  it('não envia áudio a ASR quando a transcrição está desativada por política', async () => {
    mockEnv.WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED = false

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', '', 'MM-AUDIO-POLICY', {
      numMedia: 1,
      items: [{ url: 'https://api.twilio.com/media/ME-audio-policy', contentType: 'audio/ogg' }],
    })

    expect(mockTranscribeWhatsAppAudio).not.toHaveBeenCalled()
    expect(mockStreamChat).not.toHaveBeenCalled()
    expect(mockMessagesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringContaining('desativado') }),
    )
  })

  it.each([
    {
      label: 'mídia não suportada',
      media: {
        numMedia: 1,
        items: [{ url: 'https://api.twilio.com/media/ME-file', contentType: 'application/pdf' }],
      },
    },
    {
      label: 'mais de uma mídia',
      media: {
        numMedia: 2,
        items: [
          { url: 'https://api.twilio.com/media/ME-a', contentType: 'audio/ogg' },
          { url: 'https://api.twilio.com/media/ME-b', contentType: 'audio/mpeg' },
        ],
      },
    },
  ])('pede mensagem de texto quando há $label sem Body', async ({ media }) => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    mockTranscribeWhatsAppAudio.mockResolvedValue('não deve ser usado')

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', '', 'MM-AUDIO-FALLBACK', media)

    expect(mockTranscribeWhatsAppAudio).not.toHaveBeenCalled()
    expect(mockStreamChat).not.toHaveBeenCalled()
    expect(mockMessagesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringMatching(/texto/i) }),
    )
  })

  it.each([
    ['falha no download ou Whisper', new Error('áudio indisponível')],
    ['transcrição vazia', '   '],
    ['limite de concorrência atingido', new Error('limite de concorrência de áudio atingido')],
  ])('pede mensagem de texto quando ocorre %s', async (_label, transcription) => {
    mockGetTenant.mockResolvedValue({ ok: true, value: makeConfig() })
    if (transcription instanceof Error) {
      mockTranscribeWhatsAppAudio.mockRejectedValue(transcription)
    } else {
      mockTranscribeWhatsAppAudio.mockResolvedValue(transcription)
    }

    await processWhatsAppMessage('demo', 'whatsapp:+351912000001', '', 'MM-AUDIO-EMPTY', {
      numMedia: 1,
      items: [{ url: 'https://api.twilio.com/media/ME-silent', contentType: 'audio/ogg' }],
    })

    expect(mockStreamChat).not.toHaveBeenCalled()
    expect(mockMessagesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringMatching(/texto/i) }),
    )
  })
})
