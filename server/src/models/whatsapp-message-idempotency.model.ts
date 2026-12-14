import { Schema, model, type Document } from 'mongoose'

export interface IWhatsAppMessageIdempotency extends Document {
  tenantSlug: string
  messageSid: string
  expiresAt: Date
}

const WhatsAppMessageIdempotencySchema = new Schema<IWhatsAppMessageIdempotency>(
  {
    tenantSlug: { type: String, required: true },
    messageSid: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false },
)

WhatsAppMessageIdempotencySchema.index(
  { tenantSlug: 1, messageSid: 1 },
  { unique: true, name: 'uniq_whatsapp_receipt_per_tenant' },
)
WhatsAppMessageIdempotencySchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: 'ttl_whatsapp_receipt' },
)

export const WhatsAppMessageIdempotencyModel = model<IWhatsAppMessageIdempotency>(
  'WhatsAppMessageIdempotency',
  WhatsAppMessageIdempotencySchema,
)
