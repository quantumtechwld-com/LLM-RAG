import { Schema, model, type Document } from 'mongoose'

/**
 * F1a — Admin login email OTP (custom, sent via Resend — see services/otp.service.ts).
 * Stores only a SHA-256 hash of the code, never the plaintext. One document per
 * (tenantSlug, email); a new request overwrites the previous code (upsert).
 */
export interface IEmailOtpCode extends Document {
  tenantSlug: string
  email: string
  codeHash: string
  attempts: number
  expiresAt: Date
}

const EmailOtpCodeSchema = new Schema<IEmailOtpCode>({
  tenantSlug: { type: String, required: true },
  email: { type: String, required: true },
  codeHash: { type: String, required: true },
  attempts: { type: Number, required: true, default: 0 },
  expiresAt: { type: Date, required: true },
})

EmailOtpCodeSchema.index({ tenantSlug: 1, email: 1 }, { unique: true })
EmailOtpCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export const EmailOtpCodeModel = model<IEmailOtpCode>('EmailOtpCode', EmailOtpCodeSchema)
