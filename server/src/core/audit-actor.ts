import type { Response } from 'express'

/**
 * Resolves a human-readable identifier for the authenticated actor performing an admin action,
 * for use in `AuditLogModel.actor`.
 *
 * Prefers the individual user's name/email — set by `authenticate.ts` from the JWT issued at
 * passwordless login (see `user-auth.service.ts`) — so audit entries show *who* actually
 * performed the action instead of just their role. Falls back to the legacy
 * `admin:<tenant>:<role>` key or the bare tenant role for tokens issued before per-user identity
 * was embedded (e.g. still-valid sessions from before this change), or when no user identity is
 * available at all (dev bypass for tenants without `secretHash`).
 */
export function resolveActor(res: Response): string {
  return (
    (res.locals['actorName'] as string | undefined) ??
    (res.locals['actorEmail'] as string | undefined) ??
    (res.locals['actorKey'] as string | undefined) ??
    (res.locals['tenantRole'] as string | undefined) ??
    'desconhecido'
  )
}
