import { Schema, model, type Document } from 'mongoose'

export interface IOtpSessionVerification extends Document {
  tenantSlug: string
  sessionKey: string
  normalizedPhone: string
  expiresAt: Date
}

const OtpSessionVerificationSchema = new Schema<IOtpSessionVerification>({
  tenantSlug: { type: String, required: true },
  sessionKey: { type: String, required: true },
  normalizedPhone: { type: String, required: true },
  expiresAt: { type: Date, required: true },
})

OtpSessionVerificationSchema.index(
  { tenantSlug: 1, sessionKey: 1, normalizedPhone: 1 },
  { unique: true },
)
OtpSessionVerificationSchema.index({ tenantSlug: 1, sessionKey: 1 })
OtpSessionVerificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export const OtpSessionVerificationModel = model<IOtpSessionVerification>(
  'OtpSessionVerification',
  OtpSessionVerificationSchema,
)
