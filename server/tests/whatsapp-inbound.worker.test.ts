import { afterEach, describe, expect, it, vi } from 'vitest'

const mockClaim = vi.hoisted(() => vi.fn())
const mockProcess = vi.hoisted(() => vi.fn())
const mockDeliver = vi.hoisted(() => vi.fn())
const mockEnv = vi.hoisted(() => ({ WHATSAPP_ENABLED: false }))

vi.mock('../src/env', () => ({ env: mockEnv }))
vi.mock('../src/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../src/repositories/whatsapp-inbound-job.repository', () => ({
  claimWhatsAppInboundJob: mockClaim,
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
})
