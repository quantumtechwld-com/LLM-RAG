import { Schema, model, type Document } from 'mongoose'
import type { WhatsAppInboundMedia } from '@services/whatsapp-audio.service'

export type WhatsAppInboundJobStatus =
  | 'pending'
  | 'processing'
  | 'retry'
  | 'completed'
  | 'failed'
  | 'delivery_unknown'
  | 'dead_letter'

export interface IWhatsAppInboundJob extends Document {
  tenantSlug: string
  messageSid: string
  from: string
  body: string
  media?: WhatsAppInboundMedia
  status: WhatsAppInboundJobStatus
  phase: 'agent' | 'send'
  attempts: number
  sendAttemptedAt?: Date
  nextAttemptAt?: Date
  leaseId?: string
  leaseExpiresAt?: Date
  responseBody?: string
  sessionId?: string
  actorKey?: string
  outboundIdempotencyKey?: string
  errorCode?: string
  expiresAt: Date
  createdAt: Date
  updatedAt: Date
}

const WhatsAppInboundJobSchema = new Schema<IWhatsAppInboundJob>(
  {
    tenantSlug: { type: String, required: true },
    messageSid: { type: String, required: true },
    from: { type: String, required: true, select: false },
    body: { type: String, required: true, select: false },
    media: { type: Schema.Types.Mixed, select: false },
    status: {
      type: String,
      enum: [
        'pending',
        'processing',
        'retry',
        'completed',
        'failed',
        'delivery_unknown',
        'dead_letter',
      ],
      required: true,
      default: 'pending',
    },
    phase: { type: String, enum: ['agent', 'send'], required: true, default: 'agent' },
    attempts: { type: Number, required: true, default: 0 },
    sendAttemptedAt: { type: Date },
    nextAttemptAt: { type: Date },
    leaseId: { type: String, select: false },
    leaseExpiresAt: { type: Date },
    responseBody: { type: String, select: false },
    sessionId: { type: String },
    actorKey: { type: String, select: false },
    outboundIdempotencyKey: { type: String },
    errorCode: { type: String },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
)

WhatsAppInboundJobSchema.index(
  { tenantSlug: 1, messageSid: 1 },
  { unique: true, name: 'uniq_whatsapp_inbound_job' },
)
WhatsAppInboundJobSchema.index(
  { status: 1, nextAttemptAt: 1, leaseExpiresAt: 1 },
  { name: 'whatsapp_inbound_job_claim' },
)
WhatsAppInboundJobSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: 'ttl_whatsapp_inbound_job' },
)

export const WhatsAppInboundJobModel = model<IWhatsAppInboundJob>(
  'WhatsAppInboundJob',
  WhatsAppInboundJobSchema,
)
