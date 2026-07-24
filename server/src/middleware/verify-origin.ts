import type { Request, Response, NextFunction } from 'express'
import { getTenant } from '@services/tenant.service'
import { logger } from '../logger'

/**
 * Extracts the scheme+host origin from a full URL string (Origin or Referer header value).
 * Returns null when the value is not a parseable absolute URL.
 */
function extractOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    return `${url.protocol}//${url.host}`
  } catch {
    return null
  }
}

/**
 * Restricts POST /auth/public-token/:tenant to browsers embedded on an allowlisted origin.
 *
 * Defense-in-depth only — NOT a primary security boundary. Origin/Referer are set by the
 * browser and cannot be spoofed by page JS making a fetch()/XHR request, but a non-browser
 * client (curl, server-to-server) can send any value. It exists to stop a copy-pasted
 * <script> embed from silently working on an unauthorized domain, not to replace auth.
 *
 * When `config.allowedOrigins` is absent or empty, this is a no-op (retrocompatible with
 * existing public-chat tenants that only serve the SPA from the engine's own origin).
 */
export async function verifyOrigin(req: Request, res: Response, next: NextFunction): Promise<void> {
  const tenantSlug = req.params['tenant']
  if (!tenantSlug) {
    next()
    return
  }

  const tenantResult = await getTenant(tenantSlug)
  if (!tenantResult.ok) {
    // Let the route handler report the proper TENANT_NOT_FOUND
    next()
    return
  }

  const allowedOrigins = tenantResult.value.allowedOrigins
  if (!allowedOrigins || allowedOrigins.length === 0) {
    next()
    return
  }

  const rawOrigin = req.get('origin') ?? req.get('referer')
  const origin = rawOrigin ? extractOrigin(rawOrigin) : null

  if (!origin || !allowedOrigins.includes(origin)) {
    // SEC-019: log estruturado para permitir grep/alerta em produção
    // (`pm2 logs demo-engine | grep origin.rejected`) — ver docs/SECURITY.md.
    logger.warn(
      {
        event: 'origin.rejected',
        tenantSlug,
        path: req.path,
        rawOrigin: rawOrigin ?? null,
        resolvedOrigin: origin,
        allowedOrigins,
      },
      'Request blocked — Origin/Referer not in tenant allowedOrigins',
    )
    res
      .status(403)
      .json({ error: { code: 'FORBIDDEN', message: 'Origin not allowed for this tenant' } })
    return
  }

  next()
}

/**
 * Applies `verifyOrigin` only to requests authenticated with a public-chat scoped token
 * (res.locals.authScope === 'public_chat'), i.e. anonymous widget/public-API callers.
 *
 * Must run AFTER `authenticate` so `res.locals.authScope` is already set. Admin-scoped
 * requests (dashboard, knowledge manager, etc.) always skip this check — they are never
 * restricted by `allowedOrigins`, which exists purely to reduce the ability to call the
 * public chat/feedback endpoints directly (e.g. via curl with a stolen/freshly-issued
 * public token) from outside the tenant's own configured domain(s). Still defense-in-depth
 * only, per the caveat documented on `verifyOrigin` above.
 */
export async function verifyOriginForPublicChat(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (res.locals['authScope'] !== 'public_chat') {
    next()
    return
  }
  await verifyOrigin(req, res, next)
}
