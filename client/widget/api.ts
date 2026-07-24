/**
 * Self-contained API client for the embeddable chat widget.
 *
 * Deliberately does NOT import from `@shared/types` or `src/api/*` — the widget
 * ships as a single standalone IIFE bundle for third-party sites, so it keeps
 * its own minimal type surface instead of pulling in the SPA's dependency graph.
 *
 * Mirrors the auth/streaming contract used by the main app's `src/api/chat.ts`
 * and `src/api/auth.ts` (public-token flow), scoped down to what the widget needs.
 */

export interface ChatChunk {
  delta: string
  done: boolean
}

export interface StreamResult {
  sessionId: string
  stream: AsyncGenerator<ChatChunk>
}

export interface TenantUiInfo {
  displayName: string
  primaryColor: string
  placeholder: string
}

export interface WidgetFallbackMessages {
  errorStart: string
  errorGeneric: string
}

const TOKEN_KEY_PREFIX = 'de_widget_jwt_'

function tokenKey(tenant: string): string {
  return `${TOKEN_KEY_PREFIX}${tenant}`
}

function clearToken(tenant: string): void {
  sessionStorage.removeItem(tokenKey(tenant))
}

async function fetchPublicToken(
  apiBase: string,
  tenant: string,
  fallback: WidgetFallbackMessages,
): Promise<string> {
  const res = await fetch(`${apiBase}/api/auth/public-token/${tenant}`, { method: 'POST' })
  if (!res.ok) throw new Error(fallback.errorStart)
  const data = (await res.json()) as { accessToken: string }
  return data.accessToken
}

async function ensureToken(
  apiBase: string,
  tenant: string,
  fallback: WidgetFallbackMessages,
): Promise<string> {
  const cached = sessionStorage.getItem(tokenKey(tenant))
  if (cached) return cached
  const token = await fetchPublicToken(apiBase, tenant, fallback)
  sessionStorage.setItem(tokenKey(tenant), token)
  return token
}

/**
 * Prefetches and caches the public chat token as early as possible (called from
 * `widget.ts`'s `init()`, in parallel with `fetchTenantUi`) so it is already
 * available by the time the user sends their first message — avoids serializing
 * this extra round-trip into the perceived latency of the first reply, unlike
 * the on-demand `ensureToken()` call inside `streamChat()` below (which stays as
 * a fallback/cache-check for subsequent messages and for callers that skip prefetch).
 * Errors are intentionally swallowed — a failed prefetch just means `streamChat()`
 * falls back to fetching the token lazily, same as before this optimization.
 */
export function prefetchToken(apiBase: string, tenant: string, fallback: WidgetFallbackMessages): void {
  void ensureToken(apiBase, tenant, fallback).catch(() => {
    // Ignore — streamChat() will retry the fetch lazily on first send.
  })
}


/** Fetches the tenant's public UI config (name, color, placeholder) — no auth required. */
export async function fetchTenantUi(apiBase: string, tenant: string): Promise<TenantUiInfo> {
  const res = await fetch(`${apiBase}/api/tenant/${tenant}`)
  if (!res.ok) throw new Error(`Tenant '${tenant}' not found`)
  const data = (await res.json()) as { ui: TenantUiInfo }
  return data.ui
}

export interface FeedbackPayload {
  sessionId: string
  rating: 'up' | 'down'
  question: string
  answer: string
}

/**
 * Submits 👍/👎 feedback for one assistant reply. Mirrors `submitFeedback` in
 * the main app's `src/api/chat.ts` — fire-and-forget, errors are swallowed by
 * the caller so a feedback failure never disrupts the chat UX.
 *
 * POST /feedback/:tenant requires the same Bearer token used for the chat
 * call (server validates that sessionId belongs to this token's actorKey —
 * see server/src/routes/feedback.route.ts), so this reuses `ensureToken`
 * exactly like `streamChat` does.
 */
export async function submitFeedback(
  apiBase: string,
  tenant: string,
  fallback: WidgetFallbackMessages,
  payload: FeedbackPayload,
): Promise<void> {
  const token = await ensureToken(apiBase, tenant, fallback)
  await fetch(`${apiBase}/api/feedback/${tenant}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  })
}

/**
 * Sends one user message and streams the assistant's reply via SSE.
 * Retries once with a fresh token on 401 (expired/invalid public token).
 */
export async function streamChat(
  apiBase: string,
  tenant: string,
  message: string,
  sessionId: string | undefined,
  fallback: WidgetFallbackMessages,
): Promise<StreamResult> {
  let token = await ensureToken(apiBase, tenant, fallback)

  const body: Record<string, unknown> = { messages: [{ role: 'user', content: message }] }
  if (sessionId) body['sessionId'] = sessionId

  const doFetch = (bearer: string): Promise<Response> =>
    fetch(`${apiBase}/api/chat/${tenant}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body),
    })

  let res = await doFetch(token)

  if (res.status === 401) {
    clearToken(tenant)
    token = await ensureToken(apiBase, tenant, fallback)
    res = await doFetch(token)
  }

  // A public token is single-session-bound server-side (each fresh token has its
  // own actorKey — see server auth middleware). If the token above was just
  // refreshed (or refreshed since the persisted sessionId was created), the old
  // sessionId now belongs to a different actor and the server rejects it with
  // 403. Recover by dropping it and retrying once as a brand-new session rather
  // than surfacing a confusing technical error to the end user.
  //
  // This is a required contract for ANY public chat client, not just this widget
  // — see docs/SECURITY.md → "Binding de sessão por actor" and docs/RUNTIME-FLOWS.md
  // → Fluxo 4 for the full explanation. If you build another public client
  // (new SPA screen, mobile app, etc.), replicate this same retry-once-on-403
  // behavior there too.
  if (res.status === 403 && 'sessionId' in body) {
    delete body['sessionId']
    res = await doFetch(token)
  }

  const responseSessionId = res.headers.get('x-session-id') ?? sessionId ?? ''

  if (!res.ok || !res.body) {
    let errorMessage = fallback.errorGeneric
    try {
      const errBody = (await res.json()) as { error?: { message?: string } }
      if (errBody.error?.message) errorMessage = errBody.error.message
    } catch {
      // response body was not JSON — keep the generic fallback
    }
    throw new Error(errorMessage)
  }

  const reader = res.body.getReader()

  async function* gen(): AsyncGenerator<ChatChunk> {
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const events = buffer.split('\n\n')
        buffer = events.pop() ?? ''
        for (const event of events) {
          const line = event.replace(/^data: /, '').trim()
          if (!line) continue
          yield JSON.parse(line) as ChatChunk
        }
      }
    } finally {
      reader.releaseLock()
    }
  }

  return { sessionId: responseSessionId, stream: gen() }
}
