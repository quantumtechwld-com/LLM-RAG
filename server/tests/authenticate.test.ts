/**
 * authenticate middleware tests
 *
 * Verifies the authenticate() middleware that protects tenant routes.
 * Uses GET /waitlist/:tenant as the test endpoint — it requires
 * requireRole('knowledge_manager'), so a valid knowledge_manager token passes end-to-end.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import request from 'supertest'
import bcrypt from 'bcryptjs'
import type { TenantConfig } from '../../shared/types'

// ── Mock env to allow NODE_ENV mutation between tests ─────────────────────────
// vi.hoisted runs after globalSetup, so process.env has the test JWT secrets.
const mockEnv = vi.hoisted(() => ({
  NODE_ENV: 'test' as 'test' | 'development' | 'production',
  PORT: 3001,
  MONGODB_URI: process.env['MONGODB_URI'] ?? '',
  OPENAI_API_KEY: 'sk-test',
  OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
  OPENAI_CHAT_MODEL: 'gpt-4o-mini',
  CORS_ORIGIN: 'http://localhost:5173',
  CONFIGS_DIR: process.env['CONFIGS_DIR'] ?? './configs',
  TWILIO_ACCOUNT_SID: '',
  TWILIO_AUTH_TOKEN: '',
  TWILIO_SMS_FROM: '',
  NOTIFICATIONS_ENABLED: false,
  TWILIO_VERIFY_SERVICE_SID: '',
  OTP_ENABLED: false,
  REMINDER_CRON: '0 18 * * *',
  MONGODB_VECTOR_INDEX: '',
  JWT_ACCESS_SECRET: process.env['JWT_ACCESS_SECRET'] ?? 'test-jwt-access-secret-min-32-chars-here!!',
  JWT_REFRESH_SECRET: process.env['JWT_REFRESH_SECRET'] ?? 'test-jwt-refresh-secret-different-val-here!',
  JWT_ACCESS_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '7d',
  BRAPI_TOKEN: '',
  TWELVE_DATA_API_KEY: '',
  FMP_API_KEY: '',
}))

vi.mock('../src/env', () => ({ env: mockEnv }))

// ── Mock tenant.service ───────────────────────────────────────────────────────
const mockGetTenant = vi.hoisted(() => vi.fn())
vi.mock('../src/services/tenant.service', () => ({
  getTenant: mockGetTenant,
  evictTenantCache: vi.fn(),
}))

// ── Mock OpenAI (imported transitively by createApp) ─────────────────────────
vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: vi.fn() },
    chat: { completions: { create: vi.fn() } },
  })),
}))

import { createApp } from '../src/app'
import { generateTokens } from '../src/services/auth.service'
import { ok } from '../src/core/result'
import { WaitlistModel } from '../src/models/waitlist.model'

const app = createApp()
const TENANT = 'auth-mw-test-tenant'
let TENANT_HASH: string

function makeConfig(overrides: Partial<TenantConfig> = {}): TenantConfig {
  return {
    slug: TENANT,
    persona: { name: 'Bot', systemPrompt: 'test' },
    llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
    rag: { topK: 5, namespace: TENANT },
    ui: { logo: '/l.svg', primaryColor: '#000', placeholder: '?', displayName: 'Bot' },
    ...overrides,
  }
}

beforeAll(async () => {
  TENANT_HASH = await bcrypt.hash('test-password', 1)
})

beforeEach(async () => {
  // Always restore NODE_ENV to test between tests
  mockEnv.NODE_ENV = 'test'
  mockGetTenant.mockReset()
  // Clean up any waitlist entries to avoid DB state leakage
  await WaitlistModel.deleteMany({ tenantSlug: TENANT })
})

// ─── Tenant without secretHash ────────────────────────────────────────────────

describe('authenticate — public tenant (no secretHash)', () => {
  it('grants super_admin access in test mode — GET /waitlist returns 200', async () => {
    // No secretHash → public tenant → authenticate grants super_admin in non-production
    mockGetTenant.mockResolvedValue(ok(makeConfig()))

    const res = await request(app).get(`/waitlist/${TENANT}`)

    // super_admin (level 3) passes requireRole('knowledge_manager') (level 2)
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(0)
  })

  it('returns 503 NOT_CONFIGURED when NODE_ENV is production and tenant has no secretHash', async () => {
    mockGetTenant.mockResolvedValue(ok(makeConfig()))  // no secretHash
    mockEnv.NODE_ENV = 'production'

    try {
      const res = await request(app).get(`/waitlist/${TENANT}`)

      expect(res.status).toBe(503)
      expect(res.body.error.code).toBe('NOT_CONFIGURED')
    } finally {
      mockEnv.NODE_ENV = 'test'
    }
  })
})

// ─── Tenant with secretHash (JWT auth enforced) ───────────────────────────────

describe('authenticate — secured tenant (with secretHash)', () => {
  beforeEach(() => {
    mockGetTenant.mockResolvedValue(ok(makeConfig({ secretHash: TENANT_HASH })))
  })

  it('returns 401 when Authorization header is absent', async () => {
    const res = await request(app).get(`/waitlist/${TENANT}`)

    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('UNAUTHORIZED')
  })

  it('returns 401 when Authorization header has wrong scheme', async () => {
    const res = await request(app)
      .get(`/waitlist/${TENANT}`)
      .set('Authorization', 'Basic dXNlcjpwYXNz')

    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('UNAUTHORIZED')
  })

  it('returns 401 for an invalid JWT string', async () => {
    const res = await request(app)
      .get(`/waitlist/${TENANT}`)
      .set('Authorization', 'Bearer not.a.real.jwt.token')

    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('UNAUTHORIZED')
  })

  it('returns 403 when token sub does not match the tenant in the route', async () => {
    // Token issued for a different tenant
    const { accessToken } = generateTokens('completely-different-tenant', 'super_admin')

    const res = await request(app)
      .get(`/waitlist/${TENANT}`)
      .set('Authorization', `Bearer ${accessToken}`)

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('FORBIDDEN')
  })

  it('grants access with a valid knowledge_manager token for the correct tenant', async () => {
    const { accessToken } = generateTokens(TENANT, 'knowledge_manager')

    const res = await request(app)
      .get(`/waitlist/${TENANT}`)
      .set('Authorization', `Bearer ${accessToken}`)

    expect(res.status).toBe(200)
  })

  it('sets tenantRole correctly — tenant_editor token is rejected by requireRole(knowledge_manager)', async () => {
    const { accessToken } = generateTokens(TENANT, 'tenant_editor')

    const res = await request(app)
      .get(`/waitlist/${TENANT}`)
      .set('Authorization', `Bearer ${accessToken}`)

    // authenticate passes (valid token for correct tenant), but requireRole blocks
    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('FORBIDDEN')
  })
})
