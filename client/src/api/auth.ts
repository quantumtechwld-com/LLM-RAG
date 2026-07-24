export interface TokenPair {
  accessToken: string
  refreshToken: string
}

const chatTokenInflight = new Map<string, Promise<string | null>>()

/** Exchanges a plain-text secret for a JWT pair via the server auth endpoint. */
export async function loginTenant(
  tenantSlug: string,
  secret: string,
  role?: string,
): Promise<TokenPair> {
  const body: Record<string, string> = { tenantSlug, secret }
  if (role) body['role'] = role

  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  if (!res.ok) {
    const data = (await res.json()) as { error?: { message?: string } }
    throw new Error(data.error?.message ?? 'Credenciais inválidas')
  }

  return res.json() as Promise<TokenPair>
}

/**
 * Requests a one-time login code sent to the given email (F1a — passwordless admin login).
 * Always resolves without revealing whether the email is registered for the tenant.
 */
export async function requestAdminOtp(tenantSlug: string, email: string): Promise<void> {
  const res = await fetch('/api/auth/admin/request-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tenantSlug, email }),
  })

  if (!res.ok) {
    const data = (await res.json()) as { error?: { message?: string } }
    throw new Error(data.error?.message ?? 'Não foi possível enviar o código')
  }
}

/** Verifies a login code sent via requestAdminOtp() and returns a JWT pair on success. */
export async function verifyAdminOtp(tenantSlug: string, email: string, code: string): Promise<TokenPair> {
  const res = await fetch('/api/auth/admin/verify-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tenantSlug, email, code }),
  })

  if (!res.ok) {
    const data = (await res.json()) as { error?: { message?: string } }
    throw new Error(data.error?.message ?? 'Código inválido ou expirado')
  }

  return res.json() as Promise<TokenPair>
}

/** Persists a JWT in sessionStorage under the given scope (cleared when the tab/window closes). */
export function storeToken(tenant: string, token: string, scope: 'chat' | 'admin' = 'chat'): void {
  sessionStorage.setItem(`jwt_${scope}_${tenant}`, token)
}

/** Removes the stored JWT for the given scope (from sessionStorage). */
export function clearToken(tenant: string, scope: 'chat' | 'admin' = 'chat'): void {
  sessionStorage.removeItem(`jwt_${scope}_${tenant}`)
}

/** Returns true if a non-empty token is stored for the given scope (in sessionStorage). */
export function hasToken(tenant: string, scope: 'chat' | 'admin' = 'chat'): boolean {
  return !!sessionStorage.getItem(`jwt_${scope}_${tenant}`)
}

/**
 * Reads the `role` claim from the stored admin JWT, purely for UI purposes (e.g. hiding nav
 * items a role cannot access). This is NOT a security boundary — the server always re-validates
 * the token and enforces `requireRole()` on every protected route regardless of what the UI shows.
 * Returns null if there's no token or it cannot be decoded.
 */
export function getStoredAdminRole(tenant: string): string | null {
  const token = sessionStorage.getItem(`jwt_admin_${tenant}`)
  if (!token) return null
  try {
    const payloadB64 = token.split('.')[1]
    if (!payloadB64) return null
    const json = atob(payloadB64.replace(/-/g, '+').replace(/_/g, '/'))
    const payload = JSON.parse(json) as { role?: string }
    return payload.role ?? null
  } catch {
    return null
  }
}

interface KeyEntry { key: string; exp: number }

/** Persists the demo key in localStorage with a 24 h TTL for auto-relogin after JWT expiry. */
export function storeKey(tenant: string, key: string): void {
  const entry: KeyEntry = { key, exp: Date.now() + 24 * 60 * 60 * 1000 }
  localStorage.setItem(`demo_key_${tenant}`, JSON.stringify(entry))
}

/** Returns the stored demo key if present and not expired, or null otherwise. */
export function getKey(tenant: string): string | null {
  const raw = localStorage.getItem(`demo_key_${tenant}`)
  if (!raw) return null
  try {
    const entry = JSON.parse(raw) as KeyEntry
    if (Date.now() > entry.exp) {
      localStorage.removeItem(`demo_key_${tenant}`)
      return null
    }
    return entry.key
  } catch {
    localStorage.removeItem(`demo_key_${tenant}`)
    return null
  }
}

/** Clears the stored demo key (e.g. when the server rejects it as invalid). */
export function clearKey(tenant: string): void {
  localStorage.removeItem(`demo_key_${tenant}`)
}

export async function ensureChatToken(tenant: string): Promise<string | null> {
  const storageKey = `jwt_chat_${tenant}`
  const stored = sessionStorage.getItem(storageKey)
  if (stored) return stored

  const existing = chatTokenInflight.get(tenant)
  if (existing) return existing

  const promise = (async (): Promise<string | null> => {
    const key = getKey(tenant)
    if (key) {
      try {
        const { accessToken } = await loginTenant(tenant, key)
        storeToken(tenant, accessToken, 'chat')
        return accessToken
      } catch {
        clearKey(tenant)
      }
    }

    try {
      const accessToken = await getPublicToken(tenant)
      storeToken(tenant, accessToken, 'chat')
      return accessToken
    } catch {
      return null
    }
  })()

  chatTokenInflight.set(tenant, promise)
  try {
    return await promise
  } finally {
    chatTokenInflight.delete(tenant)
  }
}

/**
 * Requests an anonymous chat JWT from the public-token endpoint.
 * Only works for tenants with publicChat enabled.
 * Throws if the tenant does not support public chat or if rate-limited.
 */
export async function getPublicToken(tenantSlug: string): Promise<string> {
  const res = await fetch(`/api/auth/public-token/${tenantSlug}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  })

  if (!res.ok) {
    const data = (await res.json()) as { error?: { message?: string } }
    throw new Error(data.error?.message ?? 'Public token unavailable')
  }

  const { accessToken } = (await res.json()) as { accessToken: string }
  return accessToken
}
