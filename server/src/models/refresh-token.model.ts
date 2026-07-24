import { Schema, model, type Document } from 'mongoose'
import type { TenantRole } from '@shared/types'

export interface IRefreshToken extends Document {
  tokenHash: string // SHA-256 hex of the raw refresh token
  tenantSlug: string
  expiresAt: Date
  revokedAt?: Date
  role?: TenantRole
  // Snapshot of the individual user's identity at token-issue time (F1a passwordless login) —
  // carried across refresh rotations so the new access token keeps identifying the real user
  // in audit log entries instead of falling back to the bare role. Absent for tenant_editor
  // chat-key tokens and legacy sessions issued before this field existed.
  email?: string
  name?: string
}

const RefreshTokenSchema = new Schema<IRefreshToken>({
  tokenHash: { type: String, required: true, unique: true },
  tenantSlug: { type: String, required: true, index: true },
  expiresAt: { type: Date, required: true },
  revokedAt: { type: Date },
  role: { type: String },
  email: { type: String },
  name: { type: String },
})

// Auto-delete expired tokens — MongoDB TTL index
RefreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export const RefreshTokenModel = model<IRefreshToken>('RefreshToken', RefreshTokenSchema)
