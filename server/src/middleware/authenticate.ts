import type { Request, Response, NextFunction } from 'express'
import { hashAccessToken, verifyAccessToken } from '@services/auth.service'
import { getTenant } from '@services/tenant.service'
import { env } from '../env'
import type { TenantRole } from '@shared/types'

export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const tenantSlug = req.params['tenant']

  // Load tenant config to check whether auth is required for this tenant
  const tenantResult = await getTenant(tenantSlug ?? '')
  if (!tenantResult.ok) {
    // Let the route handler return the proper 404
    next()
    return
  }

  // Tenant has no secretHash → public access in dev; block in production
  if (!tenantResult.value.secretHash) {
    if (env.NODE_ENV === 'production') {
      res
        .status(503)
        .json({
          error: { code: 'NOT_CONFIGURED', message: 'Tenant not configured for production access' },
        })
      return
    }
    res.locals['tenantRole'] = 'super_admin' satisfies TenantRole
    next()
    return
  }

  const authHeader = req.headers['authorization']
  if (!authHeader?.startsWith('Bearer ')) {
    res
      .status(401)
      .json({ error: { code: 'UNAUTHORIZED', message: 'Missing Authorization header' } })
    return
  }

  const token = authHeader.slice(7)
  try {
    const payload = verifyAccessToken(token)

    if (payload.sub !== tenantSlug) {
      res
        .status(403)
        .json({ error: { code: 'FORBIDDEN', message: 'Token is not valid for this tenant' } })
      return
    }

    const isPublicChatToken = payload.scope === 'public_chat'
    if (isPublicChatToken) {
      res.locals['tenantRole'] = undefined
      res.locals['authScope'] = 'public_chat'
      res.locals['actorType'] = 'public'
      res.locals['actorKey'] = `public:${tenantSlug}:${hashAccessToken(token)}`
      next()
      return
    }

    // Backward compat: old tokens had role: 'tenant' → treat as tenant_editor
    const role: TenantRole =
      payload.role === 'tenant_editor' ||
      payload.role === 'knowledge_manager' ||
      payload.role === 'super_admin'
        ? payload.role
        : 'tenant_editor'

    res.locals['tenantRole'] = role
    res.locals['authScope'] = 'admin'
    res.locals['actorType'] = 'admin'
    res.locals['actorKey'] = `admin:${tenantSlug}:${role}`
    if (payload.email) res.locals['actorEmail'] = payload.email
    if (payload.name) res.locals['actorName'] = payload.name
    next()
  } catch {
    res
      .status(401)
      .json({ error: { code: 'UNAUTHORIZED', message: 'Invalid or expired access token' } })
  }
}
