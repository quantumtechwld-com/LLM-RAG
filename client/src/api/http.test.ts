import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'

// ── Mock auth module before importing http ───────────────────────────────────
// http.ts delega toda a lógica de obtenção/renovação de token para
// ensureChatToken (auth.ts) — os detalhes internos (getKey/loginTenant/
// storeToken/clearKey) já são cobertos por auth.test.ts.
vi.mock('./auth', () => ({
  ensureChatToken: vi.fn(),
}))

import { apiFetch, ADMIN_SESSION_EXPIRED_EVENT } from './http'
import { ensureChatToken } from './auth'

const TENANT = 'test-tenant'
const URL = `/api/chat/${TENANT}`

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  vi.clearAllMocks()
  ;(ensureChatToken as Mock).mockResolvedValue(null)
})

// ─── Requests sem token armazenado (scope chat) ──────────────────────────────

describe('apiFetch — sem token armazenado (scope chat)', () => {
  it('tenta obter token proactivamente via ensureChatToken', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    await apiFetch(TENANT, URL, 'chat')
    expect(ensureChatToken).toHaveBeenCalledWith(TENANT)
  })

  it('envia pedido sem cabeçalho Authorization quando ensureChatToken não devolve token', async () => {
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', { status: 200 }),
    )
    await apiFetch(TENANT, URL, 'chat')
    const headers = mockFetch.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(headers?.['Authorization']).toBeUndefined()
  })

  it('injeta Authorization quando ensureChatToken devolve um token novo', async () => {
    ;(ensureChatToken as Mock).mockResolvedValue('fresh-jwt')
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', { status: 200 }),
    )
    await apiFetch(TENANT, URL, 'chat')
    const headers = mockFetch.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(headers?.['Authorization']).toBe('Bearer fresh-jwt')
  })

  it('retorna a resposta original para status não-401', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"data":1}', { status: 200 }))
    const res = await apiFetch(TENANT, URL, 'chat')
    expect(res.status).toBe(200)
  })
})

// ─── Requests sem token armazenado (scope admin) ─────────────────────────────

describe('apiFetch — sem token armazenado (scope admin)', () => {
  it('não tenta obter token proactivamente (fluxo só aplica a scope chat)', async () => {
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', { status: 200 }),
    )
    await apiFetch(TENANT, URL, 'admin')
    expect(ensureChatToken).not.toHaveBeenCalled()
    const headers = mockFetch.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(headers?.['Authorization']).toBeUndefined()
  })
})

// ─── Requests com token armazenado ───────────────────────────────────────────

describe('apiFetch — com token armazenado', () => {
  it('injeta Authorization header com token do sessionStorage', async () => {
    sessionStorage.setItem(`jwt_chat_${TENANT}`, 'my-jwt')
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', { status: 200 }),
    )
    await apiFetch(TENANT, URL, 'chat')
    expect(ensureChatToken).not.toHaveBeenCalled()
    const headers = mockFetch.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(headers?.['Authorization']).toBe('Bearer my-jwt')
  })

  it('preserva headers adicionais passados via options', async () => {
    sessionStorage.setItem(`jwt_chat_${TENANT}`, 'my-jwt')
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', { status: 200 }),
    )
    await apiFetch(TENANT, URL, 'chat', {
      headers: { 'Content-Type': 'application/json' },
    })
    const headers = mockFetch.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(headers?.['Authorization']).toBe('Bearer my-jwt')
    expect(headers?.['Content-Type']).toBe('application/json')
  })
})

// ─── 401 para scope chat, sem token de renovação disponível ──────────────────

describe('apiFetch — 401 para scope chat, sem token de renovação disponível', () => {
  it('retorna 401 sem repetir o pedido quando ensureChatToken não consegue obter novo token', async () => {
    sessionStorage.setItem(`jwt_chat_${TENANT}`, 'expired-jwt')
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }))
    ;(ensureChatToken as Mock).mockResolvedValue(null)

    const res = await apiFetch(TENANT, URL, 'chat')
    expect(res.status).toBe(401)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('remove o token expirado do sessionStorage no 401', async () => {
    sessionStorage.setItem(`jwt_chat_${TENANT}`, 'expired-jwt')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }))
    ;(ensureChatToken as Mock).mockResolvedValue(null)

    await apiFetch(TENANT, URL, 'chat')
    expect(sessionStorage.getItem(`jwt_chat_${TENANT}`)).toBeNull()
  })
})

// ─── 401 para scope admin — sem refresh, emite evento de sessão expirada ─────

describe('apiFetch — 401 para scope admin', () => {
  it('não tenta renovar token (sem refresh-flow para admin) e emite ADMIN_SESSION_EXPIRED_EVENT', async () => {
    sessionStorage.setItem(`jwt_admin_${TENANT}`, 'expired-admin-jwt')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }))
    const listener = vi.fn()
    window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, listener)

    const res = await apiFetch(TENANT, URL, 'admin')
    expect(res.status).toBe(401)
    expect(ensureChatToken).not.toHaveBeenCalled()
    expect(listener).toHaveBeenCalledTimes(1)

    window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, listener)
  })

  it('remove o token expirado do sessionStorage no 401', async () => {
    sessionStorage.setItem(`jwt_admin_${TENANT}`, 'expired-admin-jwt')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }))

    await apiFetch(TENANT, URL, 'admin')
    expect(sessionStorage.getItem(`jwt_admin_${TENANT}`)).toBeNull()
  })
})

// ─── 401 com renovação bem-sucedida via ensureChatToken (scope chat) ─────────

describe('apiFetch — 401 auto-retry com renovação bem-sucedida (scope chat)', () => {
  it('reenvia o pedido original com o novo token quando ensureChatToken tem sucesso', async () => {
    sessionStorage.setItem(`jwt_chat_${TENANT}`, 'expired-jwt')
    ;(ensureChatToken as Mock).mockResolvedValue('new-jwt')

    const mockFetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))        // 1ª tentativa
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 })) // retry

    const res = await apiFetch(TENANT, URL, 'chat')
    expect(res.status).toBe(200)
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('envia o novo token no cabeçalho do pedido retentado', async () => {
    sessionStorage.setItem(`jwt_chat_${TENANT}`, 'expired-jwt')
    ;(ensureChatToken as Mock).mockResolvedValue('fresh-jwt')

    const mockFetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))

    await apiFetch(TENANT, URL, 'chat')

    const retryHeaders = mockFetch.mock.calls[1]?.[1]?.headers as Record<string, string>
    expect(retryHeaders?.['Authorization']).toBe('Bearer fresh-jwt')
  })

  it('preserva headers adicionais no pedido retentado', async () => {
    sessionStorage.setItem(`jwt_chat_${TENANT}`, 'expired-jwt')
    ;(ensureChatToken as Mock).mockResolvedValue('fresh-jwt')

    const mockFetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))

    await apiFetch(TENANT, URL, 'chat', {
      headers: { 'Content-Type': 'application/json' },
    })

    const retryHeaders = mockFetch.mock.calls[1]?.[1]?.headers as Record<string, string>
    expect(retryHeaders?.['Authorization']).toBe('Bearer fresh-jwt')
    expect(retryHeaders?.['Content-Type']).toBe('application/json')
  })

  it('não retenta o pedido quando ensureChatToken continua a devolver null', async () => {
    sessionStorage.setItem(`jwt_chat_${TENANT}`, 'expired-jwt')
    ;(ensureChatToken as Mock).mockResolvedValue(null)

    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }))

    const res = await apiFetch(TENANT, URL, 'chat')
    expect(res.status).toBe(401)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })
})
