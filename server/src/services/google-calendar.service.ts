import { z } from 'zod'
import { env } from '../env'
import { logger } from '../logger'
import {
  getOperationalCatalog,
  InvalidOperationalCatalogTimezoneError,
} from '@repositories/operational-catalog.repository'
import { findActiveUserByEmail } from '@repositories/user.repository'
import {
  beginProfessionalCalendarRevocation,
  completeRequestedProfessionalCalendarRevocation,
  consumeCalendarOAuthState,
  disconnectProfessionalAppointments,
  findProfessionalCalendarConnection,
  findProfessionalCalendarConnectionSummary,
  invalidateProfessionalCalendarRevocation,
  listProfessionalCalendarConnectionSummaries,
  setProfessionalCalendarAvailability,
  upsertProfessionalCalendarConnection,
  saveCalendarOAuthState,
} from '@repositories/professional-calendar.repository'
import { ProfessionalCalendarConnectionModel } from '@models/professional-calendar.model'
import { getTenant } from './tenant.service'
import { isValidIanaTimezone } from '@utils/iana-timezone'
import {
  createOAuthState,
  createPkceChallenge,
  createPkceVerifier,
  decryptCalendarSecret,
  encryptCalendarSecret,
  validateCalendarEncryptionKeyring,
} from './google-calendar-crypto.service'

const GOOGLE_AUTHORIZATION_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
const GOOGLE_USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo'
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke'
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000
export const GOOGLE_EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events'
export const GOOGLE_FREEBUSY_SCOPE = 'https://www.googleapis.com/auth/calendar.events.freebusy'
const TenantSlugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const GOOGLE_IDENTITY_SCOPES = ['openid', 'email'] as const

export interface ValidatedCalendarOAuthState {
  tenantSlug: string
  professionalId: string
  actorId: string
  encryptedCodeVerifier: import('@models/professional-calendar.model').IEncryptedCalendarSecret
}

export class CalendarIntegrationError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string,
  ) {
    super(message)
    this.name = 'CalendarIntegrationError'
  }
}

const GoogleAuthorizationTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive(),
  scope: z.string().min(1),
})

const GoogleRefreshTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive(),
  scope: z.string().optional(),
})

const GoogleUserInfoSchema = z.object({
  sub: z.string().min(1).max(255),
  email: z.string().email(),
  email_verified: z.literal(true),
})

function validateGoogleGrantedScopes(scope: string): string[] {
  const granted = [...new Set(scope.split(/\s+/).filter(Boolean))]
  const hasEmail =
    granted.includes('email') || granted.includes('https://www.googleapis.com/auth/userinfo.email')
  const allowedScopes = new Set([
    ...GOOGLE_IDENTITY_SCOPES,
    'https://www.googleapis.com/auth/userinfo.email',
    GOOGLE_EVENTS_SCOPE,
    GOOGLE_FREEBUSY_SCOPE,
  ])
  if (
    !granted.includes('openid') ||
    !hasEmail ||
    !granted.includes(GOOGLE_EVENTS_SCOPE) ||
    !granted.includes(GOOGLE_FREEBUSY_SCOPE) ||
    granted.some((item) => !allowedScopes.has(item))
  ) {
    throw new CalendarIntegrationError(
      'A Google não concedeu apenas os acessos mínimos necessários ao Calendar.',
      400,
      'GOOGLE_SCOPE_INVALID',
    )
  }
  return granted
}

function assertCalendarOAuthConfiguration(): void {
  if (
    !env.GOOGLE_CALENDAR_CLIENT_ID ||
    !env.GOOGLE_CALENDAR_CLIENT_SECRET ||
    !env.GOOGLE_CALENDAR_REDIRECT_URI
  ) {
    throw new CalendarIntegrationError(
      'A ligação ao Google Calendar não está configurada.',
      503,
      'CALENDAR_NOT_CONFIGURED',
    )
  }
  try {
    validateCalendarEncryptionKeyring()
  } catch {
    throw new CalendarIntegrationError(
      'A ligação ao Google Calendar não está configurada.',
      503,
      'CALENDAR_NOT_CONFIGURED',
    )
  }
  try {
    const redirect = new URL(env.GOOGLE_CALENDAR_REDIRECT_URI)
    if (
      (redirect.protocol !== 'https:' && redirect.hostname !== 'localhost') ||
      redirect.pathname !== '/integrations/google-calendar/callback' ||
      redirect.search ||
      redirect.hash ||
      redirect.username ||
      redirect.password
    ) {
      throw new Error('Invalid callback URI')
    }
  } catch {
    throw new CalendarIntegrationError(
      'A ligação ao Google Calendar não está configurada.',
      503,
      'CALENDAR_NOT_CONFIGURED',
    )
  }
}

export function isGoogleCalendarServiceConfigured(): boolean {
  try {
    assertCalendarOAuthConfiguration()
    return true
  } catch {
    return false
  }
}

export async function assertCalendarTenantAndProfessional(
  tenantSlug: string,
  professionalId: string,
): Promise<{ timezone: string }> {
  const tenantResult = await getTenant(tenantSlug)
  if (!tenantResult.ok) {
    throw new CalendarIntegrationError('Tenant não encontrado.', 404, 'TENANT_NOT_FOUND')
  }
  const timezone = tenantResult.value.timezone
  if (!timezone || !isValidIanaTimezone(timezone)) {
    throw new CalendarIntegrationError(
      'Configure um timezone IANA válido no tenant antes de ligar o Calendar.',
      422,
      'INVALID_TENANT_TIMEZONE',
    )
  }
  let catalog: Awaited<ReturnType<typeof getOperationalCatalog>>
  try {
    catalog = await getOperationalCatalog(tenantSlug)
  } catch (error) {
    if (error instanceof InvalidOperationalCatalogTimezoneError) {
      throw new CalendarIntegrationError(
        'Configure timezones IANA válidos em todas as unidades antes de ligar o Calendar.',
        422,
        'INVALID_UNIT_TIMEZONE',
      )
    }
    throw error
  }
  const professional = catalog?.professionals.find(
    (item) => item.id === professionalId && item.active,
  )
  if (!professional) {
    throw new CalendarIntegrationError(
      'Profissional não encontrado.',
      404,
      'PROFESSIONAL_NOT_FOUND',
    )
  }
  return { timezone }
}

export async function createProfessionalCalendarAuthorization(
  tenantSlug: string,
  professionalId: string,
  actorId: string,
): Promise<{ authorizationUrl: string; expiresAt: string }> {
  assertCalendarOAuthConfiguration()
  await assertCalendarTenantAndProfessional(tenantSlug, professionalId)
  let existingConnection = await findProfessionalCalendarConnection(tenantSlug, professionalId)
  if (existingConnection?.status && existingConnection.status !== 'connected') {
    await invalidateProfessionalCalendarRevocation(tenantSlug, professionalId)
    existingConnection = await findProfessionalCalendarConnection(tenantSlug, professionalId)
  }
  if (!actorId || actorId.length > 320) {
    throw new CalendarIntegrationError(
      'A identidade do administrador não está disponível.',
      403,
      'ACTOR_ID_REQUIRED',
    )
  }
  const actor = await findActiveUserByEmail(tenantSlug, actorId)
  if (!actor || !['knowledge_manager', 'super_admin'].includes(actor.role)) {
    throw new CalendarIntegrationError(
      'O administrador já não está autorizado neste tenant.',
      403,
      'ACTOR_NOT_AUTHORIZED',
    )
  }

  const state = createOAuthState()
  const verifier = createPkceVerifier()
  const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS)
  await saveCalendarOAuthState({
    state,
    tenantSlug,
    professionalId,
    actorId,
    encryptedCodeVerifier: encryptCalendarSecret(verifier, {
      tenantSlug,
      professionalId,
      provider: 'google-calendar',
    }),
    expiresAt,
  })

  const authorization = new URL(GOOGLE_AUTHORIZATION_ENDPOINT)
  authorization.search = new URLSearchParams({
    client_id: env.GOOGLE_CALENDAR_CLIENT_ID,
    redirect_uri: env.GOOGLE_CALENDAR_REDIRECT_URI,
    response_type: 'code',
    scope: `openid email ${GOOGLE_EVENTS_SCOPE} ${GOOGLE_FREEBUSY_SCOPE}`,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
    code_challenge: createPkceChallenge(verifier),
    code_challenge_method: 'S256',
  }).toString()
  return { authorizationUrl: authorization.toString(), expiresAt: expiresAt.toISOString() }
}

async function postForm(url: string, values: URLSearchParams): Promise<globalThis.Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: values,
    signal: AbortSignal.timeout(10_000),
  })
}

function classifyCalendarTransportError(error: unknown): string {
  const candidate = error as { name?: unknown; code?: unknown; message?: unknown }
  const text = `${String(candidate?.name ?? '')} ${String(candidate?.code ?? '')} ${String(candidate?.message ?? '')}`
  if (/invalid_grant/i.test(text)) return 'invalid_grant'
  if (/timeout|abort|timedout|etimedout/i.test(text)) return 'timeout'
  if (/econnreset|socket|network|fetch failed/i.test(text)) return 'token_refresh_network'
  return 'token_refresh_failed'
}

export async function consumeProfessionalCalendarOAuthState(
  state: string,
): Promise<ValidatedCalendarOAuthState> {
  const consumed = await consumeCalendarOAuthState(state, new Date())
  if (!consumed || !TenantSlugSchema.safeParse(consumed.tenantSlug).success) {
    throw new CalendarIntegrationError(
      'A autorização expirou ou já foi utilizada.',
      400,
      'INVALID_OAUTH_STATE',
    )
  }
  const actor = await findActiveUserByEmail(consumed.tenantSlug, consumed.actorId)
  if (!actor || !['knowledge_manager', 'super_admin'].includes(actor.role)) {
    throw new CalendarIntegrationError(
      'O administrador já não está autorizado neste tenant.',
      403,
      'ACTOR_NOT_AUTHORIZED',
    )
  }
  await assertCalendarTenantAndProfessional(consumed.tenantSlug, consumed.professionalId)
  return consumed
}

export async function completeProfessionalCalendarAuthorization(
  authorizationCode: string,
  consumed: ValidatedCalendarOAuthState,
): Promise<{
  tenantSlug: string
  professionalId: string
  email: string
  emailVerified: true
  connected: true
}> {
  assertCalendarOAuthConfiguration()

  const encryptionContext = {
    tenantSlug: consumed.tenantSlug,
    professionalId: consumed.professionalId,
    provider: 'google-calendar' as const,
  }
  const verifier = decryptCalendarSecret(consumed.encryptedCodeVerifier, encryptionContext)
  const tokenResponse = await postForm(
    GOOGLE_TOKEN_ENDPOINT,
    new URLSearchParams({
      code: authorizationCode,
      client_id: env.GOOGLE_CALENDAR_CLIENT_ID,
      client_secret: env.GOOGLE_CALENDAR_CLIENT_SECRET,
      redirect_uri: env.GOOGLE_CALENDAR_REDIRECT_URI,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }),
  )
  if (!tokenResponse.ok) {
    throw new CalendarIntegrationError(
      'Não foi possível concluir a autorização Google.',
      400,
      'OAUTH_EXCHANGE_FAILED',
    )
  }
  const tokenBody: unknown = await tokenResponse.json()
  const tokenParsed = GoogleAuthorizationTokenResponseSchema.safeParse(tokenBody)
  if (!tokenParsed.success) {
    throw new CalendarIntegrationError('Resposta Google inválida.', 400, 'OAUTH_EXCHANGE_FAILED')
  }
  const grantedScopes = validateGoogleGrantedScopes(tokenParsed.data.scope)

  const userInfoResponse = await fetch(GOOGLE_USERINFO_ENDPOINT, {
    headers: { authorization: `Bearer ${tokenParsed.data.access_token}` },
    signal: AbortSignal.timeout(10_000),
  })
  if (!userInfoResponse.ok) {
    throw new CalendarIntegrationError(
      'Não foi possível verificar a conta Google.',
      400,
      'GOOGLE_IDENTITY_FAILED',
    )
  }
  const userParsed = GoogleUserInfoSchema.safeParse(await userInfoResponse.json())
  if (!userParsed.success) {
    throw new CalendarIntegrationError(
      'A conta Google não forneceu um endereço de email verificado.',
      400,
      'GOOGLE_EMAIL_UNVERIFIED',
    )
  }

  let oldConnection = await findProfessionalCalendarConnection(
    consumed.tenantSlug,
    consumed.professionalId,
  )
  if (oldConnection?.googleSub && oldConnection.googleSub !== userParsed.data.sub) {
    throw new CalendarIntegrationError(
      'A autorização corresponde a outra conta Google. Desligue a ligação actual antes de trocar de conta.',
      409,
      'GOOGLE_ACCOUNT_MISMATCH',
    )
  }
  if (oldConnection?.status && oldConnection.status !== 'connected') {
    await invalidateProfessionalCalendarRevocation(consumed.tenantSlug, consumed.professionalId)
    oldConnection = await findProfessionalCalendarConnection(
      consumed.tenantSlug,
      consumed.professionalId,
    )
  }
  const encryptedRefreshToken = tokenParsed.data.refresh_token
    ? encryptCalendarSecret(tokenParsed.data.refresh_token, encryptionContext)
    : oldConnection?.googleSub === userParsed.data.sub &&
        oldConnection.scopes?.includes(GOOGLE_EVENTS_SCOPE) &&
        oldConnection.email === userParsed.data.email
      ? oldConnection.encryptedRefreshToken
      : undefined
  if (!encryptedRefreshToken) {
    throw new CalendarIntegrationError(
      'O Google não forneceu autorização persistente. Desligue a ligação anterior e tente novamente.',
      400,
      'GOOGLE_REFRESH_TOKEN_MISSING',
    )
  }

  const saved = await upsertProfessionalCalendarConnection({
    tenantSlug: consumed.tenantSlug,
    professionalId: consumed.professionalId,
    googleSub: userParsed.data.sub,
    email: userParsed.data.email,
    scopes: grantedScopes,
    encryptedRefreshToken,
  })
  if (!saved) {
    throw new CalendarIntegrationError(
      'A ligação não foi alterada porque existe uma revogação remota pendente.',
      409,
      'CALENDAR_REVOCATION_PENDING',
    )
  }
  logger.info(
    {
      event: 'calendar.professional.connected',
      tenantSlug: consumed.tenantSlug,
      professionalId: consumed.professionalId,
    },
    'Google Calendar connected for professional',
  )
  return {
    tenantSlug: consumed.tenantSlug,
    professionalId: consumed.professionalId,
    email: userParsed.data.email,
    emailVerified: true,
    connected: true,
  }
}

export async function getProfessionalCalendarConnectionStatus(
  tenantSlug: string,
  professionalId: string,
): Promise<
  | { connected: false }
  | { connected: false; status: string; availabilityEnabled: false }
  | {
      connected: true
      email: string
      emailVerified: true
      connectedAt: string
      availabilityEnabled: boolean
      availabilityStatus: 'connected' | 'missing_freebusy_scope'
    }
> {
  const connection = await findProfessionalCalendarConnectionSummary(tenantSlug, professionalId)
  if (!connection) return { connected: false }
  if (connection.status && connection.status !== 'connected') {
    return { connected: false, status: 'reconnection_required', availabilityEnabled: false }
  }
  return {
    connected: true,
    email: connection.email,
    emailVerified: true,
    connectedAt: connection.connectedAt.toISOString(),
    availabilityEnabled: connection.availabilityEnabled,
    availabilityStatus: hasGoogleCalendarFreeBusyScope(connection.scopes)
      ? 'connected'
      : 'missing_freebusy_scope',
  }
}

export async function listProfessionalCalendarConnectionStatuses(tenantSlug: string): Promise<
  Array<
    | { professionalId: string; connected: false }
    | { professionalId: string; connected: false; status: string; availabilityEnabled: false }
    | {
        professionalId: string
        connected: true
        email: string
        emailVerified: true
        connectedAt: string
        availabilityEnabled: boolean
        availabilityStatus: 'connected' | 'missing_freebusy_scope'
      }
  >
> {
  const connections = await listProfessionalCalendarConnectionSummaries(tenantSlug)
  return connections.map((connection) => {
    if (connection.status && connection.status !== 'connected') {
      return {
        professionalId: connection.professionalId,
        connected: false as const,
        status: 'reconnection_required',
        availabilityEnabled: false,
      }
    }
    return {
      professionalId: connection.professionalId,
      connected: true as const,
      email: connection.email,
      emailVerified: true as const,
      connectedAt: connection.connectedAt.toISOString(),
      availabilityEnabled: connection.availabilityEnabled,
      availabilityStatus: hasGoogleCalendarFreeBusyScope(connection.scopes)
        ? 'connected'
        : 'missing_freebusy_scope',
    }
  })
}

export async function setProfessionalCalendarAvailabilityEnabled(
  tenantSlug: string,
  professionalId: string,
  enabled: boolean,
): Promise<{ enabled: boolean }> {
  if (enabled) {
    const connection = await findProfessionalCalendarConnection(tenantSlug, professionalId)
    if (!connection || (connection.status && connection.status !== 'connected')) {
      throw new CalendarIntegrationError(
        'Ligue o Google Calendar antes de ativar a disponibilidade.',
        409,
        'CALENDAR_NOT_CONNECTED',
      )
    }
    if (!hasGoogleCalendarFreeBusyScope(connection.scopes)) {
      throw new CalendarIntegrationError(
        'Reconecte o Google Calendar para conceder o acesso de disponibilidade.',
        409,
        'MISSING_FREEBUSY_SCOPE',
      )
    }
  }
  const updated = await setProfessionalCalendarAvailability(tenantSlug, professionalId, enabled)
  if (!updated)
    throw new CalendarIntegrationError('Calendar não ligado.', 404, 'CALENDAR_NOT_CONNECTED')
  return { enabled }
}

export async function revokeProfessionalCalendarConnection(
  tenantSlug: string,
  professionalId: string,
): Promise<{ revoked: boolean; revocationStatus?: 'pending' }> {
  const connection = await beginProfessionalCalendarRevocation(
    tenantSlug,
    professionalId,
    new Date(),
  )
  if (!connection) return { revoked: false }
  while (connection.status === 'connected') {
    const current = await findProfessionalCalendarConnection(tenantSlug, professionalId)
    if (!current || current.status !== 'connected') break
    const now = new Date()
    const leaseActive = Boolean(
      current.syncLeaseId && current.syncLeaseUntil && current.syncLeaseUntil > now,
    )
    if (!current.revocationRequestedAt) {
      await beginProfessionalCalendarRevocation(tenantSlug, professionalId, now)
      continue
    }
    if (current.revocationRequestedAt && !leaseActive) {
      await completeRequestedProfessionalCalendarRevocation(tenantSlug, professionalId, now)
      continue
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  await disconnectProfessionalAppointments(tenantSlug, professionalId)
  return { revoked: true, revocationStatus: 'pending' }
}

export async function refreshProfessionalCalendarAccessToken(connection: {
  tenantSlug: string
  professionalId: string
  scopes?: string[]
  encryptedRefreshToken: import('@models/professional-calendar.model').IEncryptedCalendarSecret
}): Promise<string> {
  if (!connection.scopes?.includes(GOOGLE_EVENTS_SCOPE)) {
    throw new Error('Google Calendar event scope is not validated')
  }
  const encryptionContext = {
    tenantSlug: connection.tenantSlug,
    professionalId: connection.professionalId,
    provider: 'google-calendar' as const,
  }
  const refreshToken = decryptCalendarSecret(connection.encryptedRefreshToken, encryptionContext)
  let response: Response
  try {
    response = await postForm(
      GOOGLE_TOKEN_ENDPOINT,
      new URLSearchParams({
        client_id: env.GOOGLE_CALENDAR_CLIENT_ID,
        client_secret: env.GOOGLE_CALENDAR_CLIENT_SECRET,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    )
  } catch (error) {
    const reasonCode = classifyCalendarTransportError(error)
    logger.warn(
      {
        event: 'calendar.token_refresh_failed',
        tenantSlug: connection.tenantSlug,
        professionalId: connection.professionalId,
        reasonCode,
      },
      'Google Calendar token refresh failed',
    )
    throw error
  }
  if (!response.ok) {
    let providerCode: string | undefined
    try {
      const payload = (await response.clone().json()) as { error?: unknown }
      providerCode = typeof payload.error === 'string' ? payload.error : undefined
    } catch {
      // Keep the diagnostic restricted to the HTTP class when Google returns non-JSON.
    }
    const reasonCode =
      providerCode === 'invalid_grant'
        ? 'invalid_grant'
        : response.status === 401 || response.status === 403
          ? `http_${response.status}`
          : response.status === 429
            ? 'http_429'
            : response.status >= 500
              ? 'http_5xx'
              : 'token_refresh_failed'
    logger.warn(
      {
        event: 'calendar.token_refresh_failed',
        tenantSlug: connection.tenantSlug,
        professionalId: connection.professionalId,
        reasonCode,
      },
      'Google Calendar token refresh rejected',
    )
    throw new Error(`Google Calendar access token refresh failed: ${reasonCode}`)
  }
  const parsed = GoogleRefreshTokenResponseSchema.safeParse(await response.json())
  if (!parsed.success) throw new Error('Google Calendar token response was invalid')
  if (parsed.data.scope) validateGoogleGrantedScopes(parsed.data.scope)
  if (parsed.data.refresh_token) {
    await ProfessionalCalendarConnectionModel.updateOne(
      {
        tenantSlug: connection.tenantSlug,
        professionalId: connection.professionalId,
        $or: [{ status: 'connected' }, { status: { $exists: false } }],
      },
      {
        $set: {
          encryptedRefreshToken: encryptCalendarSecret(
            parsed.data.refresh_token,
            encryptionContext,
          ),
        },
      },
    ).exec()
  }
  return parsed.data.access_token
}

export function hasGoogleCalendarFreeBusyScope(scopes: string[] | undefined): boolean {
  return scopes?.includes(GOOGLE_FREEBUSY_SCOPE) === true
}

export async function revokeProfessionalCalendarTokenAtGoogle(connection: {
  tenantSlug: string
  professionalId: string
  encryptedRefreshToken: import('@models/professional-calendar.model').IEncryptedCalendarSecret
}): Promise<void> {
  const token = decryptCalendarSecret(connection.encryptedRefreshToken, {
    tenantSlug: connection.tenantSlug,
    professionalId: connection.professionalId,
    provider: 'google-calendar',
  })
  const response = await postForm(GOOGLE_REVOKE_ENDPOINT, new URLSearchParams({ token }))
  if (response.ok) return
  if (response.status === 400) {
    try {
      const body = (await response.json()) as { error?: unknown }
      if (body.error === 'invalid_token') return
    } catch {
      // Keep non-JSON 400 responses as failures.
    }
  }
  throw new Error(`Google Calendar token revocation was not confirmed (${response.status})`)
}
