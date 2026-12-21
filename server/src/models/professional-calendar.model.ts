import { Schema, model, type Document } from 'mongoose'

export interface IEncryptedCalendarSecret {
  version: 'v1'
  keyId: string
  nonce: string
  tag: string
  ciphertext: string
}

const EncryptedCalendarSecretSchema = new Schema<IEncryptedCalendarSecret>(
  {
    version: { type: String, required: true, enum: ['v1'] },
    keyId: { type: String, required: true },
    nonce: { type: String, required: true },
    tag: { type: String, required: true },
    ciphertext: { type: String, required: true },
  },
  { _id: false },
)

export interface IProfessionalCalendarConnection extends Document {
  tenantSlug: string
  professionalId: string
  googleSub?: string
  email: string
  emailVerified: boolean
  scopes?: string[]
  availabilityEnabled: boolean
  encryptedRefreshToken: IEncryptedCalendarSecret
  status?: 'connected' | 'revocation_pending' | 'revocation_processing' | 'revocation_failed'
  revocationAttempts?: number
  revocationNextAttemptAt?: Date
  revocationLastAttemptAt?: Date
  revocationRequestedAt?: Date
  syncLeaseId?: string
  syncLeaseUntil?: Date
  connectedAt: Date
  createdAt: Date
  updatedAt: Date
}

const ProfessionalCalendarConnectionSchema = new Schema<IProfessionalCalendarConnection>(
  {
    tenantSlug: { type: String, required: true },
    professionalId: { type: String, required: true },
    googleSub: { type: String },
    email: { type: String, required: true },
    emailVerified: { type: Boolean, required: true },
    scopes: { type: [String], default: [] },
    availabilityEnabled: { type: Boolean, default: false },
    encryptedRefreshToken: { type: EncryptedCalendarSecretSchema, required: true },
    status: {
      type: String,
      enum: ['connected', 'revocation_pending', 'revocation_processing', 'revocation_failed'],
      default: 'connected',
    },
    revocationAttempts: { type: Number, min: 0, default: 0 },
    revocationNextAttemptAt: { type: Date },
    revocationLastAttemptAt: { type: Date },
    revocationRequestedAt: { type: Date },
    syncLeaseId: { type: String },
    syncLeaseUntil: { type: Date },
    connectedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true },
)

ProfessionalCalendarConnectionSchema.index(
  { tenantSlug: 1, professionalId: 1 },
  { unique: true, name: 'uniq_professional_calendar_connection' },
)
ProfessionalCalendarConnectionSchema.index(
  { tenantSlug: 1, googleSub: 1 },
  {
    unique: true,
    name: 'uniq_active_tenant_google_sub',
    partialFilterExpression: {
      status: 'connected',
      googleSub: { $type: 'string' },
    },
  },
)
ProfessionalCalendarConnectionSchema.index(
  { status: 1, revocationNextAttemptAt: 1, revocationLastAttemptAt: 1 },
  { name: 'professional_calendar_revocation_queue' },
)

export const ProfessionalCalendarConnectionModel = model<IProfessionalCalendarConnection>(
  'ProfessionalCalendarConnection',
  ProfessionalCalendarConnectionSchema,
)

export interface IProfessionalCalendarOAuthState extends Document {
  stateHash: string
  tenantSlug: string
  professionalId: string
  actorId: string
  encryptedCodeVerifier: IEncryptedCalendarSecret
  expiresAt: Date
  createdAt: Date
}

const ProfessionalCalendarOAuthStateSchema = new Schema<IProfessionalCalendarOAuthState>(
  {
    stateHash: { type: String, required: true, unique: true },
    tenantSlug: { type: String, required: true },
    professionalId: { type: String, required: true },
    actorId: { type: String, required: true },
    encryptedCodeVerifier: { type: EncryptedCalendarSecretSchema, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
)

ProfessionalCalendarOAuthStateSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: 'professional_calendar_oauth_state_ttl' },
)
ProfessionalCalendarOAuthStateSchema.index(
  { tenantSlug: 1, professionalId: 1, actorId: 1 },
  { name: 'professional_calendar_oauth_scope' },
)

export const ProfessionalCalendarOAuthStateModel = model<IProfessionalCalendarOAuthState>(
  'ProfessionalCalendarOAuthState',
  ProfessionalCalendarOAuthStateSchema,
)
