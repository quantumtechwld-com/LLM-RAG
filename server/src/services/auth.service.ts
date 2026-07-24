import jwt from 'jsonwebtoken'
import type { StringValue } from 'ms'
import bcrypt from 'bcryptjs'
import { createHash, randomUUID } from 'node:crypto'
import { env } from '../env'
import { AppError, ErrorCode } from '@core/errors'
import { ok, err, type Result } from '@core/result'
import { RefreshTokenModel } from '@models/refresh-token.model'
import { getTenant } from './tenant.service'
import type { TenantRole } from '@shared/types'

export interface TokenPair {
  accessToken: string
  refreshToken: string
}

interface AccessPayload {
  sub: string
  role?: TenantRole
  scope?: 'admin' | 'public_chat'
  email?: string
  name?: string
}

export interface ActorIdentity {
  email?: string
  name?: string
}

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

function parseDurationMs(duration: string): number {
  const match = /^(\d+)([smhd])$/.exec(duration)
  if (!match) return 7 * 24 * 60 * 60 * 1000
  const value = Number.parseInt(match[1] ?? '7', 10)
  const unit = match[2]
  const multipliers: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }
  return value * (multipliers[unit ?? 'd'] ?? 86_400_000)
}

export function generateTokens(
  tenantSlug: string,
  role: TenantRole = 'tenant_editor',
  identity?: ActorIdentity,
): TokenPair {
  // env vars are validated strings in 'Xm'/'Xh'/'Xd' format — safe cast to StringValue
  const accessToken = jwt.sign(
    {
      sub: tenantSlug,
      role,
      ...(identity?.email ? { email: identity.email } : {}),
      ...(identity?.name ? { name: identity.name } : {}),
    } satisfies AccessPayload,
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN as StringValue },
  )

  const refreshToken = jwt.sign({ sub: tenantSlug }, env.JWT_REFRESH_SECRET, {
    expiresIn: env.JWT_REFRESH_EXPIRES_IN as StringValue,
    jwtid: randomUUID(),
  })

  return { accessToken, refreshToken }
}

export function verifyAccessToken(token: string): AccessPayload {
  return jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessPayload
}

export function hashAccessToken(token: string): string {
  return hashToken(token)
}

/**
 * Generates a fresh access+refresh token pair for a tenant/role and persists the refresh
 * token's SHA-256 hash for later rotation/revocation. Shared by `login()` and the F1a
 * passwordless admin login flow (`verifyAdminLoginOtp` in `user-auth.service.ts`).
 */
export async function issueTokenPair(
  tenantSlug: string,
  role: TenantRole,
  identity?: ActorIdentity,
): Promise<TokenPair> {
  const tokens = generateTokens(tenantSlug, role, identity)
  const expiresAt = new Date(Date.now() + parseDurationMs(env.JWT_REFRESH_EXPIRES_IN))
  await RefreshTokenModel.create({
    tokenHash: hashToken(tokens.refreshToken),
    tenantSlug,
    expiresAt,
    role,
    ...(identity?.email ? { email: identity.email } : {}),
    ...(identity?.name ? { name: identity.name } : {}),
  })
  return tokens
}

export async function login(
  tenantSlug: string,
  secret: string,
  role: TenantRole = 'tenant_editor',
): Promise<Result<TokenPair, AppError>> {
  const tenantResult = await getTenant(tenantSlug)
  // SEC-011: normalise all login failures to UNAUTHORIZED — prevents tenant enumeration
  if (!tenantResult.ok) return err(new AppError(ErrorCode.UNAUTHORIZED, 'Invalid credentials', 401))

  const config = tenantResult.value

  // F1a: roleSecretHashes deprecated — elevated roles (knowledge_manager/super_admin) now
  // authenticate exclusively via passwordless email+OTP (see user-auth.service.ts). This
  // endpoint only ever issues tenant_editor tokens (chat-key access via secretHash).
  if (role !== 'tenant_editor') {
    return err(new AppError(ErrorCode.UNAUTHORIZED, 'Invalid credentials', 401))
  }

  const hashToCheck = config.secretHash
  if (!hashToCheck) {
    return err(new AppError(ErrorCode.UNAUTHORIZED, 'Invalid credentials', 401))
  }

  const valid = await bcrypt.compare(secret, hashToCheck)
  if (!valid) {
    return err(new AppError(ErrorCode.UNAUTHORIZED, 'Invalid credentials', 401))
  }

  const tokens = await issueTokenPair(tenantSlug, role)
  return ok(tokens)
}

export async function refresh(rawRefreshToken: string): Promise<Result<TokenPair, AppError>> {
  let payload: { sub: string }
  try {
    payload = jwt.verify(rawRefreshToken, env.JWT_REFRESH_SECRET) as { sub: string }
  } catch {
    return err(new AppError(ErrorCode.UNAUTHORIZED, 'Invalid or expired refresh token', 401))
  }

  const tokenHash = hashToken(rawRefreshToken)
  const stored = await RefreshTokenModel.findOne({ tokenHash })

  if (!stored || stored.revokedAt) {
    return err(new AppError(ErrorCode.UNAUTHORIZED, 'Refresh token not found or revoked', 401))
  }

  // Rotate: revoke old, issue fresh pair
  await RefreshTokenModel.updateOne({ tokenHash }, { revokedAt: new Date() })

  const tenantSlug = payload.sub
  const storedRole = (stored as { role?: TenantRole }).role ?? 'tenant_editor'
  const storedIdentity = stored as { email?: string; name?: string }
  const identity: ActorIdentity | undefined = storedIdentity.email
    ? { email: storedIdentity.email, ...(storedIdentity.name ? { name: storedIdentity.name } : {}) }
    : undefined
  const tokens = generateTokens(tenantSlug, storedRole, identity)
  const expiresAt = new Date(Date.now() + parseDurationMs(env.JWT_REFRESH_EXPIRES_IN))
  await RefreshTokenModel.create({
    tokenHash: hashToken(tokens.refreshToken),
    tenantSlug,
    expiresAt,
    role: storedRole,
    ...(identity?.email ? { email: identity.email } : {}),
    ...(identity?.name ? { name: identity.name } : {}),
  })

  return ok(tokens)
}

export async function logout(rawRefreshToken: string): Promise<void> {
  const tokenHash = hashToken(rawRefreshToken)
  await RefreshTokenModel.updateOne({ tokenHash }, { revokedAt: new Date() })
}

export async function revokeAllForTenant(tenantSlug: string): Promise<void> {
  await RefreshTokenModel.updateMany(
    { tenantSlug, revokedAt: { $exists: false } },
    { revokedAt: new Date() },
  )
}

/**
 * Issues a short-lived chat-scope JWT for public tenants (no secret required).
 * Only works when config.publicChat === true.
 * Rate limiting is enforced at the route layer.
 */
export async function publicLogin(
  tenantSlug: string,
): Promise<Result<{ accessToken: string }, AppError>> {
  const tenantResult = await getTenant(tenantSlug)
  if (!tenantResult.ok) {
    return err(new AppError(ErrorCode.TENANT_NOT_FOUND, 'Tenant not found', 404))
  }

  const config = tenantResult.value

  if (!config.publicChat) {
    return err(new AppError(ErrorCode.FORBIDDEN, 'Public chat not enabled for this tenant', 403))
  }

  // Issue access token only (no refresh token — public sessions re-issue on expiry)
  const accessToken = jwt.sign(
    { sub: tenantSlug, scope: 'public_chat' } satisfies AccessPayload,
    env.JWT_ACCESS_SECRET,
    { expiresIn: '1h' }, // 1h for public chat (longer than admin 15m for better UX)
  )

  return ok({ accessToken })
}
