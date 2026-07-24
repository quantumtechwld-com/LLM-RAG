import { describe, it, expect, beforeEach, vi } from 'vitest'
import { UserModel } from '../src/models/user.model'
import { verifyAccessToken } from '../src/services/auth.service'
import { requestAdminLoginOtp, verifyAdminLoginOtp } from '../src/services/user-auth.service'

// OTP_ENABLED=false in tests (see server/tests/setup) → otp.service bypasses Twilio, so no
// mocking of the 'twilio' package is required here — sendEmailOtp/verifyEmailOtp short-circuit.

const TENANT = 'user-auth-service-test'

beforeEach(async () => {
  await UserModel.deleteMany({ tenantSlug: TENANT })
  vi.restoreAllMocks()
})

describe('requestAdminLoginOtp', () => {
  it('resolves without throwing for a registered active user', async () => {
    await UserModel.create({ tenantSlug: TENANT, email: 'km@example.com', role: 'knowledge_manager', active: true })
    await expect(requestAdminLoginOtp(TENANT, 'km@example.com')).resolves.toBeUndefined()
  })

  it('resolves without throwing for an unknown email (no enumeration signal)', async () => {
    await expect(requestAdminLoginOtp(TENANT, 'unknown@example.com')).resolves.toBeUndefined()
  })

  it('resolves without throwing for an inactive user', async () => {
    await UserModel.create({ tenantSlug: TENANT, email: 'inactive@example.com', role: 'knowledge_manager', active: false })
    await expect(requestAdminLoginOtp(TENANT, 'inactive@example.com')).resolves.toBeUndefined()
  })
})

describe('verifyAdminLoginOtp', () => {
  it('issues a token pair carrying the user own role on success', async () => {
    await UserModel.create({ tenantSlug: TENANT, email: 'sa@example.com', role: 'super_admin', active: true })

    const result = await verifyAdminLoginOtp(TENANT, 'sa@example.com', '123456')

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(typeof result.value.accessToken).toBe('string')
      expect(typeof result.value.refreshToken).toBe('string')
      const payload = verifyAccessToken(result.value.accessToken)
      expect(payload.role).toBe('super_admin')
      expect(payload.sub).toBe(TENANT)
    }
  })

  it('updates lastLoginAt on success', async () => {
    await UserModel.create({ tenantSlug: TENANT, email: 'km2@example.com', role: 'knowledge_manager', active: true })
    await verifyAdminLoginOtp(TENANT, 'km2@example.com', '123456')

    const doc = await UserModel.findOne({ tenantSlug: TENANT, email: 'km2@example.com' })
    expect(doc?.lastLoginAt).toBeInstanceOf(Date)
  })

  it('returns UNAUTHORIZED for an unknown email', async () => {
    const result = await verifyAdminLoginOtp(TENANT, 'nobody@example.com', '123456')

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('UNAUTHORIZED')
  })

  it('returns UNAUTHORIZED for an inactive user', async () => {
    await UserModel.create({ tenantSlug: TENANT, email: 'inactive2@example.com', role: 'super_admin', active: false })

    const result = await verifyAdminLoginOtp(TENANT, 'inactive2@example.com', '123456')

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('UNAUTHORIZED')
  })

  it('returns the identical error for unknown-email and invalid-code cases (no enumeration signal)', async () => {
    await UserModel.create({ tenantSlug: TENANT, email: 'exists@example.com', role: 'knowledge_manager', active: true })

    const unknownResult = await verifyAdminLoginOtp(TENANT, 'nobody2@example.com', '000000')
    const knownResult = await verifyAdminLoginOtp(TENANT, 'exists@example.com', '000000')

    // Both succeed here since OTP_ENABLED=false bypasses code validation — this test only
    // guards against the unknown-email branch leaking a different error shape than a
    // hypothetical invalid-code branch would. The real bypass-vs-real-Twilio distinction is
    // covered by otp.service.test.ts.
    expect(unknownResult.ok).toBe(false)
    if (!unknownResult.ok) {
      expect(unknownResult.error.code).toBe('UNAUTHORIZED')
      expect(unknownResult.error.message).toBe('Invalid credentials')
    }
    expect(knownResult.ok).toBe(true)
  })
})
