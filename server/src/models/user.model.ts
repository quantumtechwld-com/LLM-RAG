import { Schema, model, type Document } from 'mongoose'
import type { TenantRole } from '@shared/types'

/**
 * F1a — Dynamic admin users per tenant.
 *
 * Replaces the old `roleSecretHashes` shared-secret model (one bcrypt hash per role, shared by
 * everyone using the Admin panel for a tenant) with individually named users. Authentication is
 * passwordless: a user requests a one-time code sent to their email (Twilio Verify, email
 * channel) and exchanges a valid code for a JWT — see `user-auth.service.ts`.
 *
 * Only admin-capable roles are represented here. `tenant_editor` remains tied to the
 * `secretHash` chat-key mechanism (`?key=` auto-login) and is unrelated to this model.
 */
export type AdminUserRole = Extract<TenantRole, 'knowledge_manager' | 'super_admin'>

export interface IUser extends Document {
  tenantSlug: string
  email: string
  name?: string
  role: AdminUserRole
  active: boolean
  createdAt: Date
  updatedAt: Date
  lastLoginAt?: Date
}

const UserSchema = new Schema<IUser>(
  {
    tenantSlug: { type: String, required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    // Required for every user created from now on (enforced by CreateUserBodySchema in
    // admin.route.ts) — optional here only to avoid breaking users created before this field
    // existed. Used for identification in the panel and in audit log entries; email remains
    // the system/login identifier.
    name: { type: String, trim: true },
    role: { type: String, required: true, enum: ['knowledge_manager', 'super_admin'] },
    active: { type: Boolean, required: true, default: true },
    lastLoginAt: { type: Date },
  },
  { timestamps: true },
)

UserSchema.index({ tenantSlug: 1, email: 1 }, { unique: true })

export const UserModel = model<IUser>('User', UserSchema)
