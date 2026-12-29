import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import { AuditLogModel } from '../src/models/audit-log.model'
import { SessionModel } from '../src/models/session.model'
import { createApp } from '../src/app'
import { generateTokens } from '../src/services/auth.service'
import { ok } from '../src/core/result'
import type { TenantConfig } from '../../shared/types'

const mockGetTenant = vi.hoisted(() => vi.fn())
const mockSendTenantWhatsAppMessage = vi.hoisted(() => vi.fn())

vi.mock('../src/services/tenant.service', () => ({
  getTenant: mockGetTenant,
  evictTenantCache: vi.fn(),
}))
vi.mock('../src/services/whatsapp-outbound.service', () => ({
  sendTenantWhatsAppMessage: mockSendTenantWhatsAppMessage,
}))

const app = createApp()
const TENANT = 'whatsapp-handoff-route-test'
const OTHER_TENANT = 'whatsapp-handoff-other-tenant'

function makeConfig(slug: string): TenantConfig {
  return {
    slug,
    persona: { name: 'Bot', systemPrompt: 'test' },
    secretHash: 'configured-for-test',
    llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
    rag: { topK: 5, namespace: slug },
    ui: { logo: '/l.svg', primaryColor: '#000', placeholder: '?', displayName: 'Bot' },
    whatsapp: { fromEnv: `TWILIO_${slug.toUpperCase().replace(/-/g, '_')}_WHATSAPP_FROM` },
  }
}

function editorToken(tenant = TENANT): string {
  return generateTokens(tenant, 'tenant_editor').accessToken
}

async function createConversation(overrides: Record<string, unknown> = {}) {
  return SessionModel.create({
    tenantSlug: TENANT,
    sessionId: `whatsapp:${TENANT}:+351912000001`,
    actorKey: 'whatsapp:+351912000001',
    channel: 'whatsapp',
    messages: [{ role: 'user', content: 'Preciso de ajuda', senderType: 'patient' }],
    handoffStatus: 'waiting_human',
    handoffSummary: {
      intent: 'scheduling',
      collectedData: { specialty: 'dermatologia' },
      transferReason: 'Pedido explícito de humano',
    },
    ...overrides,
  })
}

beforeEach(async () => {
  await Promise.all([
    SessionModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT] } }),
    AuditLogModel.deleteMany({ tenant: { $in: [TENANT, OTHER_TENANT] } }),
  ])
  mockGetTenant.mockReset().mockImplementation(async (slug: string) => ok(makeConfig(slug)))
  mockSendTenantWhatsAppMessage.mockReset().mockResolvedValue({ messageSids: ['SM-human-1'] })
})

describe('P1.6 Admin WhatsApp handoff — RBAC e isolamento', () => {
  it('lista e detalha apenas conversas do tenant e exige tenant_editor+', async () => {
    const conversation = await createConversation()
    await SessionModel.create({
      tenantSlug: OTHER_TENANT,
      sessionId: conversation.sessionId,
      actorKey: conversation.actorKey,
      channel: 'whatsapp',
      messages: [],
      handoffStatus: 'waiting_human',
    })

    const token = editorToken()
    const list = await request(app)
      .get(`/admin/${TENANT}/conversations`)
      .set('Authorization', `Bearer ${token}`)
    expect(list.status).toBe(200)
    expect(list.body.conversations).toHaveLength(1)
    expect(list.body.conversations[0].tenantSlug).toBe(TENANT)

    const detail = await request(app)
      .get(`/admin/${TENANT}/conversations/${conversation.sessionId}`)
      .set('Authorization', `Bearer ${token}`)
    expect(detail.status).toBe(200)

    const crossTenantDetail = await request(app)
      .get(`/admin/${OTHER_TENANT}/conversations/${conversation.sessionId}`)
      .set('Authorization', `Bearer ${editorToken(OTHER_TENANT)}`)
    expect(crossTenantDetail.status).toBe(200)
    expect(crossTenantDetail.body.conversation.tenantSlug).toBe(OTHER_TENANT)

    const wrongTenantToken = await request(app)
      .get(`/admin/${TENANT}/conversations`)
      .set('Authorization', `Bearer ${editorToken(OTHER_TENANT)}`)
    expect(wrongTenantToken.status).toBe(403)

    const unauthenticated = await request(app).get(`/admin/${TENANT}/conversations`)
    expect(unauthenticated.status).toBe(401)
  })
})

describe('P1.6 Admin WhatsApp handoff — claim, TTL, retoma e concorrência', () => {
  it('assume atomicamente, grava TTL de 8h, audita e retoma o bot', async () => {
    const conversation = await createConversation()
    const claimed = await request(app)
      .post(`/admin/${TENANT}/conversations/${conversation.sessionId}/claim`)
      .set('Authorization', `Bearer ${editorToken()}`)
    expect(claimed.status).toBe(200)
    expect(claimed.body.conversation.handoffStatus).toBe('human_active')

    const saved = await SessionModel.findOne({ sessionId: conversation.sessionId, tenantSlug: TENANT }).lean()
    expect(saved?.handoffStatus).toBe('human_active')
    expect(saved?.handoffPausedUntil?.getTime()).toBeGreaterThan(Date.now() + 7.9 * 60 * 60 * 1000)
    await expect(AuditLogModel.exists({ tenant: TENANT, action: 'whatsapp_handoff_claimed', source: conversation.sessionId })).resolves.toBeTruthy()

    const resumed = await request(app)
      .post(`/admin/${TENANT}/conversations/${conversation.sessionId}/resume-bot`)
      .set('Authorization', `Bearer ${editorToken()}`)
    expect(resumed.status).toBe(200)
    expect(resumed.body.conversation.handoffStatus).toBe('bot')
    await expect(AuditLogModel.exists({ tenant: TENANT, action: 'whatsapp_handoff_resumed', source: conversation.sessionId })).resolves.toBeTruthy()
  })

  it('permite apenas um claim concorrente e devolve conflito ao segundo operador', async () => {
    const conversation = await createConversation()
    const [first, second] = await Promise.all(
      [editorToken(), editorToken()].map((token) =>
        request(app)
          .post(`/admin/${TENANT}/conversations/${conversation.sessionId}/claim`)
          .set('Authorization', `Bearer ${token}`),
      ),
    )
    expect([first.status, second.status].sort()).toEqual([200, 409])
    await expect(AuditLogModel.countDocuments({ tenant: TENANT, action: 'whatsapp_handoff_claimed' })).resolves.toBe(1)
  })

  it('trata TTL expirado como bot novamente e não permite envio humano sem novo claim', async () => {
    const conversation = await createConversation({
      handoffStatus: 'human_active',
      handoffPausedUntil: new Date(Date.now() - 1000),
    })
    const list = await request(app)
      .get(`/admin/${TENANT}/conversations?status=waiting_human`)
      .set('Authorization', `Bearer ${editorToken()}`)
    expect(list.status).toBe(200)
    expect(list.body.conversations).toHaveLength(0)

    const send = await request(app)
      .post(`/admin/${TENANT}/conversations/${conversation.sessionId}/messages`)
      .set('Authorization', `Bearer ${editorToken()}`)
      .send({ body: 'Mensagem depois do TTL', to: '+351999999999' })
    expect(send.status).toBe(409)
    expect(mockSendTenantWhatsAppMessage).not.toHaveBeenCalled()
  })
})

describe('P1.6 Admin WhatsApp handoff — envio, destinatário, falhas e auditoria', () => {
  it('usa o telefone da sessão, ignora destino no body e audita apenas após envio', async () => {
    const conversation = await createConversation({
      handoffStatus: 'human_active',
      handoffPausedUntil: new Date(Date.now() + 60 * 60 * 1000),
    })
    const response = await request(app)
      .post(`/admin/${TENANT}/conversations/${conversation.sessionId}/messages`)
      .set('Authorization', `Bearer ${editorToken()}`)
      .send({ body: 'Resposta da receção', to: '+351999999999' })
    expect(response.status).toBe(201)
    expect(mockSendTenantWhatsAppMessage).toHaveBeenCalledWith(TENANT, '+351912000001', 'Resposta da receção')

    const saved = await SessionModel.findOne({ sessionId: conversation.sessionId, tenantSlug: TENANT }).lean()
    expect(saved?.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Resposta da receção', senderType: 'human' })
    await expect(AuditLogModel.exists({ tenant: TENANT, action: 'whatsapp_human_message_sent', source: conversation.sessionId })).resolves.toBeTruthy()
  })

  it('devolve erro claro quando WHATSAPP_ENABLED está desligado e não persiste mensagem', async () => {
    const conversation = await createConversation({
      handoffStatus: 'human_active',
      handoffPausedUntil: new Date(Date.now() + 60 * 60 * 1000),
    })
    mockSendTenantWhatsAppMessage.mockRejectedValueOnce(new Error('WhatsApp está desativado; nenhuma mensagem foi enviada'))
    const before = await SessionModel.findOne({ sessionId: conversation.sessionId, tenantSlug: TENANT }).lean()

    const response = await request(app)
      .post(`/admin/${TENANT}/conversations/${conversation.sessionId}/messages`)
      .set('Authorization', `Bearer ${editorToken()}`)
      .send({ body: 'Não deve sair' })
    expect(response.status).toBe(502)
    expect(response.body.error).toMatchObject({ code: 'WHATSAPP_SEND_FAILED' })

    const after = await SessionModel.findOne({ sessionId: conversation.sessionId, tenantSlug: TENANT }).lean()
    expect(after?.messages).toHaveLength((before?.messages.length ?? 0) + 1)
    expect(after?.messages.at(-1)).toMatchObject({ deliveryStatus: 'failed', deliveryErrorCode: 'WHATSAPP_SEND_FAILED' })
    await expect(AuditLogModel.exists({ tenant: TENANT, action: 'whatsapp_human_message_sent', source: conversation.sessionId })).resolves.toBeFalsy()
  })

  it('rejeita texto vazio ou acima do limite de segmentação', async () => {
    const conversation = await createConversation({
      handoffStatus: 'human_active',
      handoffPausedUntil: new Date(Date.now() + 60 * 60 * 1000),
    })
    const empty = await request(app)
      .post(`/admin/${TENANT}/conversations/${conversation.sessionId}/messages`)
      .set('Authorization', `Bearer ${editorToken()}`)
      .send({ body: '   ' })
    expect(empty.status).toBe(400)

    const tooLong = await request(app)
      .post(`/admin/${TENANT}/conversations/${conversation.sessionId}/messages`)
      .set('Authorization', `Bearer ${editorToken()}`)
      .send({ body: 'x'.repeat(16001) })
    expect(tooLong.status).toBe(400)
    expect(mockSendTenantWhatsAppMessage).not.toHaveBeenCalled()
  })

  it('bloqueia mensagem livre fora da janela WhatsApp de 24 horas', async () => {
    const conversation = await createConversation({
      handoffStatus: 'human_active',
      handoffPausedUntil: new Date(Date.now() + 60 * 60 * 1000),
      messages: [{ role: 'user', content: 'mensagem antiga', senderType: 'patient', createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) }],
    })
    const response = await request(app)
      .post(`/admin/${TENANT}/conversations/${conversation.sessionId}/messages`)
      .set('Authorization', `Bearer ${editorToken()}`)
      .send({ body: 'Resposta fora da janela', idempotencyKey: 'window-closed-1' })
    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('WHATSAPP_24H_WINDOW_CLOSED')
    expect(mockSendTenantWhatsAppMessage).not.toHaveBeenCalled()
  })

  it('não duplica uma mensagem do atendente com o mesmo idempotencyKey', async () => {
    const conversation = await createConversation({
      handoffStatus: 'human_active',
      handoffPausedUntil: new Date(Date.now() + 60 * 60 * 1000),
      messages: [{ role: 'user', content: 'mensagem recente', senderType: 'patient', createdAt: new Date() }],
    })
    const payload = { body: 'Resposta idempotente', idempotencyKey: 'message-idempotency-1' }
    const first = await request(app).post(`/admin/${TENANT}/conversations/${conversation.sessionId}/messages`).set('Authorization', `Bearer ${editorToken()}`).send(payload)
    const second = await request(app).post(`/admin/${TENANT}/conversations/${conversation.sessionId}/messages`).set('Authorization', `Bearer ${editorToken()}`).send(payload)
    expect(first.status).toBe(201)
    expect(second.status).toBe(200)
    expect(mockSendTenantWhatsAppMessage).toHaveBeenCalledOnce()
  })
})
