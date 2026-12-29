import { beforeEach, describe, expect, it } from 'vitest'
import { WhatsAppInboundJobModel } from '../src/models/whatsapp-inbound-job.model'
import {
  claimWhatsAppInboundJob,
  createWhatsAppInboundJob,
  markWhatsAppInboundPrepared,
  markWhatsAppInboundSendStarted,
  markWhatsAppInboundTerminal,
  completeWhatsAppInboundWithoutReply,
} from '../src/repositories/whatsapp-inbound-job.repository'

const TENANT = 'whatsapp-job-test'

describe('WhatsApp inbound durable jobs', () => {
  beforeEach(async () => {
    await WhatsAppInboundJobModel.deleteMany({ tenantSlug: TENANT })
  })

  it('persists once and deduplicates by tenant and MessageSid', async () => {
    const input = {
      tenantSlug: TENANT,
      messageSid: 'MM-DURABLE-1',
      from: 'whatsapp:+351900000001',
      body: 'Olá',
      media: { numMedia: 0, items: [] },
    }
    await expect(createWhatsAppInboundJob(input)).resolves.toBe(true)
    await expect(createWhatsAppInboundJob(input)).resolves.toBe(false)
    expect(await WhatsAppInboundJobModel.countDocuments({ tenantSlug: TENANT })).toBe(1)
  })

  it('claims a pending job and reclaims processing after lease expiry', async () => {
    await createWhatsAppInboundJob({
      tenantSlug: TENANT,
      messageSid: 'MM-DURABLE-2',
      from: 'whatsapp:+351900000002',
      body: 'Teste',
      media: { numMedia: 0, items: [] },
    })
    const first = await claimWhatsAppInboundJob(new Date())
    expect(first?.status).toBe('processing')
    const second = await claimWhatsAppInboundJob(new Date(Date.now() + 31_000))
    expect(second?._id.toString()).toBe(first?._id.toString())
  })

  it('stores phase two data, marks send start, and cleans payload on completion', async () => {
    await createWhatsAppInboundJob({
      tenantSlug: TENANT,
      messageSid: 'MM-DURABLE-3',
      from: 'whatsapp:+351900000003',
      body: 'Resposta',
      media: { numMedia: 0, items: [] },
    })
    const job = await claimWhatsAppInboundJob()
    expect(job).not.toBeNull()
    await markWhatsAppInboundPrepared({
      jobId: String(job?._id),
      ...(job?.leaseId ? { leaseId: job.leaseId } : {}),
      responseBody: 'Resposta pronta',
      sessionId: 'whatsapp:job-test:actor',
      actorKey: 'whatsapp:+351900000003',
      outboundIdempotencyKey: 'outbound:MM-DURABLE-3',
    })
    await markWhatsAppInboundSendStarted(String(job?._id))
    await markWhatsAppInboundTerminal(String(job?._id), 'completed')
    const saved = await WhatsAppInboundJobModel.findById(job?._id).select('+from +body +responseBody +actorKey +sendAttemptedAt').lean()
    expect(saved?.status).toBe('completed')
    expect(saved?.responseBody).toBeUndefined()
    expect(saved?.body).toBeUndefined()
  })

  it('completes a claimed job without a bot reply and cleans its payload', async () => {
    await createWhatsAppInboundJob({
      tenantSlug: TENANT,
      messageSid: 'MM-DURABLE-4',
      from: 'whatsapp:+351900000004',
      body: 'Pedido de atendimento humano',
      media: { numMedia: 0, items: [] },
    })
    const job = await claimWhatsAppInboundJob()
    await completeWhatsAppInboundWithoutReply(String(job?._id))
    const saved = await WhatsAppInboundJobModel.findById(job?._id).select('+from +body').lean()
    expect(saved?.status).toBe('completed')
    expect(saved?.body).toBeUndefined()
  })
})
