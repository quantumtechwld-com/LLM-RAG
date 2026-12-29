import { describe, it, expect, beforeEach } from 'vitest'
import { SessionModel } from '../src/models/session.model'
import {
  appendMessage,
  appendPaymentConfirmationIfAbsent,
  getHistory,
  getSessionJourney,
  updateSessionJourney,
  claimPendingAppointmentTime,
  reserveWhatsAppHumanMessage,
  requestWhatsAppHumanHandoff,
  getWhatsAppHandoff,
} from '../src/repositories/session.repository'

const TENANT = 'clinica-demo'
const SESSION = 'session-abc-123'
const ACTOR = 'public:clinica-demo:test-actor'

beforeEach(async () => {
  // Scope delete to this test's session ID to avoid interfering with parallel test files
  await SessionModel.deleteMany({ sessionId: SESSION })
})

describe('getHistory', () => {
  it('returns empty array when session does not exist', async () => {
    const history = await getHistory('unknown-session', TENANT)
    expect(history).toEqual([])
  })

  it('returns messages in insertion order', async () => {
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'user', content: 'Olá' })
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'assistant', content: 'Olá! Como posso ajudar?' })
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'user', content: 'Quais os horários?' })

    const history = await getHistory(SESSION, TENANT)

    expect(history).toHaveLength(3)
    expect(history[0]).toEqual({ role: 'user', content: 'Olá' })
    expect(history[1]).toEqual({ role: 'assistant', content: 'Olá! Como posso ajudar?' })
    expect(history[2]).toEqual({ role: 'user', content: 'Quais os horários?' })
  })

  it('sessions are scoped by tenantSlug', async () => {
    await appendMessage(SESSION, 'tenant-a', 'actor-a', { role: 'user', content: 'Mensagem A' })
    await appendMessage(SESSION, 'tenant-b', 'actor-b', { role: 'user', content: 'Mensagem B' })

    const historyA = await getHistory(SESSION, 'tenant-a')
    const historyB = await getHistory(SESSION, 'tenant-b')

    expect(historyA).toHaveLength(1)
    expect(historyA[0]?.content).toBe('Mensagem A')
    expect(historyB).toHaveLength(1)
    expect(historyB[0]?.content).toBe('Mensagem B')
  })
})

describe('appendMessage', () => {
  it('creates session on first message (upsert)', async () => {
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'user', content: 'Primeira mensagem' })

    const count = await SessionModel.countDocuments({ sessionId: SESSION, tenantSlug: TENANT })
    expect(count).toBe(1)
  })

  it('appends to existing session without creating duplicates', async () => {
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'user', content: 'Um' })
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'assistant', content: 'Dois' })
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'user', content: 'Três' })

    const count = await SessionModel.countDocuments({ sessionId: SESSION, tenantSlug: TENANT })
    expect(count).toBe(1)

    const history = await getHistory(SESSION, TENANT)
    expect(history).toHaveLength(3)
  })

  it('persists all message roles correctly', async () => {
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'system', content: 'Contexto do sistema' })
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'user', content: 'Pergunta' })
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'assistant', content: 'Resposta' })

    const history = await getHistory(SESSION, TENANT)

    expect(history[0]?.role).toBe('system')
    expect(history[1]?.role).toBe('user')
    expect(history[2]?.role).toBe('assistant')
  })

  it('does not return history for a different actorKey on the same tenant/session', async () => {
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'user', content: 'Privada' })

    const history = await getHistory(SESSION, TENANT, 'public:clinica-demo:other-actor')

    expect(history).toEqual([])
  })

  it('rejects reusing an existing sessionId with a different actorKey', async () => {
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'user', content: 'Original' })

    const result = await appendMessage(SESSION, TENANT, 'public:clinica-demo:attacker', { role: 'user', content: 'Ataque' })

    expect(result).toBe('conflict')
  })
})

describe('payment confirmation persistence', () => {
  it('appends a confirmation once and remains idempotent on retries', async () => {
    await appendMessage(SESSION, TENANT, ACTOR, { role: 'user', content: 'Pagamento iniciado' })

    await expect(appendPaymentConfirmationIfAbsent({
      sessionId: SESSION,
      tenantSlug: TENANT,
      actorKey: ACTOR,
      key: 'payment-confirmed:cs_test_1',
      content: 'Pagamento confirmado!'
    })).resolves.toBe(true)

    await expect(appendPaymentConfirmationIfAbsent({
      sessionId: SESSION,
      tenantSlug: TENANT,
      actorKey: ACTOR,
      key: 'payment-confirmed:cs_test_1',
      content: 'Pagamento confirmado!'
    })).resolves.toBe(false)

    const history = await getHistory(SESSION, TENANT, ACTOR)
    expect(history.filter((message) => message.paymentConfirmationKey === 'payment-confirmed:cs_test_1')).toHaveLength(1)
  })
})

describe('session journey', () => {
  it('returns null when journey does not exist', async () => {
    const journey = await getSessionJourney(SESSION, TENANT)
    expect(journey).toBeNull()
  })

  it('creates and updates structured journey state', async () => {
    const firstResult = await updateSessionJourney(SESSION, TENANT, ACTOR, {
      currentStage: 'otp_pending',
      normalizedPhone: '+351 912 000 000',
      isPhoneVerified: false,
      otpSentAt: new Date('2026-07-15T10:00:00.000Z'),
    })

    expect(firstResult).toBe('created')

    const created = await getSessionJourney(SESSION, TENANT)
    expect(created).not.toBeNull()
    expect(created?.currentStage).toBe('otp_pending')
    expect(created?.normalizedPhone).toBe('351912000000')
    expect(created?.isPhoneVerified).toBe(false)
    expect(created?.otpSentAt?.toISOString()).toBe('2026-07-15T10:00:00.000Z')

    const secondResult = await updateSessionJourney(SESSION, TENANT, ACTOR, {
      currentStage: 'otp_verified',
      isPhoneVerified: true,
      otpVerifiedAt: new Date('2026-07-15T10:01:00.000Z'),
      specialty: 'ortopedia',
    })

    expect(secondResult).toBe('updated')

    const updated = await getSessionJourney(SESSION, TENANT)
    expect(updated?.currentStage).toBe('otp_verified')
    expect(updated?.normalizedPhone).toBe('351912000000')
    expect(updated?.isPhoneVerified).toBe(true)
    expect(updated?.specialty).toBe('ortopedia')
    expect(updated?.otpVerifiedAt?.toISOString()).toBe('2026-07-15T10:01:00.000Z')
  })

  it('rejects journey updates from a different actorKey', async () => {
    await updateSessionJourney(SESSION, TENANT, ACTOR, { currentStage: 'otp_pending' })

    const result = await updateSessionJourney(SESSION, TENANT, 'public:clinica-demo:other', {
      currentStage: 'otp_verified',
    })

    expect(result).toBe('conflict')
  })

  it('claims pendingTime once and rejects an expired or second claim', async () => {
    const expiresAt = new Date(Date.now() + 60_000)
    await updateSessionJourney(SESSION, TENANT, ACTOR, {
      currentStage: 'otp_verified',
      pendingTime: '16:00',
      pendingTimeDate: '2026-12-24',
      pendingTimeExpiresAt: expiresAt,
      pendingTimeAttempts: 1,
    })

    await expect(
      claimPendingAppointmentTime({
        sessionId: SESSION,
        tenantSlug: TENANT,
        actorKey: ACTOR,
        time: '16:00',
        date: '2026-12-24',
      }),
    ).resolves.toBe(true)
    await expect(
      claimPendingAppointmentTime({
        sessionId: SESSION,
        tenantSlug: TENANT,
        actorKey: ACTOR,
        time: '16:00',
        date: '2026-12-24',
      }),
    ).resolves.toBe(false)
    expect((await getSessionJourney(SESSION, TENANT))?.pendingTime).toBeUndefined()
  })

  it('does not claim a pendingTime after its ten-minute lease expires', async () => {
    await updateSessionJourney(SESSION, TENANT, ACTOR, {
      currentStage: 'otp_verified',
      pendingTime: '16:00',
      pendingTimeDate: '2026-12-24',
      pendingTimeExpiresAt: new Date(Date.now() - 1),
    })
    await expect(
      claimPendingAppointmentTime({
        sessionId: SESSION,
        tenantSlug: TENANT,
        actorKey: ACTOR,
        time: '16:00',
        date: '2026-12-24',
      }),
    ).resolves.toBe(false)
  })
})

describe('WhatsApp handoff hardening', () => {
  const whatsappSession = 'whatsapp:handoff-hardening:+351900000001'

  beforeEach(async () => {
    await SessionModel.deleteMany({ sessionId: whatsappSession })
  })

  it('reconciles a pending human message without silently resending it', async () => {
    await SessionModel.create({
      sessionId: whatsappSession,
      tenantSlug: TENANT,
      actorKey: 'whatsapp:+351900000001',
      channel: 'whatsapp',
      messages: [{
        role: 'assistant', content: 'Mensagem', senderType: 'human', actor: 'admin',
        clientMessageId: 'stuck-message', deliveryStatus: 'pending',
        createdAt: new Date(Date.now() - 121_000),
      }],
      handoffStatus: 'human_active',
    })

    const result = await reserveWhatsAppHumanMessage({
      sessionId: whatsappSession,
      tenantSlug: TENANT,
      actorKey: 'whatsapp:+351900000001',
      clientMessageId: 'stuck-message',
      body: 'Mensagem',
      actor: 'admin',
    })

    expect(result.reserved).toBe(false)
    expect(result.existing?.deliveryStatus).toBe('delivery_unknown')
    expect(await SessionModel.countDocuments({ sessionId: whatsappSession })).toBe(1)
  })

  it('persists the real handoff reason and starts a new notification cycle', async () => {
    await SessionModel.create({
      sessionId: whatsappSession,
      tenantSlug: TENANT,
      actorKey: 'whatsapp:+351900000001',
      channel: 'whatsapp',
      messages: [],
      handoffStatus: 'bot',
      handoffNotificationSentAt: new Date(),
    })
    await requestWhatsAppHumanHandoff(
      whatsappSession,
      TENANT,
      'outside_hours',
      'Pedido fora de horário',
    )
    const session = await SessionModel.findOne({ sessionId: whatsappSession }).lean()
    expect(session?.handoffReason).toBe('outside_hours')
    expect(session?.handoffNotificationSentAt).toBeUndefined()
  })

  it('expires a handoff and clears its notification cycle', async () => {
    await SessionModel.create({
      sessionId: whatsappSession,
      tenantSlug: TENANT,
      actorKey: 'whatsapp:+351900000001',
      channel: 'whatsapp',
      messages: [],
      handoffStatus: 'waiting_human',
      handoffPausedUntil: new Date(Date.now() - 1_000),
      handoffNotificationSentAt: new Date(),
    })
    const handoff = await getWhatsAppHandoff(whatsappSession, TENANT)
    const session = await SessionModel.findOne({ sessionId: whatsappSession }).lean()
    expect(handoff?.expired).toBe(true)
    expect(session?.handoffStatus).toBe('bot')
    expect(session?.handoffNotificationSentAt).toBeUndefined()
  })
})
