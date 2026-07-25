import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  storeToken,
  clearToken,
  hasToken,
  storeKey,
  getKey,
  clearKey,
  storeRefreshToken,
  clearRefreshToken,
  refreshAdminSession,
  revokeAdminSession,
} from './auth'

const TENANT = 'test-tenant'

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

// ─── storeToken / hasToken / clearToken ──────────────────────────────────────

describe('storeToken / hasToken / clearToken', () => {
  it('hasToken returns false when nothing is stored', () => {
    expect(hasToken(TENANT, 'chat')).toBe(false)
    expect(hasToken(TENANT, 'admin')).toBe(false)
  })

  it('storeToken persists JWT and hasToken returns true', () => {
    storeToken(TENANT, 'jwt-abc', 'chat')
    expect(hasToken(TENANT, 'chat')).toBe(true)
  })

  it('stores in sessionStorage (not localStorage)', () => {
    storeToken(TENANT, 'jwt-xyz', 'chat')
    expect(sessionStorage.getItem(`jwt_chat_${TENANT}`)).toBe('jwt-xyz')
    expect(localStorage.getItem(`jwt_chat_${TENANT}`)).toBeNull()
  })

  it('uses separate keys for chat and admin scopes', () => {
    storeToken(TENANT, 'chat-jwt', 'chat')
    storeToken(TENANT, 'admin-jwt', 'admin')
    expect(sessionStorage.getItem(`jwt_chat_${TENANT}`)).toBe('chat-jwt')
    expect(sessionStorage.getItem(`jwt_admin_${TENANT}`)).toBe('admin-jwt')
    expect(hasToken(TENANT, 'chat')).toBe(true)
    expect(hasToken(TENANT, 'admin')).toBe(true)
  })

  it('clearToken removes only the targeted scope', () => {
    storeToken(TENANT, 'chat-jwt', 'chat')
    storeToken(TENANT, 'admin-jwt', 'admin')
    clearToken(TENANT, 'chat')
    expect(hasToken(TENANT, 'chat')).toBe(false)
    expect(hasToken(TENANT, 'admin')).toBe(true)
  })

  it('clearToken is idempotent when token does not exist', () => {
    expect(() => clearToken(TENANT, 'chat')).not.toThrow()
    expect(hasToken(TENANT, 'chat')).toBe(false)
  })

  it('isolates tokens per tenant', () => {
    storeToken(TENANT, 'jwt-a', 'chat')
    storeToken('other-tenant', 'jwt-b', 'chat')
    expect(sessionStorage.getItem(`jwt_chat_${TENANT}`)).toBe('jwt-a')
    expect(sessionStorage.getItem('jwt_chat_other-tenant')).toBe('jwt-b')
  })

  it('overwrites existing token when stored again', () => {
    storeToken(TENANT, 'old-jwt', 'chat')
    storeToken(TENANT, 'new-jwt', 'chat')
    expect(sessionStorage.getItem(`jwt_chat_${TENANT}`)).toBe('new-jwt')
  })
})

// ─── storeKey / getKey / clearKey ─────────────────────────────────────────────

describe('storeKey / getKey / clearKey', () => {
  it('getKey returns null when nothing is stored', () => {
    expect(getKey(TENANT)).toBeNull()
  })

  it('storeKey persists and getKey retrieves demo key', () => {
    storeKey(TENANT, 'csp_live_abc123')
    expect(getKey(TENANT)).toBe('csp_live_abc123')
  })

  it('uses demo_key_<tenant> as localStorage key (JSON with TTL)', () => {
    storeKey(TENANT, 'my-key')
    const raw = localStorage.getItem(`demo_key_${TENANT}`)
    expect(raw).not.toBeNull()
    const entry = JSON.parse(raw!) as { key: string; exp: number }
    expect(entry.key).toBe('my-key')
    expect(entry.exp).toBeGreaterThan(Date.now())
  })

  it('key is stored in localStorage (survives sessionStorage.clear())', () => {
    storeKey(TENANT, 'persistent-key')
    sessionStorage.clear()
    expect(getKey(TENANT)).toBe('persistent-key')
  })

  it('clearKey removes the stored key', () => {
    storeKey(TENANT, 'csp_live_abc123')
    clearKey(TENANT)
    expect(getKey(TENANT)).toBeNull()
  })

  it('clearKey is idempotent when key does not exist', () => {
    expect(() => clearKey(TENANT)).not.toThrow()
    expect(getKey(TENANT)).toBeNull()
  })

  it('isolates keys per tenant', () => {
    storeKey(TENANT, 'key-a')
    storeKey('other-tenant', 'key-b')
    expect(getKey(TENANT)).toBe('key-a')
    expect(getKey('other-tenant')).toBe('key-b')
  })

  it('overwrites existing key when stored again', () => {
    storeKey(TENANT, 'old-key')
    storeKey(TENANT, 'new-key')
    expect(getKey(TENANT)).toBe('new-key')
  })

  it('getKey returns null and clears entry when TTL has expired', () => {
    const entry = { key: 'expired-key', exp: Date.now() - 1 }
    localStorage.setItem(`demo_key_${TENANT}`, JSON.stringify(entry))
    expect(getKey(TENANT)).toBeNull()
    expect(localStorage.getItem(`demo_key_${TENANT}`)).toBeNull()
  })

  it('getKey returns null and clears entry when value is not valid JSON', () => {
    localStorage.setItem(`demo_key_${TENANT}`, 'not-json')
    expect(getKey(TENANT)).toBeNull()
    expect(localStorage.getItem(`demo_key_${TENANT}`)).toBeNull()
  })
})

// ─── storeRefreshToken / clearRefreshToken ───────────────────────────────────

describe('storeRefreshToken / clearRefreshToken', () => {
  it('persists the refresh token in sessionStorage under a dedicated key', () => {
    storeRefreshToken(TENANT, 'refresh-abc')
    expect(sessionStorage.getItem(`jwt_refresh_admin_${TENANT}`)).toBe('refresh-abc')
  })

  it('clearRefreshToken removes the stored refresh token', () => {
    storeRefreshToken(TENANT, 'refresh-abc')
    clearRefreshToken(TENANT)
    expect(sessionStorage.getItem(`jwt_refresh_admin_${TENANT}`)).toBeNull()
  })

  it('clearRefreshToken is idempotent when nothing is stored', () => {
    expect(() => clearRefreshToken(TENANT)).not.toThrow()
  })

  it('isolates refresh tokens per tenant', () => {
    storeRefreshToken(TENANT, 'refresh-a')
    storeRefreshToken('other-tenant', 'refresh-b')
    expect(sessionStorage.getItem(`jwt_refresh_admin_${TENANT}`)).toBe('refresh-a')
    expect(sessionStorage.getItem('jwt_refresh_admin_other-tenant')).toBe('refresh-b')
  })
})

// ─── refreshAdminSession ──────────────────────────────────────────────────────

describe('refreshAdminSession', () => {
  it('returns null and does not call fetch when no refresh token is stored', async () => {
    const mockFetch = vi.spyOn(globalThis, 'fetch')
    const result = await refreshAdminSession(TENANT)
    expect(result).toBeNull()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('exchanges the stored refresh token and persists the new access+refresh pair', async () => {
    storeRefreshToken(TENANT, 'old-refresh')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ accessToken: 'new-access', refreshToken: 'new-refresh' }), {
        status: 200,
      }),
    )

    const result = await refreshAdminSession(TENANT)

    expect(result).toBe('new-access')
    expect(sessionStorage.getItem(`jwt_admin_${TENANT}`)).toBe('new-access')
    expect(sessionStorage.getItem(`jwt_refresh_admin_${TENANT}`)).toBe('new-refresh')
  })

  it('sends the stored refresh token in the request body to /api/auth/refresh', async () => {
    storeRefreshToken(TENANT, 'my-refresh')
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ accessToken: 'a', refreshToken: 'b' }), { status: 200 }),
    )

    await refreshAdminSession(TENANT)

    expect(mockFetch).toHaveBeenCalledWith(
      '/api/auth/refresh',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ refreshToken: 'my-refresh' }),
      }),
    )
  })

  it('returns null and clears the stored refresh token when the server rejects it', async () => {
    storeRefreshToken(TENANT, 'expired-refresh')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }))

    const result = await refreshAdminSession(TENANT)

    expect(result).toBeNull()
    expect(sessionStorage.getItem(`jwt_refresh_admin_${TENANT}`)).toBeNull()
  })

  it('returns null when fetch throws (network error)', async () => {
    storeRefreshToken(TENANT, 'my-refresh')
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'))

    const result = await refreshAdminSession(TENANT)

    expect(result).toBeNull()
  })

  it('deduplicates concurrent calls for the same tenant into a single request', async () => {
    storeRefreshToken(TENANT, 'my-refresh')
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ accessToken: 'a', refreshToken: 'b' }), { status: 200 }),
    )

    const [r1, r2] = await Promise.all([refreshAdminSession(TENANT), refreshAdminSession(TENANT)])

    expect(r1).toBe('a')
    expect(r2).toBe('a')
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })
})

// ─── revokeAdminSession ───────────────────────────────────────────────────────

describe('revokeAdminSession', () => {
  it('does nothing (no request) when no refresh token is stored', async () => {
    const mockFetch = vi.spyOn(globalThis, 'fetch')
    await revokeAdminSession(TENANT)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('calls /api/auth/logout with the stored refresh token and clears it locally', async () => {
    storeRefreshToken(TENANT, 'my-refresh')
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))

    await revokeAdminSession(TENANT)

    expect(mockFetch).toHaveBeenCalledWith(
      '/api/auth/logout',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ refreshToken: 'my-refresh' }),
      }),
    )
    expect(sessionStorage.getItem(`jwt_refresh_admin_${TENANT}`)).toBeNull()
  })

  it('clears the refresh token locally even when the network request fails', async () => {
    storeRefreshToken(TENANT, 'my-refresh')
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'))

    await expect(revokeAdminSession(TENANT)).resolves.not.toThrow()
    expect(sessionStorage.getItem(`jwt_refresh_admin_${TENANT}`)).toBeNull()
  })
})
