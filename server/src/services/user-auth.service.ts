import { AppError, ErrorCode } from '@core/errors'
import { ok, err, type Result } from '@core/result'
import { findActiveUserByEmail, markUserLoggedIn } from '@repositories/user.repository'
import { sendEmailOtp, verifyEmailOtp } from './otp.service'
import { issueTokenPair, type TokenPair } from './auth.service'
import { logger } from '../logger'

/**
 * F1a — Passwordless admin login (email + OTP sent via Resend — see services/otp.service.ts).
 *
 * Replaces the old shared-secret `roleSecretHashes` admin login. Each tenant has its own set of
 * named `User` documents (see `models/user.model.ts`); logging in never requires a password —
 * only proof of access to the registered email inbox.
 */

/**
 * Requests a login code for the given tenant+email. Always resolves without throwing and
 * without revealing whether the email is registered — prevents user enumeration (OWASP A07).
 * The OTP is only actually sent when an active user exists for that tenant+email.
 */
export async function requestAdminLoginOtp(tenantSlug: string, email: string): Promise<void> {
  const user = await findActiveUserByEmail(tenantSlug, email)
  if (!user) {
    logger.debug(
      { event: 'admin_login_otp.unknown_email', tenantSlug },
      'OTP requested for unknown/inactive email — no-op',
    )
    return
  }
  await sendEmailOtp(tenantSlug, email)
}

/**
 * Verifies a login code and, if valid, issues a JWT pair carrying the user's own role.
 * Returns UNAUTHORIZED for any failure (unknown email, inactive user, or wrong/expired code) —
 * the error message is intentionally identical in all cases (SEC-011 style, prevents enumeration).
 */
export async function verifyAdminLoginOtp(
  tenantSlug: string,
  email: string,
  code: string,
): Promise<Result<TokenPair, AppError>> {
  const user = await findActiveUserByEmail(tenantSlug, email)
  if (!user) {
    return err(new AppError(ErrorCode.UNAUTHORIZED, 'Invalid credentials', 401))
  }

  const valid = await verifyEmailOtp(tenantSlug, email, code)
  if (!valid) {
    return err(new AppError(ErrorCode.UNAUTHORIZED, 'Invalid credentials', 401))
  }

  const tokens = await issueTokenPair(tenantSlug, user.role, {
    email: user.email,
    ...(user.name ? { name: user.name } : {}),
  })
  await markUserLoggedIn(tenantSlug, email)
  return ok(tokens)
}
