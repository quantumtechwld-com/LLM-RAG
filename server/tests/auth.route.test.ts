import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import request from 'supertest'
import bcrypt from 'bcryptjs'
import { RefreshTokenModel } from '../src/models/refresh-token.model'
import { UserModel } from '../src/models/user.model'
import type { TenantConfig } from '../../shared/types'

// ── Mock OpenAI and tenant.service before app import ─────────────────────────

const mockGetTenant = vi.hoisted(() => vi.fn())
vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: vi.fn() },
    chat: { completions: { create: vi.fn() } },
  })),
}))
vi.mock('../src/services/tenant.service', () => ({ getTenant: mockGetTenant, evictTenantCache: vi.fn() }))

import { createApp } from '../src/app'

const app = createApp()
const TENANT = 'auth-route-test'
const PASSWORD = 'route-test-secret'
let PASSWORD_HASH: string

function makeTenantConfig(overrides: Partial<TenantConfig> = {}): TenantConfig {
  return {
    slug: TENANT,
    persona: { name: 'Bot', systemPrompt: 'You are a bot.' },
    llm: { model: 'gpt-4o-mini', temperature: 0.3, maxTokens: 1000 },
    rag: { topK: 5, namespace: TENANT },
    ui: { logo: '/logo.svg', primaryColor: '#000', placeholder: '?', displayName: 'Bot' },
    ...overrides,
  }
}

import { ok, err } from '../src/core/result'
import { AppError, ErrorCode } from '../src/core/errors'
import { verifyAccessToken } from '../src/services/auth.service'

beforeAll(async () => {
  PASSWORD_HASH = await bcrypt.hash(PASSWORD, 1)
})

beforeEach(async () => {
  await RefreshTokenModel.deleteMany({ tenantSlug: TENANT })
  mockGetTenant.mockReset()
})

// ─── POST /auth/login ─────────────────────────────────────────────────────────

describe('POST /auth/login', () => {
  it('returns 400 when body is missing required fields', async () => {
    const res = await request(app).post('/auth/login').send({})
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })

  it('returns 400 when tenantSlug is empty', async () => {
    const res = await request(app).post('/auth/login').send({ tenantSlug: '', secret: 'x' })
    expect(res.status).toBe(400)
  })

  it('returns 401 when credentials are wrong', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ secretHash: PASSWORD_HASH })))

    const res = await request(app)
      .post('/auth/login')
      .send({ tenantSlug: TENANT, secret: 'wrong-password' })

    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('UNAUTHORIZED')
  })

  // SEC-011: login normalises all failures to UNAUTHORIZED — prevents tenant enumeration
  it('returns 401 when tenant does not exist', async () => {
    mockGetTenant.mockResolvedValue(err(new AppError(ErrorCode.TENANT_NOT_FOUND, 'not found', 404)))

    const res = await request(app)
      .post('/auth/login')
      .send({ tenantSlug: 'ghost', secret: PASSWORD })

    expect(res.status).toBe(401)
  })

  it('returns 200 with accessToken and refreshToken on success', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ secretHash: PASSWORD_HASH })))

    const res = await request(app)
      .post('/auth/login')
      .send({ tenantSlug: TENANT, secret: PASSWORD })

    expect(res.status).toBe(200)
    expect(typeof res.body.accessToken).toBe('string')
    expect(typeof res.body.refreshToken).toBe('string')
  })

  // F1a: roleSecretHashes deprecated — /auth/login now rejects any role other than
  // tenant_editor. Elevated roles authenticate via /auth/admin/request-otp + verify-otp.
  it('rejects role other than tenant_editor (roleSecretHashes deprecated)', async () => {
    const kmHash = await bcrypt.hash('km-pass', 1)
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({
      secretHash: PASSWORD_HASH,
      roleSecretHashes: { knowledge_manager: kmHash },
    })))

    const res = await request(app)
      .post('/auth/login')
      .send({ tenantSlug: TENANT, secret: 'km-pass', role: 'knowledge_manager' })

    expect(res.status).toBe(401)
  })
})

// ─── POST /auth/refresh ───────────────────────────────────────────────────────

describe('POST /auth/refresh', () => {
  it('returns 400 when refreshToken is missing', async () => {
    const res = await request(app).post('/auth/refresh').send({})
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })

  it('returns 401 for an invalid refresh token', async () => {
    const res = await request(app)
      .post('/auth/refresh')
      .send({ refreshToken: 'invalid.token.value' })

    expect(res.status).toBe(401)
  })

  it('returns 200 with new token pair for a valid refresh token', async () => {
    // Obtain a valid refresh token via login
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ secretHash: PASSWORD_HASH })))
    const loginRes = await request(app)
      .post('/auth/login')
      .send({ tenantSlug: TENANT, secret: PASSWORD })
    const { refreshToken } = loginRes.body as { refreshToken: string }

    const res = await request(app).post('/auth/refresh').send({ refreshToken })

    expect(res.status).toBe(200)
    expect(typeof res.body.accessToken).toBe('string')
    expect(res.body.refreshToken).not.toBe(refreshToken)
  })

  it('returns 401 when refresh token is used a second time (rotation)', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ secretHash: PASSWORD_HASH })))
    const loginRes = await request(app)
      .post('/auth/login')
      .send({ tenantSlug: TENANT, secret: PASSWORD })
    const { refreshToken } = loginRes.body as { refreshToken: string }

    await request(app).post('/auth/refresh').send({ refreshToken })
    const res = await request(app).post('/auth/refresh').send({ refreshToken })

    expect(res.status).toBe(401)
  })
})

// ─── POST /auth/logout ────────────────────────────────────────────────────────

describe('POST /auth/logout', () => {
  it('returns 400 when refreshToken is missing', async () => {
    const res = await request(app).post('/auth/logout').send({})
    expect(res.status).toBe(400)
  })

  it('returns 204 and revokes the token', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ secretHash: PASSWORD_HASH })))
    const loginRes = await request(app)
      .post('/auth/login')
      .send({ tenantSlug: TENANT, secret: PASSWORD })
    const { refreshToken } = loginRes.body as { refreshToken: string }

    const res = await request(app).post('/auth/logout').send({ refreshToken })

    expect(res.status).toBe(204)
  })

  it('returns 204 even for an unknown token (graceful no-op)', async () => {
    const res = await request(app).post('/auth/logout').send({ refreshToken: 'unknown-token' })
    expect(res.status).toBe(204)
  })
})

// ─── POST /auth/public-token/:tenant ─────────────────────────────────────────

describe('POST /auth/public-token/:tenant', () => {
  it('returns 200 with accessToken for public tenant', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ publicChat: true })))

    const res = await request(app).post(`/auth/public-token/${TENANT}`)

    expect(res.status).toBe(200)
    expect(typeof res.body.accessToken).toBe('string')
    expect(res.body.accessToken.length).toBeGreaterThan(0)
  })

  it('returns 403 for tenant without publicChat flag (undefined)', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig()))

    const res = await request(app).post(`/auth/public-token/${TENANT}`)

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('FORBIDDEN')
  })

  it('returns 403 for tenant with publicChat: false', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ publicChat: false })))

    const res = await request(app).post(`/auth/public-token/${TENANT}`)

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('FORBIDDEN')
  })

  it('returns 404 for non-existent tenant', async () => {
    mockGetTenant.mockResolvedValue(err(new AppError(ErrorCode.TENANT_NOT_FOUND, 'not found', 404)))

    const res = await request(app).post('/auth/public-token/ghost-tenant')

    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe('TENANT_NOT_FOUND')
  })

  it('returned token is valid and scoped to public_chat', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ publicChat: true })))

    const res = await request(app).post(`/auth/public-token/${TENANT}`)

    expect(res.status).toBe(200)
    const payload = verifyAccessToken(res.body.accessToken as string)
    expect(payload.role).toBeUndefined()
    expect(payload.scope).toBe('public_chat')
    expect(payload.sub).toBe(TENANT)
  })

  it('does not require Authorization header', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ publicChat: true })))

    const res = await request(app).post(`/auth/public-token/${TENANT}`)
    // no Authorization header — must succeed
    expect(res.status).toBe(200)
  })
})

// ─── POST /auth/public-token/:tenant — allowedOrigins (widget embed allowlist) ──

describe('POST /auth/public-token/:tenant — allowedOrigins', () => {
  it('returns 200 when no allowedOrigins configured (retrocompatible, no Origin header)', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ publicChat: true })))

    const res = await request(app).post(`/auth/public-token/${TENANT}`)

    expect(res.status).toBe(200)
  })

  it('returns 200 when Origin header matches an allowlisted origin', async () => {
    mockGetTenant.mockResolvedValue(
      ok(makeTenantConfig({ publicChat: true, allowedOrigins: ['https://demo.quantumtechwld.com'] })),
    )

    const res = await request(app)
      .post(`/auth/public-token/${TENANT}`)
      .set('Origin', 'https://demo.quantumtechwld.com')

    expect(res.status).toBe(200)
  })

  it('returns 200 when Referer header matches an allowlisted origin (no Origin header)', async () => {
    mockGetTenant.mockResolvedValue(
      ok(makeTenantConfig({ publicChat: true, allowedOrigins: ['https://demo.quantumtechwld.com'] })),
    )

    const res = await request(app)
      .post(`/auth/public-token/${TENANT}`)
      .set('Referer', 'https://demo.quantumtechwld.com/site/grupo-saude-plus/')

    expect(res.status).toBe(200)
  })

  it('returns 403 when Origin header does not match any allowlisted origin', async () => {
    mockGetTenant.mockResolvedValue(
      ok(makeTenantConfig({ publicChat: true, allowedOrigins: ['https://demo.quantumtechwld.com'] })),
    )

    const res = await request(app)
      .post(`/auth/public-token/${TENANT}`)
      .set('Origin', 'https://attacker.example.com')

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('FORBIDDEN')
  })

  it('returns 403 when allowedOrigins is configured but no Origin/Referer header is sent', async () => {
    mockGetTenant.mockResolvedValue(
      ok(makeTenantConfig({ publicChat: true, allowedOrigins: ['https://demo.quantumtechwld.com'] })),
    )

    const res = await request(app).post(`/auth/public-token/${TENANT}`)

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('FORBIDDEN')
  })
})

// ─── F1a — POST /auth/admin/request-otp + /auth/admin/verify-otp ────────────
// OTP_ENABLED=false in tests (see server/tests/setup) → otp.service bypasses Twilio and
// verifyEmailOtp() accepts any code, so these tests exercise the route/service wiring
// (email lookup, role issuance, enumeration-safety) without needing to mock Twilio.

describe('POST /auth/admin/request-otp', () => {
  const OTP_TENANT = 'auth-otp-route-test'

  beforeEach(async () => {
    await UserModel.deleteMany({ tenantSlug: OTP_TENANT })
  })

  it('returns 204 for a registered active email', async () => {
    await UserModel.create({ tenantSlug: OTP_TENANT, email: 'km@example.com', role: 'knowledge_manager', active: true })

    const res = await request(app)
      .post('/auth/admin/request-otp')
      .send({ tenantSlug: OTP_TENANT, email: 'km@example.com' })

    expect(res.status).toBe(204)
  })

  it('returns 204 even for an unknown email (prevents enumeration)', async () => {
    const res = await request(app)
      .post('/auth/admin/request-otp')
      .send({ tenantSlug: OTP_TENANT, email: 'unknown@example.com' })

    expect(res.status).toBe(204)
  })

  it('returns 400 for an invalid email', async () => {
    const res = await request(app)
      .post('/auth/admin/request-otp')
      .send({ tenantSlug: OTP_TENANT, email: 'not-an-email' })

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })
})

describe('POST /auth/admin/verify-otp', () => {
  const OTP_TENANT = 'auth-otp-route-test'

  beforeEach(async () => {
    await UserModel.deleteMany({ tenantSlug: OTP_TENANT })
  })

  it('issues a JWT pair with the user own role on success', async () => {
    await UserModel.create({ tenantSlug: OTP_TENANT, email: 'admin@example.com', role: 'super_admin', active: true })

    const res = await request(app)
      .post('/auth/admin/verify-otp')
      .send({ tenantSlug: OTP_TENANT, email: 'admin@example.com', code: '123456' })

    expect(res.status).toBe(200)
    expect(typeof res.body.accessToken).toBe('string')
    const payload = verifyAccessToken(res.body.accessToken)
    expect(payload.role).toBe('super_admin')
  })

  it('returns 401 for an unknown email', async () => {
    const res = await request(app)
      .post('/auth/admin/verify-otp')
      .send({ tenantSlug: OTP_TENANT, email: 'nobody@example.com', code: '123456' })

    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('UNAUTHORIZED')
  })

  it('returns 401 for an inactive user', async () => {
    await UserModel.create({ tenantSlug: OTP_TENANT, email: 'inactive@example.com', role: 'knowledge_manager', active: false })

    const res = await request(app)
      .post('/auth/admin/verify-otp')
      .send({ tenantSlug: OTP_TENANT, email: 'inactive@example.com', code: '123456' })

    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('UNAUTHORIZED')
  })

  it('returns 400 when code is missing', async () => {
    const res = await request(app)
      .post('/auth/admin/verify-otp')
      .send({ tenantSlug: OTP_TENANT, email: 'admin@example.com' })

    expect(res.status).toBe(400)
  })
})
