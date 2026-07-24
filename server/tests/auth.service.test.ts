import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import bcrypt from 'bcryptjs'
import { RefreshTokenModel } from '../src/models/refresh-token.model'

// ── Mock tenant.service before importing auth.service ────────────────────────

const mockGetTenant = vi.hoisted(() => vi.fn())
vi.mock('../src/services/tenant.service', () => ({ getTenant: mockGetTenant, evictTenantCache: vi.fn() }))

import {
  generateTokens,
  verifyAccessToken,
  login,
  refresh,
  logout,
  publicLogin,
  issueTokenPair,
} from '../src/services/auth.service'
import { ok, err } from '../src/core/result'
import { AppError, ErrorCode } from '../src/core/errors'
import type { TenantConfig } from '../../shared/types'

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TENANT = 'auth-svc-test'
const PASSWORD = 'test-secret-123'
let PASSWORD_HASH: string

function makeTenantConfig(overrides: Partial<TenantConfig> = {}): TenantConfig {
  return {
    slug: TENANT,
    persona: { name: 'Ana', systemPrompt: 'You are Ana.' },
    llm: { model: 'gpt-4o-mini', temperature: 0.3, maxTokens: 1000 },
    rag: { topK: 5, namespace: TENANT },
    ui: { logo: '/logo.svg', primaryColor: '#005b99', placeholder: 'Help?', displayName: 'Ana' },
    ...overrides,
  }
}

beforeAll(async () => {
  // Cost factor 1 — fast enough for tests
  PASSWORD_HASH = await bcrypt.hash(PASSWORD, 1)
})

beforeEach(async () => {
  await RefreshTokenModel.deleteMany({ tenantSlug: TENANT })
  mockGetTenant.mockReset()
})

// ─── generateTokens ───────────────────────────────────────────────────────────

describe('generateTokens', () => {
  it('returns a non-empty accessToken and refreshToken', () => {
    const { accessToken, refreshToken } = generateTokens(TENANT)
    expect(typeof accessToken).toBe('string')
    expect(accessToken.length).toBeGreaterThan(0)
    expect(typeof refreshToken).toBe('string')
    expect(refreshToken.length).toBeGreaterThan(0)
  })

  it('encodes sub and role in the access token', () => {
    const { accessToken } = generateTokens(TENANT, 'knowledge_manager')
    const payload = verifyAccessToken(accessToken)
    expect(payload.sub).toBe(TENANT)
    expect(payload.role).toBe('knowledge_manager')
  })

  it('defaults role to tenant_editor', () => {
    const { accessToken } = generateTokens(TENANT)
    const payload = verifyAccessToken(accessToken)
    expect(payload.role).toBe('tenant_editor')
  })
})

// ─── verifyAccessToken ────────────────────────────────────────────────────────

describe('verifyAccessToken', () => {
  it('returns payload for a valid token', () => {
    const { accessToken } = generateTokens(TENANT, 'super_admin')
    const payload = verifyAccessToken(accessToken)
    expect(payload.sub).toBe(TENANT)
    expect(payload.role).toBe('super_admin')
  })

  it('throws for a tampered token', () => {
    const { accessToken } = generateTokens(TENANT)
    expect(() => verifyAccessToken(accessToken + 'tampered')).toThrow()
  })

  it('throws for a completely invalid string', () => {
    expect(() => verifyAccessToken('not.a.token')).toThrow()
  })
})

// ─── login ────────────────────────────────────────────────────────────────────

describe('login', () => {
  it('returns ok with token pair on valid credentials', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ secretHash: PASSWORD_HASH })))

    const result = await login(TENANT, PASSWORD)

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(typeof result.value.accessToken).toBe('string')
      expect(typeof result.value.refreshToken).toBe('string')
    }
  })

  it('stores a refresh token record in MongoDB', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ secretHash: PASSWORD_HASH })))

    await login(TENANT, PASSWORD)

    const stored = await RefreshTokenModel.findOne({ tenantSlug: TENANT })
    expect(stored).not.toBeNull()
    expect(stored?.revokedAt).toBeUndefined()
  })

  it('returns err UNAUTHORIZED for wrong password', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ secretHash: PASSWORD_HASH })))

    const result = await login(TENANT, 'wrong-password')

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe(ErrorCode.UNAUTHORIZED)
  })

  it('returns err UNAUTHORIZED when tenant has no secretHash', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig()))

    const result = await login(TENANT, PASSWORD)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe(ErrorCode.UNAUTHORIZED)
  })

  // SEC-011: login normalises all failures to UNAUTHORIZED to prevent tenant enumeration
  it('returns UNAUTHORIZED (not TENANT_NOT_FOUND) when tenant does not exist', async () => {
    mockGetTenant.mockResolvedValue(err(new AppError(ErrorCode.TENANT_NOT_FOUND, 'not found', 404)))

    const result = await login('ghost-tenant', PASSWORD)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe(ErrorCode.UNAUTHORIZED)
  })

  // SEC-011: error message must be the same for all login failure scenarios (prevents enumeration)
  it('returns "Invalid credentials" message for wrong password', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ secretHash: PASSWORD_HASH })))

    const result = await login(TENANT, 'wrong-password')

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toBe('Invalid credentials')
  })

  it('returns "Invalid credentials" message for non-existent tenant (same as wrong password)', async () => {
    mockGetTenant.mockResolvedValue(err(new AppError(ErrorCode.TENANT_NOT_FOUND, 'not found', 404)))

    const result = await login('ghost-tenant', PASSWORD)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toBe('Invalid credentials')
  })

  it('returns "Invalid credentials" message when tenant has no secretHash', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig()))  // no secretHash

    const result = await login(TENANT, PASSWORD)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toBe('Invalid credentials')
  })

  // F1a: roleSecretHashes deprecated — login() only ever issues tenant_editor tokens now.
  // Elevated roles (knowledge_manager/super_admin) authenticate via passwordless email+OTP
  // (see user-auth.service.test.ts).
  it('returns err UNAUTHORIZED when role is not tenant_editor (roleSecretHashes deprecated)', async () => {
    const kmHash = await bcrypt.hash('km-secret', 1)
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({
      secretHash: PASSWORD_HASH,
      roleSecretHashes: { knowledge_manager: kmHash },
    })))

    const result = await login(TENANT, 'km-secret', 'knowledge_manager')

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe(ErrorCode.UNAUTHORIZED)
  })
})

// ─── refresh ──────────────────────────────────────────────────────────────────

describe('refresh', () => {
  it('returns a new token pair and rotates the refresh token', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ secretHash: PASSWORD_HASH })))
    const loginResult = await login(TENANT, PASSWORD)
    if (!loginResult.ok) throw new Error('login failed in test setup')
    const oldRefreshToken = loginResult.value.refreshToken

    const result = await refresh(oldRefreshToken)

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.refreshToken).not.toBe(oldRefreshToken)
      expect(typeof result.value.accessToken).toBe('string')
    }
  })

  it('revokes the old refresh token after rotation', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ secretHash: PASSWORD_HASH })))
    const { value: tokens } = (await login(TENANT, PASSWORD)) as { ok: true; value: { refreshToken: string } }

    await refresh(tokens.refreshToken)

    // Second use of the same token should fail
    const second = await refresh(tokens.refreshToken)
    expect(second.ok).toBe(false)
    if (!second.ok) expect(second.error.code).toBe(ErrorCode.UNAUTHORIZED)
  })

  it('returns err UNAUTHORIZED for a completely invalid token string', async () => {
    const result = await refresh('invalid.token.string')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe(ErrorCode.UNAUTHORIZED)
  })

  // SEC-011: role must be preserved across refresh — prevents role downgrade after token rotation
  // F1a note: seeds the refresh token directly (via issueTokenPair) instead of login(), since
  // login() no longer issues elevated-role tokens (roleSecretHashes deprecated) — refresh()
  // itself is agnostic to how the original token pair was issued.
  it('preserves the role in the new access token after rotation (knowledge_manager)', async () => {
    const tokens = await issueTokenPair(TENANT, 'knowledge_manager')

    const refreshResult = await refresh(tokens.refreshToken)

    expect(refreshResult.ok).toBe(true)
    if (refreshResult.ok) {
      const payload = verifyAccessToken(refreshResult.value.accessToken)
      expect(payload.role).toBe('knowledge_manager')
    }
  })

  it('preserves the role across multiple consecutive rotations', async () => {
    const tokens = await issueTokenPair(TENANT, 'knowledge_manager')

    // First rotation
    const r1 = await refresh(tokens.refreshToken)
    if (!r1.ok) throw new Error('first refresh failed')

    // Second rotation
    const r2 = await refresh(r1.value.refreshToken)

    expect(r2.ok).toBe(true)
    if (r2.ok) {
      const payload = verifyAccessToken(r2.value.accessToken)
      expect(payload.role).toBe('knowledge_manager')
    }
  })
})

// ─── logout ───────────────────────────────────────────────────────────────────

describe('logout', () => {
  it('marks the refresh token as revoked', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ secretHash: PASSWORD_HASH })))
    const { value: tokens } = (await login(TENANT, PASSWORD)) as { ok: true; value: { refreshToken: string } }

    await logout(tokens.refreshToken)

    const stored = await RefreshTokenModel.findOne({ tenantSlug: TENANT, revokedAt: { $exists: true } })
    expect(stored).not.toBeNull()
  })

  it('does not throw for an unknown token (graceful no-op)', async () => {
    await expect(logout('totally-unknown-token')).resolves.not.toThrow()
  })
})

// ─── publicLogin ──────────────────────────────────────────────────────────────

describe('publicLogin', () => {
  it('returns accessToken for tenant with publicChat: true', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ publicChat: true })))

    const result = await publicLogin(TENANT)

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(typeof result.value.accessToken).toBe('string')
      expect(result.value.accessToken.length).toBeGreaterThan(0)
    }
  })

  it('returns FORBIDDEN for tenant with publicChat: false', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ publicChat: false })))

    const result = await publicLogin(TENANT)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe(ErrorCode.FORBIDDEN)
  })

  it('returns FORBIDDEN for tenant without publicChat flag (undefined)', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig()))

    const result = await publicLogin(TENANT)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe(ErrorCode.FORBIDDEN)
  })

  it('returns TENANT_NOT_FOUND for non-existent tenant', async () => {
    mockGetTenant.mockResolvedValue(err(new AppError(ErrorCode.TENANT_NOT_FOUND, 'not found', 404)))

    const result = await publicLogin('ghost-tenant')

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe(ErrorCode.TENANT_NOT_FOUND)
      expect(result.error.statusHttp).toBe(404)
    }
  })

  it('issued token does not carry an admin role', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ publicChat: true })))

    const result = await publicLogin(TENANT)

    expect(result.ok).toBe(true)
    if (result.ok) {
      const payload = verifyAccessToken(result.value.accessToken)
      expect(payload.role).toBeUndefined()
    }
  })

  it('issued token sub matches tenantSlug', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ publicChat: true })))

    const result = await publicLogin(TENANT)

    expect(result.ok).toBe(true)
    if (result.ok) {
      const payload = verifyAccessToken(result.value.accessToken)
      expect(payload.sub).toBe(TENANT)
    }
  })

  it('does NOT create a RefreshToken document', async () => {
    mockGetTenant.mockResolvedValue(ok(makeTenantConfig({ publicChat: true })))
    const beforeCount = await RefreshTokenModel.countDocuments({ tenantSlug: TENANT })

    await publicLogin(TENANT)

    const afterCount = await RefreshTokenModel.countDocuments({ tenantSlug: TENANT })
    expect(afterCount).toBe(beforeCount)
  })
})
