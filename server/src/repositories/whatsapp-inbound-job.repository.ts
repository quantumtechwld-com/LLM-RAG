import mongoose from 'mongoose'
import { randomUUID } from 'node:crypto'
import {
  WhatsAppInboundJobModel,
  type IWhatsAppInboundJob,
} from '@models/whatsapp-inbound-job.model'
import type { WhatsAppInboundMedia } from '@services/whatsapp-audio.service'

const JOB_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const WHATSAPP_JOB_LEASE_MS = 30_000
export const WHATSAPP_JOB_MAX_ATTEMPTS = 3

export type CreateWhatsAppInboundJobInput = {
  tenantSlug: string
  messageSid: string
  from: string
  body: string
  media: WhatsAppInboundMedia
}

function isDuplicate(error: unknown): boolean {
  return error instanceof mongoose.mongo.MongoServerError && error.code === 11000
}

export async function createWhatsAppInboundJob(
  input: CreateWhatsAppInboundJobInput,
): Promise<boolean> {
  await WhatsAppInboundJobModel.init()
  try {
    await WhatsAppInboundJobModel.create({
      ...input,
      status: 'pending',
      phase: 'agent',
      attempts: 0,
      expiresAt: new Date(Date.now() + JOB_TTL_MS),
    })
    return true
  } catch (error) {
    if (isDuplicate(error)) return false
    throw error
  }
}

export async function claimWhatsAppInboundJob(
  now = new Date(),
): Promise<IWhatsAppInboundJob | null> {
  const leaseId = randomUUID()
  return WhatsAppInboundJobModel.findOneAndUpdate(
    {
      $or: [
        { status: 'pending' },
        { status: 'retry', nextAttemptAt: { $lte: now } },
        { status: 'processing', leaseExpiresAt: { $lte: now } },
      ],
    },
    {
      $set: {
        status: 'processing',
        leaseId,
        leaseExpiresAt: new Date(now.getTime() + WHATSAPP_JOB_LEASE_MS),
      },
    },
    { sort: { createdAt: 1 }, new: true, runValidators: true },
  )
    .select('+from +body +media +responseBody +actorKey +leaseId')
    .lean()
    .exec() as Promise<IWhatsAppInboundJob | null>
}

export async function markWhatsAppInboundPrepared(input: {
  jobId: string
  leaseId?: string
  responseBody: string
  sessionId: string
  actorKey: string
  outboundIdempotencyKey: string
}): Promise<void> {
  await WhatsAppInboundJobModel.updateOne(
    { _id: input.jobId, ...(input.leaseId ? { leaseId: input.leaseId } : {}) },
    {
      $set: {
        phase: 'send',
        status: 'processing',
        responseBody: input.responseBody,
        sessionId: input.sessionId,
        actorKey: input.actorKey,
        outboundIdempotencyKey: input.outboundIdempotencyKey,
      },
    },
  ).exec()
}

export async function markWhatsAppInboundRetry(jobId: string, errorCode: string): Promise<void> {
  await WhatsAppInboundJobModel.updateOne(
    { _id: jobId },
    {
      $set: { status: 'retry', errorCode, nextAttemptAt: new Date(Date.now() + 5_000) },
      $unset: { leaseId: 1, leaseExpiresAt: 1, sendAttemptedAt: 1 },
      $inc: { attempts: 1 },
    },
  ).exec()
}

export async function markWhatsAppInboundSendStarted(jobId: string): Promise<boolean> {
  const result = await WhatsAppInboundJobModel.updateOne(
    { _id: jobId, status: 'processing' },
    { $set: { sendAttemptedAt: new Date() } },
  ).exec()
  return result.matchedCount === 1
}

export async function markWhatsAppInboundTerminal(
  jobId: string,
  status: 'completed' | 'failed' | 'delivery_unknown' | 'dead_letter',
  errorCode?: string,
): Promise<void> {
  await WhatsAppInboundJobModel.updateOne(
    { _id: jobId },
    {
      $set: { status, ...(errorCode ? { errorCode } : {}) },
      $unset: {
        from: 1,
        body: 1,
        media: 1,
        responseBody: 1,
        actorKey: 1,
        leaseId: 1,
        leaseExpiresAt: 1,
        sendAttemptedAt: 1,
      },
    },
  ).exec()
}

export async function getWhatsAppInboundJob(
  jobId: string,
): Promise<Pick<IWhatsAppInboundJob, 'status' | 'phase'> | null> {
  return WhatsAppInboundJobModel.findById(jobId)
    .select('status phase')
    .lean()
    .exec() as Promise<Pick<IWhatsAppInboundJob, 'status' | 'phase'> | null>
}

export async function completeWhatsAppInboundWithoutReply(jobId: string): Promise<void> {
  await WhatsAppInboundJobModel.updateOne(
    { _id: jobId, status: 'processing', phase: 'agent' },
    {
      $set: { status: 'completed' },
      $unset: {
        from: 1,
        body: 1,
        media: 1,
        responseBody: 1,
        actorKey: 1,
        leaseId: 1,
        leaseExpiresAt: 1,
        sendAttemptedAt: 1,
      },
    },
  ).exec()
}

export async function releaseWhatsAppInboundLease(jobId: string): Promise<void> {
  await WhatsAppInboundJobModel.updateOne(
    { _id: jobId },
    { $unset: { leaseId: 1, leaseExpiresAt: 1 } },
  ).exec()
}
