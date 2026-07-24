import { describe, it, expect, beforeEach } from 'vitest'
import { storeToken, clearToken, hasToken, storeKey, getKey, clearKey } from './auth'

const TENANT = 'test-tenant'

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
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
