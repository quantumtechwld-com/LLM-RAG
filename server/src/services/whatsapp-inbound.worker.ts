import { env } from '../env'
import { logger } from '../logger'
import {
  claimWhatsAppInboundJob,
  completeWhatsAppInboundWithoutReply,
  getWhatsAppInboundJob,
} from '@repositories/whatsapp-inbound-job.repository'
import { processWhatsAppMessage, deliverPreparedWhatsAppReply } from './whatsapp.service'

let running = false
let stopping = false
let wakeRequested = false
let timer: NodeJS.Timeout | undefined

function schedule(delay = 5_000): void {
  if (stopping || !env.WHATSAPP_ENABLED || timer) return
  timer = setTimeout(() => {
    timer = undefined
    void runOnce()
  }, delay)
}

async function runOnce(): Promise<void> {
  if (running || stopping || !env.WHATSAPP_ENABLED) return
  running = true
  let processedJob = false
  try {
    const job = await claimWhatsAppInboundJob()
    if (!job) {
      if (wakeRequested) {
        wakeRequested = false
        return void schedule(0)
      }
      return
    }
    wakeRequested = false
    processedJob = true
    if (job.phase === 'send' && job.responseBody && job.sessionId && job.outboundIdempotencyKey) {
      await deliverPreparedWhatsAppReply({
        jobId: String(job._id),
        tenantSlug: job.tenantSlug,
        to: job.from,
        sessionId: job.sessionId,
        actorKey: job.actorKey ?? '',
        clientMessageId: job.outboundIdempotencyKey,
        body: job.responseBody,
        attempts: job.attempts,
        ...(job.sendAttemptedAt ? { sendAttemptedAt: job.sendAttemptedAt } : {}),
      })
    } else {
      await processWhatsAppMessage(job.tenantSlug, job.from, job.body, job.messageSid, job.media, {
        jobId: String(job._id),
        ...(job.leaseId ? { leaseId: job.leaseId } : {}),
      })
      const afterProcessing = await getWhatsAppInboundJob(String(job._id))
      if (afterProcessing?.status === 'processing' && afterProcessing.phase === 'agent') {
        await completeWhatsAppInboundWithoutReply(String(job._id))
      }
    }
  } catch (error) {
    logger.error(
      {
        event: 'whatsapp.worker.failed',
        errorName: error instanceof Error ? error.name : 'UnknownError',
      },
      'WhatsApp job failed',
    )
  } finally {
    running = false
    if (!stopping) schedule(processedJob ? 0 : 5_000)
  }
}

export function notifyWhatsAppInboundWorker(): void {
  if (!env.WHATSAPP_ENABLED || stopping) return
  wakeRequested = true
  if (!running) {
    if (timer) clearTimeout(timer)
    timer = undefined
    void runOnce()
  }
}

export function startWhatsAppInboundWorker(): void {
  stopping = false
  if (env.WHATSAPP_ENABLED) schedule(0)
}

export async function stopWhatsAppInboundWorker(): Promise<void> {
  stopping = true
  if (timer) clearTimeout(timer)
  timer = undefined
  const deadline = Date.now() + 5_000
  while (running && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
  if (running)
    logger.warn({ event: 'whatsapp.worker.shutdown_timeout' }, 'WhatsApp worker shutdown timed out')
}
