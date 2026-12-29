import { afterEach, describe, expect, it, vi } from 'vitest'

const mockClaim = vi.hoisted(() => vi.fn())
const mockProcess = vi.hoisted(() => vi.fn())
const mockDeliver = vi.hoisted(() => vi.fn())
const mockEnv = vi.hoisted(() => ({ WHATSAPP_ENABLED: false }))
const mockGetJob = vi.hoisted(() => vi.fn())
const mockCompleteWithoutReply = vi.hoisted(() => vi.fn())

vi.mock('../src/env', () => ({ env: mockEnv }))
vi.mock('../src/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../src/repositories/whatsapp-inbound-job.repository', () => ({
  claimWhatsAppInboundJob: mockClaim,
  getWhatsAppInboundJob: mockGetJob,
  completeWhatsAppInboundWithoutReply: mockCompleteWithoutReply,
}))
vi.mock('../src/services/whatsapp.service', () => ({
  processWhatsAppMessage: mockProcess,
  deliverPreparedWhatsAppReply: mockDeliver,
}))

import {
  notifyWhatsAppInboundWorker,
  startWhatsAppInboundWorker,
  stopWhatsAppInboundWorker,
} from '../src/services/whatsapp-inbound.worker'

describe('WhatsApp inbound worker lifecycle', () => {
  afterEach(async () => {
    await stopWhatsAppInboundWorker()
    mockEnv.WHATSAPP_ENABLED = false
    vi.clearAllMocks()
  })

  it('stays inactive when WhatsApp is disabled', async () => {
    startWhatsAppInboundWorker()
    notifyWhatsAppInboundWorker()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(mockClaim).not.toHaveBeenCalled()
    expect(mockProcess).not.toHaveBeenCalled()
  })

  it('shutdown is safe and idempotent when no job is running', async () => {
    await expect(stopWhatsAppInboundWorker()).resolves.toBeUndefined()
    await expect(stopWhatsAppInboundWorker()).resolves.toBeUndefined()
    expect(mockDeliver).not.toHaveBeenCalled()
  })

  it('aguarda job ativo durante shutdown e não inicia novo claim', async () => {
    mockEnv.WHATSAPP_ENABLED = true
    let release: (() => void) | undefined
    mockClaim.mockResolvedValue({
      _id: 'job-running', tenantSlug: 'demo', messageSid: 'MM-running',
      from: 'whatsapp:+351900000001', body: 'Olá', media: { numMedia: 0, items: [] },
      phase: 'agent', leaseId: 'lease-running', status: 'processing', attempts: 0,
    })
    mockProcess.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve }))
    mockGetJob.mockResolvedValue({ status: 'processing', phase: 'agent' })

    startWhatsAppInboundWorker()
    notifyWhatsAppInboundWorker()
    await vi.waitFor(() => expect(mockProcess).toHaveBeenCalledTimes(1))
    const stopping = stopWhatsAppInboundWorker()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(mockClaim).toHaveBeenCalledTimes(1)
    release?.()
    await stopping
    expect(mockClaim).toHaveBeenCalledTimes(1)
  })
})
