/**
 * Etapa 1 diagnostic harness.
 *
 * These tests deliberately exercise the Express routes with Supertest and the
 * repository-backed MongoMemory setup. They do not change production code or
 * call external providers. A failing assertion is evidence for the diagnostic
 * matrix, not a reason to weaken the production contract.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import { v4 as uuidv4 } from 'uuid'
import type { TenantConfig } from '../../shared/types'
import { SessionModel } from '../src/models/session.model'
import { OperationalCatalogModel } from '../src/models/operational-catalog.model'
import { AppointmentProposalModel } from '../src/models/appointment-proposal.model'
import { AppointmentModel } from '../src/models/appointment.model'
import { ScheduleOfferModel } from '../src/models/schedule-offer.model'
import { upsertOperationalCatalog } from '../src/repositories/operational-catalog.repository'
import * as sessionRepository from '../src/repositories/session.repository'
import { agendaTool } from '../src/tools/agenda.tool'
import {
  decideExternalRetry,
  resolveBookingContext,
  resolveDeterministicCatalogSelection,
} from '../src/services/booking-orchestrator.service'
import { createIdempotentProposal } from '../src/services/appointment-proposal.service'
import { ok } from '../src/core/result'
import { createApp } from '../src/app'
import { logger } from '../src/logger'

const mockGetTenant = vi.hoisted(() => vi.fn())
const mockChatCreate = vi.hoisted(() => vi.fn())

vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: vi.fn().mockResolvedValue({ data: [{ embedding: [1] }] }) },
    chat: { completions: { create: mockChatCreate } },
  })),
}))

vi.mock('../src/services/tenant.service', () => ({
  getTenant: mockGetTenant,
  evictTenantCache: vi.fn(),
}))

const app = createApp()
const TENANT = 'booking-orchestrator-step1'

function tenant(withFallback = true): TenantConfig {
  return {
    slug: TENANT,
    persona: { name: 'Ana', systemPrompt: 'Assistente de teste.' },
    llm: { model: 'test-model', temperature: 0, maxTokens: 200 },
    rag: { topK: 1, namespace: TENANT, minScore: 0.2 },
    ui: { logo: '/logo.svg', primaryColor: '#000000', displayName: 'Teste' },
    tools: ['agenda'],
    timezone: 'Europe/Lisbon',
    agent: {
      enabled: false,
      clickableOptions: true,
      bookingOrchestratorEnabled: true,
      humanHandoff: {
        enabled: false,
        ...(withFallback ? { fallbackContact: 'contacto@clinica.pt' } : {}),
      },
    },
  }
}

function streamToolCall(name: string, args: Record<string, unknown>) {
  return {
    async *[Symbol.asyncIterator]() {
      yield { choices: [{ delta: { tool_calls: [{ index: 0, id: 'diag-call', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] }
      yield { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
    },
  }
}

function streamText(text: string) {
  return {
    async *[Symbol.asyncIterator]() {
      yield { choices: [{ delta: { content: text } }] }
      yield { choices: [{ delta: {}, finish_reason: 'stop' }] }
    },
  }
}

function catalog() {
  return {
    tenantSlug: TENANT,
    units: [{ id: 'uc', name: 'Unidade Central', active: true }],
    specialties: [{ id: 'general', name: 'Clínica Geral / Medicina Geral e Familiar', active: true }],
    professionals: [{ id: 'ana-monteiro', name: 'Dra. Ana Monteiro', specialtyId: 'general', unitIds: ['uc'], active: true }],
    services: [
      { id: 'first', name: 'Primeira consulta', active: true },
      { id: 'return', name: 'Consulta de retorno', active: true },
    ],
    offers: [
      { id: 'ana-first', unitId: 'uc', specialtyId: 'general', professionalId: 'ana-monteiro', serviceId: 'first', priceCents: 0, eligibilityRequired: false, returnEligibilityRole: 'none' as const, active: true },
      { id: 'ana-return', unitId: 'uc', specialtyId: 'general', professionalId: 'ana-monteiro', serviceId: 'return', priceCents: 0, eligibilityRequired: false, returnEligibilityRole: 'none' as const, active: true },
    ],
    insuranceCoverages: [],
  }
}

async function seedJourney(overrides: Record<string, unknown> = {}) {
  const sessionId = uuidv4()
  const now = new Date()
  await upsertOperationalCatalog(TENANT, catalog())
  await SessionModel.create({
    sessionId,
    tenantSlug: TENANT,
    actorKey: `public-legacy:${TENANT}:${sessionId}`,
    channel: 'web',
    messages: [],
    consentGiven: true,
    journey: {
      currentStage: 'otp_verified',
      patientName: 'Paciente Sintético',
      normalizedPhone: '351900000000',
      isPhoneVerified: true,
      startedAt: now,
      lastUpdatedAt: now,
      resolvedUnitId: 'uc',
      resolvedSpecialtyId: 'general',
      resolvedProfessionalId: 'ana-monteiro',
      resolvedServiceId: 'first',
      resolvedDate: '2027-01-04',
      ...overrides,
    },
  })
  return sessionId
}

async function seedOffer(sessionId: string, date = '2027-01-04') {
  return ScheduleOfferModel.create({
    scheduleOfferId: uuidv4(),
    tenantSlug: TENANT,
    sessionId,
    unitId: 'uc',
    specialtyId: 'general',
    professionalId: 'ana-monteiro',
    serviceId: 'first',
    date,
    slots: ['15:30'],
    origin: 'catalog',
    timezone: 'Europe/Lisbon',
    status: 'active',
    expiresAt: new Date(Date.now() + 600000),
  })
}

beforeEach(async () => {
  await SessionModel.deleteMany({ tenantSlug: TENANT })
  await OperationalCatalogModel.deleteMany({ tenantSlug: TENANT })
  await AppointmentProposalModel.deleteMany({ tenantSlug: TENANT })
  await AppointmentModel.deleteMany({ tenantSlug: TENANT })
  await ScheduleOfferModel.deleteMany({ tenantSlug: TENANT })
  mockGetTenant.mockResolvedValue(ok(tenant()))
  mockChatCreate.mockReset()
})

describe('booking-orchestrator Step 1 — real Express route reproductions', () => {
  it('resolves numeric unit and service answers against the persisted catalogue, never LLM IDs', () => {
    const baseJourney = {
      currentStage: 'otp_verified' as const,
      startedAt: new Date(),
      lastUpdatedAt: new Date(),
      resolvedProfessionalId: 'ana-monteiro',
      resolvedSpecialtyId: 'general',
    }
    const unit = resolveDeterministicCatalogSelection(
      catalog(),
      baseJourney,
      'Escolha a unidade onde pretende ser atendido:',
      '1',
    )
    expect(unit?.patch?.resolvedUnitId).toBe('uc')
    expect(unit?.patch?.pendingCatalogOptions).toEqual([{ tipo: 'unidade', id: 'uc', name: 'Unidade Central' }])

    const service = resolveDeterministicCatalogSelection(
      catalog(),
      { ...baseJourney, resolvedUnitId: 'uc' },
      'Qual serviço pretende marcar?',
      '1',
    )
    expect(service?.patch?.resolvedServiceId).toBe('first')
    expect(service?.patch?.resolvedServiceId).not.toBe('llm-invented-id')
  })

  it('resolves unit "1" and service "1" through the real text route before the LLM', async () => {
    const sessionId = await seedJourney({ resolvedUnitId: null, resolvedServiceId: null })
    await SessionModel.updateOne(
      { sessionId },
      { $push: { messages: { role: 'assistant', content: 'Escolha a unidade para continuar.', createdAt: new Date() } } },
    )
    mockChatCreate.mockResolvedValue(streamText('Contexto recebido.'))
    await request(app).post(`/chat/${TENANT}`).send({ sessionId, messages: [{ role: 'user', content: '1' }] })
    let journey = (await SessionModel.findOne({ sessionId }))?.journey
    expect(journey?.resolvedUnitId).toBe('uc')

    await SessionModel.updateOne(
      { sessionId },
      { $push: { messages: { role: 'assistant', content: 'Qual serviço pretende marcar?', createdAt: new Date() } } },
    )
    await request(app).post(`/chat/${TENANT}`).send({ sessionId, messages: [{ role: 'user', content: '1' }] })
    journey = (await SessionModel.findOne({ sessionId }))?.journey
    expect(journey?.resolvedServiceId).toBe('first')
    expect(journey?.resolvedServiceId).not.toBe('llm-invented-id')
  })

  it('defines controlled OTP recovery for an unverified or expired journey', async () => {
    const { scheduleOptionRequiresOtp } = await import('../src/routes/chat.route')
    expect(scheduleOptionRequiresOtp(true, null)).toBe(true)
    expect(scheduleOptionRequiresOtp(true, { isPhoneVerified: false })).toBe(true)
    expect(scheduleOptionRequiresOtp(true, { isPhoneVerified: true })).toBe(false)
    expect(scheduleOptionRequiresOtp(false, null)).toBe(false)
  })

  it('creates a journey and preserves the selected time after a widget reload with no journey', async () => {
    const sessionId = uuidv4()
    await SessionModel.create({
      sessionId,
      tenantSlug: TENANT,
      actorKey: `public-legacy:${TENANT}:${sessionId}`,
      channel: 'web',
      messages: [],
      consentGiven: true,
    })
    const response = await request(app).post(`/chat/${TENANT}/options/select`).send({
      sessionId,
      tipo: 'selecionar_horario',
      data: '2027-01-04',
      hora: '15:30',
    })
    expect(response.status).toBe(200)
    expect(response.text).toContain('Depois de confirmar o código')
    expect((await SessionModel.findOne({ sessionId }))?.journey?.pendingTime).toBe('15:30')
  })
  it('a) runs the Ana Monteiro route scenario through the proposal boundary', async () => {
    const sessionId = await seedJourney({ resolvedTime: '15:30' })
    const offer = await seedOffer(sessionId)
    const handler = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) => {
      if (call.function === 'buscar_disponibilidade') {
        return { data: '2027-01-04', horarios: [{ horario: '15:30' }] }
      }
      return {
        mensagem: 'Proposta criada.',
        propostaId: 'diag-ana-proposal',
        proposta: { resumo: { profissional: 'Dra. Ana Monteiro', hora: '15:30' } },
      }
    })
    try {
      const response = await request(app).post(`/chat/${TENANT}/options/select`).send({
        sessionId,
        tipo: 'selecionar_horario',
        data: '2027-01-04',
        hora: '15:30',
        scheduleOfferId: offer.scheduleOfferId,
      })
      expect(response.status).toBe(200)
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({ function: 'reservar_consulta' }))
    } finally {
      handler.mockRestore()
    }
  })

  it('b) sends service option "1" through the text route without calling availability first', async () => {
    const sessionId = await seedJourney({ resolvedServiceId: null, pendingProfessionalId: 'ana-monteiro' })
    mockChatCreate.mockResolvedValue(streamText('Escolha o serviço.'))
    const availability = vi.spyOn(agendaTool, 'handler')
    try {
      const response = await request(app).post(`/chat/${TENANT}`).send({ sessionId, messages: [{ role: 'user', content: '1' }] })
      expect(response.status).toBe(200)
      expect(availability.mock.calls.some(([call]) => call.function === 'buscar_disponibilidade')).toBe(false)
    } finally {
      availability.mockRestore()
    }
  })

  it('owns text availability after a relative date without delegating to the LLM', async () => {
    const sessionId = await seedJourney({ resolvedDate: null, resolvedTime: null })
    mockGetTenant.mockResolvedValue(
      ok({ ...tenant(), agent: { ...tenant().agent, enabled: true } }),
    )
    const availability = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) => {
      if (call.function !== 'buscar_disponibilidade') throw new Error('unexpected tool call')
      return { data: '2027-01-04', horarios: [{ horario: '15:30' }] }
    })
    try {
      const response = await request(app)
        .post(`/chat/${TENANT}`)
        .send({ sessionId, messages: [{ role: 'user', content: 'amanhã à tarde' }] })
      expect(response.status).toBe(200)
      expect(response.text).toContain('15:30')
      expect(availability.mock.calls.map(([call]) => call.function)).toEqual([
        'buscar_disponibilidade',
      ])
      expect(mockChatCreate).not.toHaveBeenCalled()
      expect(await ScheduleOfferModel.countDocuments({ sessionId, status: 'active' })).toBe(1)
    } finally {
      availability.mockRestore()
    }
  })

  it('keeps the current specialty-only behavior explicit: availability waits for a professional', async () => {
    const sessionId = await seedJourney({
      resolvedProfessionalId: null,
      resolvedSpecialtyId: 'general',
      resolvedServiceId: 'first',
    })
    const handler = vi.spyOn(agendaTool, 'handler')
    try {
      const response = await request(app)
        .post(`/chat/${TENANT}/options/select`)
        .send({ sessionId, tipo: 'selecionar_horario', data: '2027-01-04', hora: '15:30' })
      expect(response.status).toBe(200)
      expect(response.text).toContain('profissional')
      expect(handler).not.toHaveBeenCalledWith(expect.objectContaining({ function: 'buscar_disponibilidade' }))
    } finally {
      handler.mockRestore()
    }
  })

  it('c) accepts a listed 15:30 through /options/select when the offer is still valid', async () => {
    const sessionId = await seedJourney()
    const offer = await seedOffer(sessionId)
    const handler = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) => {
      if (call.function === 'buscar_disponibilidade') return { data: '2027-01-04', horarios: [{ horario: '15:30' }] }
      return { mensagem: 'Proposta criada.', propostaId: 'diag-1530', proposta: { resumo: {} } }
    })
    try {
      const response = await request(app).post(`/chat/${TENANT}/options/select`).send({ sessionId, tipo: 'selecionar_horario', data: '2027-01-04', hora: '15:30', scheduleOfferId: offer.scheduleOfferId })
      expect(response.status).toBe(200)
      expect(handler.mock.calls.map(([call]) => call.function)).toEqual(['buscar_disponibilidade', 'reservar_consulta'])
    } finally {
      handler.mockRestore()
    }
  })

  it('rejects a cached click without scheduleOfferId and returns a refreshed offer', async () => {
    const sessionId = await seedJourney()
    const handler = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) => {
      if (call.function === 'buscar_disponibilidade') return { data: '2027-01-04', horarios: [{ horario: '15:30' }] }
      throw new Error('proposal must not be created')
    })
    try {
      const response = await request(app).post(`/chat/${TENANT}/options/select`).send({ sessionId, tipo: 'selecionar_horario', data: '2027-01-04', hora: '15:30' })
      expect(response.status).toBe(200)
      expect(response.text).toContain('scheduleOfferId')
      expect(handler.mock.calls.map(([call]) => call.function)).toEqual(['buscar_disponibilidade'])
      expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(0)
    } finally {
      handler.mockRestore()
    }
  })

  it('creates exactly one proposal for concurrent identical offer/time requests', async () => {
    const sessionId = await seedJourney()
    await AppointmentProposalModel.init()
    const slotIndex = (await AppointmentProposalModel.collection.indexes()).find(
      (index) => index.name === 'uniq_schedule_offer_time_proposal',
    )
    expect(slotIndex?.unique).toBe(true)
    expect(slotIndex?.partialFilterExpression).toEqual({
      scheduleOfferTimeKey: { $type: 'string' },
      active: true,
      status: { $in: ['pending', 'confirming'] },
    })
    const input = {
      tenantSlug: TENANT,
      sessionId,
      actorKey: `public-legacy:${TENANT}:${sessionId}`,
      channel: 'web' as const,
      paciente: 'Paciente Sintético',
      telefone: '351900000000',
      unitId: 'uc',
      specialtyId: 'general',
      professionalId: 'ana-monteiro',
      serviceId: 'first',
      data: '2027-01-04',
      hora: '15:30',
      scheduleOfferId: uuidv4(),
    }
    const [first, second] = await Promise.all([
      createIdempotentProposal(input),
      createIdempotentProposal(input),
    ])
    expect(first.proposalId).toBe(second.proposalId)
    expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(1)
  })

  it('returns PROPOSAL_EXPIRED through the real confirmation route', async () => {
    const sessionId = await seedJourney()
    const proposal = await createIdempotentProposal({
      tenantSlug: TENANT,
      sessionId,
      actorKey: `public-legacy:${TENANT}:${sessionId}`,
      channel: 'web',
      paciente: 'Paciente Sintético',
      unitId: 'uc',
      specialtyId: 'general',
      professionalId: 'ana-monteiro',
      serviceId: 'first',
      data: '2027-01-04',
      hora: '15:30',
      scheduleOfferId: uuidv4(),
    })
    await AppointmentProposalModel.updateOne(
      { proposalId: proposal.proposalId },
      { $set: { expiresAt: new Date(Date.now() - 1_000) } },
    )
    const response = await request(app)
      .post(`/chat/${TENANT}/booking-proposals/${proposal.proposalId}/confirm`)
      .send({ sessionId })
    expect(response.status).toBe(410)
    expect(response.body.error.code).toBe('PROPOSAL_EXPIRED')
  })

  async function createProposalThroughOptionRoute(sessionId: string, offer: Awaited<ReturnType<typeof seedOffer>>) {
    const handler = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) => {
      if (call.function === 'buscar_disponibilidade') return { data: '2027-01-04', horarios: [{ horario: '15:30' }] }
      const proposal = await createIdempotentProposal({
        tenantSlug: TENANT,
        sessionId,
        actorKey: `public-legacy:${TENANT}:${sessionId}`,
        channel: 'web',
        paciente: 'Paciente Sintético',
        unitId: 'uc',
        specialtyId: 'general',
        professionalId: 'ana-monteiro',
        serviceId: 'first',
        data: '2027-01-04',
        hora: '15:30',
        scheduleOfferId: offer.scheduleOfferId,
      })
      return { mensagem: 'Proposta criada.', propostaId: proposal.proposalId, proposta: { resumo: {} } }
    })
    const response = await request(app).post(`/chat/${TENANT}/options/select`).send({
      sessionId,
      tipo: 'selecionar_horario',
      data: '2027-01-04',
      hora: '15:30',
      scheduleOfferId: offer.scheduleOfferId,
    })
    handler.mockRestore()
    return response
  }

  it('releases the slot for a second patient after the first proposal expires', async () => {
    const firstSession = await seedJourney()
    const firstOffer = await seedOffer(firstSession)
    const first = await createProposalThroughOptionRoute(firstSession, firstOffer)
    expect(first.status).toBe(200)
    const firstProposal = await AppointmentProposalModel.findOne({ sessionId: firstSession }).lean()
    expect(firstProposal?.scheduleOfferTimeKey).toBe('ana-monteiro:2027-01-04:15:30')
    await AppointmentProposalModel.updateOne(
      { proposalId: firstProposal?.proposalId },
      { $set: { expiresAt: new Date(Date.now() - 1_000) } },
    )
    const expired = await request(app)
      .post(`/chat/${TENANT}/booking-proposals/${firstProposal?.proposalId}/confirm`)
      .send({ sessionId: firstSession })
    expect(expired.status).toBe(410)

    const secondSession = await seedJourney()
    const secondOffer = await seedOffer(secondSession)
    const second = await createProposalThroughOptionRoute(secondSession, secondOffer)
    expect(second.status).toBe(200)
    expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(2)
  })

  it('releases the slot for a second patient after the first proposal is cancelled', async () => {
    const firstSession = await seedJourney()
    const firstOffer = await seedOffer(firstSession)
    const first = await createProposalThroughOptionRoute(firstSession, firstOffer)
    expect(first.status).toBe(200)
    const firstProposal = await AppointmentProposalModel.findOne({ sessionId: firstSession }).lean()
    const cancelled = await request(app)
      .post(`/chat/${TENANT}/booking-proposals/${firstProposal?.proposalId}/invalidate`)
      .send({ sessionId: firstSession })
    expect(cancelled.status).toBe(200)

    const secondSession = await seedJourney()
    const secondOffer = await seedOffer(secondSession)
    const second = await createProposalThroughOptionRoute(secondSession, secondOffer)
    expect(second.status).toBe(200)
    expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(2)
  })

  it('rejects a second patient after the catalog slot is confirmed through click and text routes', async () => {
    const firstSession = await seedJourney()
    const firstOffer = await seedOffer(firstSession)
    const first = await createProposalThroughOptionRoute(firstSession, firstOffer)
    expect(first.status).toBe(200)
    const firstProposal = await AppointmentProposalModel.findOne({ sessionId: firstSession }).lean()
    expect(firstProposal).not.toBeNull()
    const confirmed = await request(app)
      .post(`/chat/${TENANT}/booking-proposals/${firstProposal?.proposalId}/confirm`)
      .send({ sessionId: firstSession })
    expect(confirmed.status).toBe(200)
    expect(confirmed.body).toMatchObject({ confirmado: true, status: 'active' })
    expect(await AppointmentModel.countDocuments({ tenantSlug: TENANT, status: 'active' })).toBe(1)

    const clickSession = await seedJourney()
    const clickOffer = await seedOffer(clickSession)
    const click = await request(app).post(`/chat/${TENANT}/options/select`).send({
      sessionId: clickSession,
      tipo: 'selecionar_horario',
      data: '2027-01-04',
      hora: '15:30',
      scheduleOfferId: clickOffer.scheduleOfferId,
    })
    expect(click.status).toBe(200)
    expect(click.text).toContain('TIME_SLOT_UNAVAILABLE')
    expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(1)

    const textSession = await seedJourney()
    const textOffer = await seedOffer(textSession)
    await SessionModel.updateOne(
      { sessionId: textSession },
      { $set: { 'journey.scheduleOfferId': textOffer.scheduleOfferId } },
    )
    mockChatCreate.mockResolvedValue(
      streamToolCall('reservar_consulta', {
        paciente: 'Segundo paciente',
        telefone: '351900000002',
        unitId: 'uc',
        specialtyId: 'general',
        professionalId: 'ana-monteiro',
        serviceId: 'first',
        data: '2027-01-04',
        hora: '15:30',
      }),
    )
    const text = await request(app).post(`/chat/${TENANT}`).send({
      sessionId: textSession,
      messages: [{ role: 'user', content: 'Quero marcar às 15:30' }],
    })
    expect(text.status).toBe(200)
    expect(text.text).toContain('TIME_SLOT_UNAVAILABLE')
    expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(1)
  })

  it('logs textual persistence failures without PII', async () => {
    const sessionId = await seedJourney()
    const appendMessage = vi.spyOn(sessionRepository, 'appendMessage').mockRejectedValue(
      new Error('synthetic persistence failure for +351 912091197 Ricardo Leandro'),
    )
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => logger)
    mockChatCreate.mockResolvedValue(streamText('Resposta sintética'))
    try {
      const response = await request(app).post(`/chat/${TENANT}`).send({
        sessionId,
        messages: [{ role: 'user', content: 'Ricardo Leandro +351 912091197' }],
      })
      expect(response.status).toBe(200)
      const [fields, message] = errorLog.mock.calls.find(([value]) =>
        value && typeof value === 'object' && (value as Record<string, unknown>).event === 'chat.persist_conversation.failed',
      ) ?? []
      expect(fields).toMatchObject({
        event: 'chat.persist_conversation.failed',
        tenantSlug: TENANT,
        route: 'POST /chat/:tenant',
        stage: 'persist_conversation',
        errorName: 'Error',
      })
      expect(message).toBe('Failed to save session messages')
      const serialized = JSON.stringify(fields)
      expect(serialized).not.toContain('Ricardo')
      expect(serialized).not.toContain('912091197')
      expect(serialized).not.toContain('synthetic persistence failure')
    } finally {
      appendMessage.mockRestore()
      errorLog.mockRestore()
    }
  })

  it('offers human fallback after two failures and resets the counter after success', async () => {
    const sessionId = await seedJourney({ bookingFailureCount: 1 })
    const offer = await seedOffer(sessionId)
    const handler = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) => {
      if (call.function === 'buscar_disponibilidade') return { data: '2027-01-04', horarios: [] }
      throw new Error('proposal must not be created')
    })
    try {
      const failed = await request(app).post(`/chat/${TENANT}/options/select`).send({
        sessionId,
        tipo: 'selecionar_horario',
        data: '2027-01-04',
        hora: '15:30',
        scheduleOfferId: offer.scheduleOfferId,
      })
      expect(failed.text).toContain('HANDOFF_ESCALATE_AFTER_RETRIES')
      expect(failed.text).toContain('contacto@clinica.pt')
      expect(failed.text).not.toContain('Posso encaminhar')
      expect((await SessionModel.findOne({ sessionId }))?.journey?.bookingFailureCount).toBe(2)
    } finally {
      handler.mockRestore()
    }

    const resetSession = await seedJourney({ bookingFailureCount: 1 })
    const resetOffer = await seedOffer(resetSession)
    const success = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) => {
      if (call.function === 'buscar_disponibilidade') return { data: '2027-01-04', horarios: [{ horario: '15:30' }] }
      return { mensagem: 'Proposta criada.', propostaId: uuidv4(), proposta: { resumo: {} } }
    })
    try {
      await request(app).post(`/chat/${TENANT}/options/select`).send({
        sessionId: resetSession,
        tipo: 'selecionar_horario',
        data: '2027-01-04',
        hora: '15:30',
        scheduleOfferId: resetOffer.scheduleOfferId,
      })
      expect((await SessionModel.findOne({ sessionId: resetSession }))?.journey?.bookingFailureCount).toBe(0)
    } finally {
      success.mockRestore()
    }
  })

  it('uses the tenant fallback contact, or no invented contact, in the visible SSE text', async () => {
    mockGetTenant.mockResolvedValue(ok(tenant(false)))
    const sessionId = await seedJourney({ bookingFailureCount: 1 })
    const offer = await seedOffer(sessionId)
    const handler = vi.spyOn(agendaTool, 'handler').mockResolvedValue({ data: '2027-01-04', horarios: [] })
    try {
      const response = await request(app).post(`/chat/${TENANT}/options/select`).send({
        sessionId,
        tipo: 'selecionar_horario',
        data: '2027-01-04',
        hora: '15:30',
        scheduleOfferId: offer.scheduleOfferId,
      })
      expect(response.status).toBe(200)
      expect(response.text).toContain('Contacte directamente a clínica.')
      expect(response.text).toContain('HANDOFF_ESCALATE_AFTER_RETRIES')
      expect(response.text).not.toContain('contacto@clinica.pt')
    } finally {
      handler.mockRestore()
    }
  })

  it('prevents two different sessions from proposing the same professional and slot', async () => {
    const first = await seedJourney()
    const second = await seedJourney()
    const input = {
      tenantSlug: TENANT,
      actorKey: `public-legacy:${TENANT}:${first}`,
      channel: 'web' as const,
      paciente: 'Paciente Sintético',
      unitId: 'uc',
      specialtyId: 'general',
      professionalId: 'ana-monteiro',
      serviceId: 'first',
      data: '2027-01-04',
      hora: '15:30',
      scheduleOfferId: uuidv4(),
    }
    await createIdempotentProposal({ ...input, sessionId: first })
    await expect(
      createIdempotentProposal({
        ...input,
        sessionId: second,
        actorKey: `public-legacy:${TENANT}:${second}`,
        scheduleOfferId: uuidv4(),
      }),
    ).rejects.toMatchObject({ code: 11000 })
  })

  it('persists consecutive proposal failures on the text route', async () => {
    const sessionId = await seedJourney({ resolvedTime: '15:30' })
    const offer = await seedOffer(sessionId)
    await SessionModel.updateOne({ sessionId }, { $set: { 'journey.scheduleOfferId': offer.scheduleOfferId } })
    const handler = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) =>
      call.function === 'buscar_disponibilidade'
        ? { data: '2027-01-04', horarios: [{ horario: '15:30' }] }
        : { error: 'CALENDAR_UNAVAILABLE' },
    )
    mockChatCreate.mockResolvedValue(
      streamToolCall('reservar_consulta', { data: '2027-01-04', hora: '15:30' }),
    )
    try {
      await request(app).post(`/chat/${TENANT}`).send({ sessionId, messages: [{ role: 'user', content: '15:30' }] })
      expect((await SessionModel.findOne({ sessionId }))?.journey?.bookingFailureCount).toBe(1)
      const second = await request(app).post(`/chat/${TENANT}`).send({ sessionId, messages: [{ role: 'user', content: '15:30' }] })
      expect((await SessionModel.findOne({ sessionId }))?.journey?.bookingFailureCount).toBe(2)
      expect(second.text).toContain('HANDOFF_ESCALATE_AFTER_RETRIES')
      expect(second.text).toContain('contacto@clinica.pt')
      expect(second.text.indexOf('contacto@clinica.pt')).toBeLessThan(second.text.indexOf('"done":true'))
      expect((await SessionModel.findOne({ sessionId }))?.journey?.bookingFailureCount).toBe(2)
    } finally {
      handler.mockRestore()
    }
  })

  it('asks for a missing patient name without losing the active schedule offer', async () => {
    const sessionId = await seedJourney({ patientName: null })
    const offer = await seedOffer(sessionId)
    const handler = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) => {
      if (call.function === 'buscar_disponibilidade') return { data: '2027-01-04', horarios: [{ horario: '15:30' }] }
      throw new Error('proposal must not be created')
    })
    try {
      const response = await request(app).post(`/chat/${TENANT}/options/select`).send({
        sessionId,
        tipo: 'selecionar_horario',
        data: '2027-01-04',
        hora: '15:30',
        scheduleOfferId: offer.scheduleOfferId,
      })
      expect(response.status).toBe(200)
      expect(response.text).toContain('nome completo')
      expect(await ScheduleOfferModel.findOne({ scheduleOfferId: offer.scheduleOfferId, status: 'active' })).not.toBeNull()
      expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(0)
    } finally {
      handler.mockRestore()
    }
  })

  it('returns structured external and unavailable outcomes without creating a proposal', async () => {
    const externalSession = await seedJourney()
    const externalOffer = await seedOffer(externalSession)
    const unavailableSession = await seedJourney()
    const unavailableOffer = await seedOffer(unavailableSession)
    const handler = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) => {
      if (call.function !== 'buscar_disponibilidade') throw new Error('proposal must not be created')
      return call.sessionId === externalSession
        ? { error: 'CALENDAR_UNAVAILABLE' }
        : { data: '2027-01-04', horarios: [] }
    })
    try {
      const external = await request(app).post(`/chat/${TENANT}/options/select`).send({
        sessionId: externalSession,
        tipo: 'selecionar_horario',
        data: '2027-01-04',
        hora: '15:30',
        scheduleOfferId: externalOffer.scheduleOfferId,
      })
      const unavailable = await request(app).post(`/chat/${TENANT}/options/select`).send({
        sessionId: unavailableSession,
        tipo: 'selecionar_horario',
        data: '2027-01-04',
        hora: '15:30',
        scheduleOfferId: unavailableOffer.scheduleOfferId,
      })
      expect(external.text).toContain('EXTERNAL_SERVICE_ERROR')
      expect(unavailable.text).toContain('TIME_SLOT_UNAVAILABLE')
      expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(0)
    } finally {
      handler.mockRestore()
    }
  })

  it('d) exercises click and text entry for the same date/time through the Express routes', async () => {
    const clickSession = await seedJourney()
    const textSession = await seedJourney()
    const clickOffer = await seedOffer(clickSession)
    const handler = vi.spyOn(agendaTool, 'handler').mockResolvedValue({ mensagem: 'Proposta criada.', propostaId: 'diag-parity', proposta: { resumo: {} } } as never)
    mockChatCreate.mockResolvedValueOnce(streamToolCall('reservar_consulta', { data: '2027-01-04', hora: '15:30' })).mockResolvedValueOnce(streamText('Proposta criada.'))
    try {
      const click = await request(app).post(`/chat/${TENANT}/options/select`).send({ sessionId: clickSession, tipo: 'selecionar_horario', data: '2027-01-04', hora: '15:30', scheduleOfferId: clickOffer.scheduleOfferId })
      const text = await request(app).post(`/chat/${TENANT}`).send({ sessionId: textSession, messages: [{ role: 'user', content: '15:30' }] })
      expect(click.status).toBe(200)
      expect(text.status).toBe(200)
      expect(handler).toHaveBeenCalled()
    } finally {
      handler.mockRestore()
    }
  })

  it('e) rejects a stale card after the date changes', async () => {
    const sessionId = await seedJourney({ resolvedDate: '2027-01-05' })
    const handler = vi.spyOn(agendaTool, 'handler')
    try {
      const response = await request(app).post(`/chat/${TENANT}/options/select`).send({ sessionId, tipo: 'selecionar_horario', data: '2027-01-04', hora: '15:30' })
      expect(response.status).toBe(200)
      expect(response.text).toContain('já não é válida')
      expect(handler).not.toHaveBeenCalledWith(expect.objectContaining({ function: 'reservar_consulta' }))
    } finally {
      handler.mockRestore()
    }
  })

  it('f) preserves a previously extracted tomorrow/time pair until the route can continue', async () => {
    const sessionId = await seedJourney({ resolvedDate: '2027-01-04', resolvedTime: '15:00' })
    mockChatCreate.mockResolvedValue(streamText('Qual serviço pretende marcar?'))
    const response = await request(app).post(`/chat/${TENANT}`).send({ sessionId, messages: [{ role: 'user', content: 'primeira consulta' }] })
    expect(response.status).toBe(200)
    const journey = await SessionModel.findOne({ sessionId }).lean()
    expect(journey?.journey?.resolvedDate).toBe('2027-01-04')
    expect(journey?.journey?.resolvedTime).toBe('15:00')
  })

  it('rejects catalog IDs supplied by an LLM and resolves only persisted catalog context', async () => {
    const sessionId = await seedJourney()
    const journey = await SessionModel.findOne({ sessionId }).then((item) => item!.journey!)
    const catalogDoc = await OperationalCatalogModel.findOne({ tenantSlug: TENANT }).lean()
    const result = resolveBookingContext({
      catalog: catalogDoc as never,
      journey: { ...journey, resolvedProfessionalId: 'id-from-llm' },
      tenantSlug: TENANT,
      channel: 'web',
      tenantConfig: tenant(),
    })
    expect(result.code).toBe('CONTEXT_INCOMPLETE')
    expect(result.missing).toContain('professional')
  })

  it('does not execute a booking tool when the LLM tries to provide catalog IDs directly', async () => {
    const sessionId = await seedJourney()
    mockChatCreate
      .mockResolvedValueOnce(
        streamToolCall('reservar_consulta', {
        unitId: 'llm-unit',
        specialtyId: 'llm-specialty',
        professionalId: 'llm-professional',
        serviceId: 'llm-service',
        data: '2027-01-04',
        hora: '15:30',
        }),
      )
      .mockResolvedValueOnce(streamText('Proposta criada.'))
    const handler = vi.spyOn(agendaTool, 'handler')
    try {
      const response = await request(app).post(`/chat/${TENANT}`).send({
        sessionId,
        messages: [{ role: 'user', content: 'marcar às 15:30' }],
      })
      expect(response.status).toBe(200)
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({
        function: 'reservar_consulta',
        arguments: expect.objectContaining({
          unitId: 'uc',
          specialtyId: 'general',
          professionalId: 'ana-monteiro',
          serviceId: 'first',
        }),
      }))
      expect(JSON.stringify(handler.mock.calls)).not.toContain('llm-unit')
    } finally {
      handler.mockRestore()
    }
  })

  it('guards retry_same_action against an existing effect and escalates after two failures', () => {
    expect(decideExternalRetry({ appointmentStatus: 'active', failureCount: 1 }).nextAction).toBe('continue')
    expect(decideExternalRetry({ paymentStatus: 'pending', failureCount: 1 }).nextAction).toBe('continue')
    expect(decideExternalRetry({ failureCount: 2 }).nextAction).toBe('offer_human_fallback')
    expect(decideExternalRetry({ failureCount: 1 }).nextAction).toBe('retry_same_action')
  })

  it('keeps the legacy route when the orchestrator flag is disabled', async () => {
    const sessionId = await seedJourney()
    mockGetTenant.mockResolvedValue(
      ok({ ...tenant(), agent: { enabled: false, clickableOptions: true, bookingOrchestratorEnabled: false } }),
    )
    const handler = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) => {
      if (call.function === 'buscar_disponibilidade') return { data: '2027-01-04', horarios: [{ horario: '15:30' }] }
      return { mensagem: 'Proposta criada.', propostaId: 'legacy-proposal', proposta: { resumo: {} } }
    })
    try {
      const response = await request(app).post(`/chat/${TENANT}/options/select`).send({ sessionId, tipo: 'selecionar_horario', data: '2027-01-04', hora: '15:30' })
      expect(response.status).toBe(200)
      expect(handler.mock.calls.map(([call]) => call.function)).toEqual([
        'buscar_disponibilidade',
        'reservar_consulta',
      ])
    } finally {
      handler.mockRestore()
    }
  })

  it('persists the listed Web schedule for the legacy flag and accepts the same click', async () => {
    const sessionId = await seedJourney()
    mockGetTenant.mockResolvedValue(
      ok({ ...tenant(), agent: { enabled: false, clickableOptions: true, bookingOrchestratorEnabled: false } }),
    )
    mockChatCreate
      .mockResolvedValueOnce(streamToolCall('buscar_disponibilidade', {
        unitId: 'uc',
        specialtyId: 'general',
        professionalId: 'ana-monteiro',
        serviceId: 'first',
        data: '2027-01-04',
      }))
      .mockResolvedValueOnce(streamText('Escolha um horário.'))
    const handler = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) => {
      if (call.function === 'buscar_disponibilidade') {
        return { data: '2027-01-04', horarios: [{ horario: '15:30' }] }
      }
      return {
        mensagem: 'Proposta criada. Pronto para o pagamento de teste.',
        propostaId: 'legacy-route-proposal',
        proposta: { resumo: { profissional: 'Dra. Ana Monteiro', hora: '15:30' } },
      }
    })
    try {
      const listed = await request(app)
        .post(`/chat/${TENANT}`)
        .send({
          sessionId,
          clientCapabilities: ['options'],
          messages: [{ role: 'user', content: 'quais horários existem para 04/01?' }],
        })
      expect(listed.status).toBe(200)
      const offer = await ScheduleOfferModel.findOne({ sessionId, status: 'active' }).lean()
      expect(offer?.scheduleOfferId).toEqual(expect.any(String))
      expect(listed.text).toContain(offer!.scheduleOfferId)

      const selected = await request(app)
        .post(`/chat/${TENANT}/options/select`)
        .send({
          sessionId,
          tipo: 'selecionar_horario',
          data: '2027-01-04',
          hora: '15:30',
          scheduleOfferId: offer!.scheduleOfferId,
        })
      expect(selected.status).toBe(200)
      expect(selected.text).toContain('Proposta criada')
      expect(selected.text).toContain('legacy-route-proposal')
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({
        function: 'reservar_consulta',
        arguments: expect.objectContaining({
          professionalId: 'ana-monteiro',
          serviceId: 'first',
          data: '2027-01-04',
          hora: '15:30',
        }),
      }))
    } finally {
      handler.mockRestore()
    }
  })

  it('accepts the same listed time written in text and leaves the flow payment-ready', async () => {
    const sessionId = await seedJourney()
    const offer = await seedOffer(sessionId)
    mockGetTenant.mockResolvedValue(
      ok({ ...tenant(), agent: { enabled: false, clickableOptions: true, bookingOrchestratorEnabled: false } }),
    )
    mockChatCreate
      .mockResolvedValueOnce(streamToolCall('reservar_consulta', {
        unitId: 'uc', specialtyId: 'general', professionalId: 'ana-monteiro', serviceId: 'first',
        data: '2027-01-04', hora: '15:30', scheduleOfferId: offer.scheduleOfferId,
      }))
      .mockResolvedValueOnce(streamText('Proposta criada. Pronto para confirmar e pagar.'))
    const handler = vi.spyOn(agendaTool, 'handler').mockResolvedValue({
      mensagem: 'Proposta criada. Pronto para confirmar e pagar.',
      propostaId: 'legacy-text-proposal',
      proposta: { resumo: { hora: '15:30' } },
    } as never)
    try {
      const response = await request(app).post(`/chat/${TENANT}`).send({
        sessionId,
        messages: [{ role: 'user', content: '15h30' }],
      })
      expect(response.status).toBe(200)
      expect(response.text).toContain('Proposta criada')
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({
        function: 'reservar_consulta',
        arguments: expect.objectContaining({ hora: '15:30', scheduleOfferId: offer.scheduleOfferId }),
      }))
    } finally {
      handler.mockRestore()
    }
  })

  it('rejects a slot that becomes occupied after listing and never reaches payment', async () => {
    const sessionId = await seedJourney()
    const offer = await seedOffer(sessionId)
    mockGetTenant.mockResolvedValue(
      ok({ ...tenant(), agent: { enabled: false, clickableOptions: true, bookingOrchestratorEnabled: false } }),
    )
    const handler = vi.spyOn(agendaTool, 'handler').mockImplementation(async (call) => {
      if (call.function === 'reservar_consulta') {
        return { error: 'SLOT_UNAVAILABLE', mensagem: 'O horário foi ocupado entretanto.' }
      }
      return { data: '2027-01-04', horarios: [{ horario: '15:30' }] }
    })
    try {
      const response = await request(app).post(`/chat/${TENANT}/options/select`).send({
        sessionId,
        tipo: 'selecionar_horario',
        data: '2027-01-04',
        hora: '15:30',
        scheduleOfferId: offer.scheduleOfferId,
      })
      expect(response.status).toBe(200)
      expect(response.text).toContain('ocupado')
      expect(response.text).not.toContain('checkout')
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({ function: 'reservar_consulta' }))
      expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(0)
    } finally {
      handler.mockRestore()
    }
  })
})
