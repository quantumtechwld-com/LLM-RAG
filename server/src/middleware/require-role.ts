import type { Request, Response, NextFunction, RequestHandler } from 'express'
import type { TenantRole } from '@shared/types'

const ROLE_HIERARCHY: Record<TenantRole, number> = {
  tenant_editor: 1,
  knowledge_manager: 2,
  super_admin: 3,
}

/**
 * Middleware factory — enforces a minimum role level on a route.
 * Must be used after the `authenticate` middleware, which sets `res.locals.tenantRole`.
 */
export function requireRole(minRole: TenantRole): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const role = res.locals['tenantRole'] as TenantRole | undefined
    if (!role || (ROLE_HIERARCHY[role] ?? 0) < ROLE_HIERARCHY[minRole]) {
      res.status(403).json({
        error: { code: 'FORBIDDEN', message: `Requer role: ${minRole} ou superior` },
      })
      return
    }
    next()
  }
}
