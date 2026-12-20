/**
 * Thin fetch wrapper that injects a stored JWT as Authorization header.
 *
 * Scope 'chat'  → reads jwt_chat_<tenant>  (obtido via demo key)
 * Scope 'admin' → reads jwt_admin_<tenant> (obtido via login de admin)
 *
 * On 401 for chat scope: attempts silent re-login with the stored demo key
 * and retries the request once before giving up.
 * On 401 for admin scope: attempts a silent refresh via the stored admin refresh
 * token (`refreshAdminSession`) and retries the request once with the new access
 * token. Only when that refresh also fails (refresh token expired/revoked) does it
 * emit `ADMIN_SESSION_EXPIRED_EVENT`, so the UI drops back to the login form instead
 * of getting stuck showing a raw "401" error.
 */
import { ensureChatToken, refreshAdminSession } from './auth'

/** CustomEvent name dispatched on `window` when an admin-scope request receives a 401. */
export const ADMIN_SESSION_EXPIRED_EVENT = 'admin-session-expired'

export async function readJsonResponse<T>(response: Response): Promise<T | null> {
  const text = await response.text()
  if (!text.trim()) return null
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

export async function apiFetch(
  tenant: string,
  url: string,
  scope: 'chat' | 'admin',
  options: RequestInit = {},
): Promise<Response> {
  const storageKey = `jwt_${scope}_${tenant}`
  let token = sessionStorage.getItem(storageKey)

  const baseHeaders = (options.headers ?? {}) as Record<string, string>

  // ── PROACTIVE: if no token for chat scope, obtain one before sending ──
  // Avoids sending an unauthorised request (and wasting a rate-limit hit)
  if (!token && scope === 'chat') {
    const freshToken = await ensureChatToken(tenant)
    if (freshToken) token = freshToken
  }

  const headers: Record<string, string> = token
    ? { Authorization: `Bearer ${token}`, ...baseHeaders }
    : { ...baseHeaders }
  const fetchOptions: RequestInit = scope === 'admin' ? { ...options, cache: 'no-store' } : options

  const res = await fetch(url, { ...fetchOptions, headers })

  if (res.status === 401) {
    // Token rejected (expired or invalid) — evict and retry once
    sessionStorage.removeItem(storageKey)

    if (scope === 'chat') {
      const newToken = await ensureChatToken(tenant)
      if (newToken) {
        const retryHeaders: Record<string, string> = {
          Authorization: `Bearer ${newToken}`,
          ...baseHeaders,
        }
        return fetch(url, { ...fetchOptions, headers: retryHeaders })
      }
    } else {
      const refreshedToken = await refreshAdminSession(tenant)
      if (refreshedToken) {
        const retryHeaders: Record<string, string> = {
          Authorization: `Bearer ${refreshedToken}`,
          ...baseHeaders,
        }
        return fetch(url, { ...fetchOptions, headers: retryHeaders })
      }
      window.dispatchEvent(new CustomEvent(ADMIN_SESSION_EXPIRED_EVENT, { detail: { tenant } }))
    }
  }

  return res
}

