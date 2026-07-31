/**
 * demo-engine embeddable chat widget — entry point.
 *
 * Usage on a third-party site:
 *   <script src="https://demo.quantumtechwld.com/widget.js"
 *           data-tenant="cmp"
 *           data-lang="en"
 *           defer></script>
 *
 * Optional attributes:
 *   data-api-base  — origin to call for API requests (default: same origin as the script)
 *   data-lang      — 'en' | 'pt' | 'es' for widget chrome strings (default: 'en')
 *   data-position  — 'bottom-right' | 'bottom-left' (default: 'bottom-right')
 *
 * Engine-level: no tenant slug is hardcoded here — `data-tenant` selects the
 * tenant config (persona, colors, RAG) entirely server-side via existing
 * public endpoints (GET /api/tenant/:slug, POST /api/auth/public-token/:slug,
 * POST /api/chat/:slug). Requires the target tenant to have `publicChat: true`.
 *
 * Renders inside a closed-off Shadow DOM so the host page's CSS (e.g.
 * Bootstrap) cannot bleed into the widget's look, and the widget's own
 * styles cannot leak into the host page.
 */
import { buildStyles } from './styles'
import { getStrings } from './i18n'
import { streamChat, fetchTenantUi, submitFeedback, prefetchToken } from './api'

// Logo oficial Quantum Tech (variante "dark", texto claro) embutido inline
// (sem pedido de rede externo à origem do site que aloja o widget) — mantém
// o footer branding auto-contido. Fonte: quantum-technology-agency/public/images/logo/logo-dark.svg
const QT_LOGO_SVG =
  '<svg width="76" height="18" viewBox="0 0 190 44" fill="none" aria-hidden="true" focusable="false">' +
  '<g transform="translate(2,2)">' +
  '<path d="M20,20 C20,20 5,8 5,20 C5,32 20,20 20,20" stroke="#9B59FF" stroke-width="1.8" stroke-linecap="round" fill="none"/>' +
  '<path d="M20,20 C20,20 35,8 35,20 C35,32 20,20 20,20" stroke="#C084FC" stroke-width="1.8" stroke-linecap="round" fill="none"/>' +
  '<path d="M5,20 L35,20" stroke="#22D4C2" stroke-width="0.6" stroke-linecap="round" opacity="0.55"/>' +
  '<circle cx="5" cy="20" r="1.8" fill="#9B59FF"/>' +
  '<circle cx="35" cy="20" r="1.8" fill="#C084FC"/>' +
  '<circle cx="20" cy="20" r="2.5" fill="#ffffff" opacity="0.92"/>' +
  '</g>' +
  '<text x="54" y="30" font-family="system-ui,-apple-system,sans-serif" font-size="20" font-weight="600" letter-spacing="-0.3">' +
  '<tspan fill="#C4C4CC">Quantum</tspan><tspan fill="#9B59FF">Tech</tspan>' +
  '</text></svg>'

// Ícones de feedback — mesmos paths do lucide-react (ThumbsUp/ThumbsDown) usados em
// ChatPage.tsx, embutidos inline para o widget não depender de uma lib de ícones.
const THUMBS_UP_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2h0a3.13 3.13 0 0 1 3 3.88Z"/>' +
  '</svg>'
const THUMBS_DOWN_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22h0a3.13 3.13 0 0 1-3-3.88Z"/>' +
  '</svg>'

interface WidgetOptions {
  tenant: string
  apiBase: string
  lang: string | null
  position: 'bottom-right' | 'bottom-left'
}

function readOptions(): WidgetOptions | null {
  const script = document.currentScript as HTMLScriptElement | null
  if (!script) return null

  const tenant = script.dataset['tenant']
  if (!tenant) return null

  const position = script.dataset['position'] === 'bottom-left' ? 'bottom-left' : 'bottom-right'

  return {
    tenant,
    apiBase: script.dataset['apiBase'] ?? '',
    lang: script.dataset['lang'] ?? null,
    position,
  }
}

/** Escapes text for safe insertion into innerHTML — never renders raw HTML/markdown from any source. */
function escapeHtml(value: string): string {
  const div = document.createElement('div')
  div.textContent = value
  return div.innerHTML
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

async function init(): Promise<void> {
  const options = readOptions()
  if (!options) {
    // eslint-disable-next-line no-console
    console.error('[demo-engine widget] a <script data-tenant="..."> attribute is required.')
    return
  }

  // Destructured into plain locals so nested closures below don't need TypeScript
  // to re-narrow `options` past the null check across function boundaries.
  const { tenant, apiBase, position } = options

  const strings = getStrings(options.lang)
  const sessionKey = `de_widget_session_${tenant}`
  // sessionStorage can throw in some mobile browsers' private/locked-down
  // modes — never let that abort the whole widget render.
  let sessionId: string | undefined
  try {
    sessionId = sessionStorage.getItem(sessionKey) ?? undefined
  } catch {
    sessionId = undefined
  }

  let primaryColor = '#1a76d1'
  let displayName = 'Chat'
  let placeholder = '…'

  // Fires in parallel with fetchTenantUi below (not awaited) so the public chat
  // token is already cached in sessionStorage by the time the user sends their
  // first message — removes that round-trip from the critical path of the 1st
  // reply, matching how the main SPA's ChatPage.tsx pre-fetches its token on mount.
  prefetchToken(apiBase, tenant, { errorStart: strings.errorStart, errorGeneric: strings.errorGeneric })

  try {
    const ui = await fetchTenantUi(apiBase, tenant)
    primaryColor = ui.primaryColor || primaryColor
    displayName = ui.displayName || displayName
    placeholder = ui.placeholder || placeholder
  } catch {
    // Keep chrome defaults — the widget still opens; a failed chat call surfaces its own error.
  }

  const host = document.createElement('div')
  host.id = `de-widget-host-${options.tenant}`
  document.body.appendChild(host)
  const shadow = host.attachShadow({ mode: 'closed' })

  const style = document.createElement('style')
  style.textContent = buildStyles(primaryColor)
  shadow.appendChild(style)

  const consentKey = `de_widget_consent_${tenant}`
  let consentGiven = localStorage.getItem(consentKey) === '1'

  const root = document.createElement('div')
  root.className = `de-widget de-widget--${position}`
  // privacy URL: use the tenant's configured privacy page if available, otherwise generic
  const privacyUrl = `${apiBase}/${tenant}/privacy`
  root.innerHTML = `
    <button class="de-fab" type="button" aria-label="${escapeHtml(strings.open)}" aria-expanded="false">💬</button>
    <div class="de-panel" hidden role="dialog" aria-label="${escapeHtml(displayName)}">
      <div class="de-resize-top" aria-hidden="true"></div>
      <div class="de-resize-side" aria-hidden="true"></div>
      <div class="de-header">
        <span>${escapeHtml(displayName)}</span>
        <button type="button" class="de-close" aria-label="${escapeHtml(strings.close)}">✕</button>
      </div>
      <div class="de-messages" aria-live="polite"></div>
      ${!consentGiven ? `<div class="de-consent" role="alert">
        <label class="de-consent-label">
          <input type="checkbox" class="de-consent-check" aria-label="${escapeHtml(strings.consentLinkLabel)}" />
          <span class="de-consent-text">${escapeHtml(strings.consentText)}<a href="${escapeHtml(privacyUrl)}" target="_blank" rel="noopener noreferrer" class="de-consent-link" aria-label="${escapeHtml(strings.consentLinkLabel)}">${escapeHtml(strings.consentLink)}</a></span>
        </label>
      </div>` : ''}
      <div class="de-input-row">
        <textarea rows="1" placeholder="${escapeHtml(placeholder)}" aria-label="${escapeHtml(placeholder)}" ${!consentGiven ? 'disabled' : ''}></textarea>
        <button type="button" class="de-send" ${!consentGiven ? 'disabled' : ''}>${escapeHtml(strings.send)}</button>
      </div>
      <div class="de-hint">${escapeHtml(strings.inputHint)}</div>
      <a class="de-footer" href="https://www.quantumtechwld.com" target="_blank" rel="noopener noreferrer">${escapeHtml(strings.footerBranding)}<span class="de-footer-badge">${QT_LOGO_SVG}</span></a>
    </div>
  `
  shadow.appendChild(root)

  const fab = root.querySelector('.de-fab') as HTMLButtonElement
  const panel = root.querySelector('.de-panel') as HTMLDivElement
  const closeBtn = root.querySelector('.de-close') as HTMLButtonElement
  const messages = root.querySelector('.de-messages') as HTMLDivElement
  const textarea = root.querySelector('textarea') as HTMLTextAreaElement
  const sendBtn = root.querySelector('.de-send') as HTMLButtonElement
  const resizeTop = root.querySelector('.de-resize-top') as HTMLDivElement
  const resizeSide = root.querySelector('.de-resize-side') as HTMLDivElement
  const consentCheck = root.querySelector('.de-consent-check') as HTMLInputElement | null

  // Wire consent checkbox — once ticked, persist, remove banner, enable input
  if (consentCheck) {
    consentCheck.addEventListener('change', () => {
      if (!consentCheck.checked) return
      localStorage.setItem(consentKey, '1')
      consentGiven = true
      root.querySelector('.de-consent')?.remove()
      textarea.disabled = false
      sendBtn.disabled = false
      textarea.focus()
    })
  }

  const PANEL_SIZE_KEY = `de_widget_size_${tenant}`
  const MIN_PANEL_WIDTH = 320
  const MIN_PANEL_HEIGHT = 320

  function setPanelWidth(width: number): void {
    root.style.setProperty('--de-panel-width', `${Math.round(width)}px`)
  }
  function setPanelHeight(height: number): void {
    root.style.setProperty('--de-panel-height', `${Math.round(height)}px`)
  }

  // Restaura o último tamanho escolhido pelo utilizador nesta sessão do browser.
  try {
    const savedSize = sessionStorage.getItem(PANEL_SIZE_KEY)
    if (savedSize) {
      const [savedWidth, savedHeight] = savedSize.split('x').map(Number)
      if (savedWidth > 0 && savedHeight > 0) {
        setPanelWidth(savedWidth)
        setPanelHeight(savedHeight)
      }
    }
  } catch {
    // sessionStorage indisponível (ex.: modo privado) — mantém o tamanho por omissão
  }

  function persistPanelSize(): void {
    const rect = panel.getBoundingClientRect()
    try {
      sessionStorage.setItem(PANEL_SIZE_KEY, `${Math.round(rect.width)}x${Math.round(rect.height)}`)
    } catch {
      // ignora — não é crítico para o funcionamento do widget
    }
  }

  /** Liga uma alça de resize (topo = altura, lateral = largura) via Pointer
   * Events — funciona tanto para rato como para toque num único listener,
   * cobrindo "puxar para o lado" e "puxar para cima" para aumentar a área. */
  function bindResize(handle: HTMLDivElement, axis: 'width' | 'height'): void {
    let dragging = false
    let start = { pointerX: 0, pointerY: 0, width: 0, height: 0 }

    handle.addEventListener('pointerdown', (event) => {
      const pointerEvent = event as PointerEvent
      dragging = true
      const rect = panel.getBoundingClientRect()
      start = {
        pointerX: pointerEvent.clientX,
        pointerY: pointerEvent.clientY,
        width: rect.width,
        height: rect.height,
      }
      handle.setPointerCapture(pointerEvent.pointerId)
      document.body.style.userSelect = 'none'
      event.preventDefault()
    })

    handle.addEventListener('pointermove', (event) => {
      if (!dragging) return
      const pointerEvent = event as PointerEvent
      if (axis === 'width') {
        const dx = pointerEvent.clientX - start.pointerX
        // O lado ancorado ao FAB fica fixo — arrastar para fora desse lado aumenta a largura.
        const widthDelta = position === 'bottom-left' ? dx : -dx
        setPanelWidth(clamp(start.width + widthDelta, MIN_PANEL_WIDTH, window.innerWidth - 40))
      } else {
        const dy = pointerEvent.clientY - start.pointerY
        // O fundo do painel fica sempre fixo — arrastar para cima aumenta a altura.
        setPanelHeight(clamp(start.height - dy, MIN_PANEL_HEIGHT, window.innerHeight - 120))
      }
    })

    function endDrag(): void {
      if (!dragging) return
      dragging = false
      document.body.style.userSelect = ''
      persistPanelSize()
    }
    handle.addEventListener('pointerup', endDrag)
    handle.addEventListener('pointercancel', endDrag)
  }

  bindResize(resizeTop, 'height')
  bindResize(resizeSide, 'width')

  let isOpen = false
  let isSending = false

  function setOpen(open: boolean): void {
    isOpen = open
    panel.hidden = !open
    fab.setAttribute('aria-expanded', String(open))
    if (open) textarea.focus()
  }

  fab.addEventListener('click', () => setOpen(!isOpen))
  closeBtn.addEventListener('click', () => setOpen(false))
  root.addEventListener('keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Escape') setOpen(false)
  })

  // Lets the host page open this widget from its own markup without any custom JS:
  // any element with `data-de-widget-open` (optionally scoped to this tenant via
  // `data-de-widget-open="<tenant>"`) opens the panel when clicked. Delegated on
  // `document` because the trigger elements live outside the widget's Shadow DOM.
  document.addEventListener('click', (event) => {
    const target = event.target as Element | null
    const trigger = target?.closest('[data-de-widget-open]')
    if (!trigger) return
    const scopedTenant = (trigger as HTMLElement).dataset['deWidgetOpen']
    if (scopedTenant && scopedTenant !== tenant) return
    event.preventDefault()
    setOpen(true)
  })

  // Detect ?payment=success/cancelled after Stripe redirect and show banner
  const urlParams = new URLSearchParams(window.location.search)
  const paymentStatus = urlParams.get('payment')
  const paymentApptId = urlParams.get('appointmentId')
  if (paymentStatus === 'success' || paymentStatus === 'cancelled') {
    setOpen(true)
    appendMessage('assistant', paymentStatus === 'success' ? strings.paymentSuccess : strings.paymentCancelled)
    if (paymentStatus === 'cancelled' && paymentApptId && tenant) {
      fetch(`${apiBase}/api/payments/${tenant}/webhook/${paymentApptId}/cancel`, { method: 'POST' }).catch(() => undefined)
    }
    const clean = new URL(window.location.href)
    clean.searchParams.delete('payment')
    clean.searchParams.delete('appointmentId')
    window.history.replaceState({}, '', clean.toString())
  }

  function appendMessage(role: 'user' | 'assistant' | 'error', text: string): HTMLDivElement {
    const el = document.createElement('div')
    el.className = `de-msg de-msg--${role}`
    if (role === 'assistant') {
      // minimal safe markdown: escape HTML first (replaceAll for strings), then markdown patterns
      const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      el.innerHTML = escaped
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*(.*?)\*/g, '<em>$1</em>')
        .replace(/^- (.+)/gm, '• $1')
        .replaceAll('\n', '<br>')
    } else {
      el.textContent = text
    }
    messages.appendChild(el)
    messages.scrollTop = messages.scrollHeight
    return el
  }

  /** Renders 👍/👎 under an assistant reply and wires up the (fire-and-forget,
   * toggle-once) feedback submission — mirrors ChatPage.tsx's handleFeedback. */
  function appendFeedbackRow(question: string, answer: string): void {
    if (!sessionId) return
    const row = document.createElement('div')
    row.className = 'de-feedback'

    const upBtn = document.createElement('button')
    upBtn.type = 'button'
    upBtn.className = 'de-feedback-btn de-feedback-btn--up'
    upBtn.setAttribute('aria-label', strings.feedbackUp)
    upBtn.innerHTML = THUMBS_UP_SVG

    const downBtn = document.createElement('button')
    downBtn.type = 'button'
    downBtn.className = 'de-feedback-btn de-feedback-btn--down'
    downBtn.setAttribute('aria-label', strings.feedbackDown)
    downBtn.innerHTML = THUMBS_DOWN_SVG

    let rated = false
    function rate(rating: 'up' | 'down', activeBtn: HTMLButtonElement): void {
      if (rated) return
      rated = true
      activeBtn.classList.add(`de-feedback-btn--active-${rating}`)
      upBtn.disabled = true
      downBtn.disabled = true
      submitFeedback(
        apiBase,
        tenant,
        { errorStart: strings.errorStart, errorGeneric: strings.errorGeneric },
        { sessionId: sessionId ?? '', rating, question, answer },
      ).catch(() => {
        // fire-and-forget — never disrupt widget UX on feedback failure
      })
    }
    upBtn.addEventListener('click', () => rate('up', upBtn))
    downBtn.addEventListener('click', () => rate('down', downBtn))

    row.appendChild(upBtn)
    row.appendChild(downBtn)
    messages.appendChild(row)
    messages.scrollTop = messages.scrollHeight
  }

  async function send(): Promise<void> {
    const text = textarea.value.trim()
    if (!text || isSending) return

    isSending = true
    sendBtn.disabled = true
    textarea.value = ''
    appendMessage('user', text)

    const typing = document.createElement('div')
    typing.className = 'de-msg de-msg--assistant'
    typing.setAttribute('aria-label', strings.thinking)
    typing.innerHTML = '<span class="de-typing-dots"><span class="de-typing-dot"></span><span class="de-typing-dot"></span><span class="de-typing-dot"></span></span>'
    messages.appendChild(typing)
    messages.scrollTop = messages.scrollHeight

    try {
      const result = await streamChat(apiBase, tenant, text, sessionId, {
        errorStart: strings.errorStart,
        errorGeneric: strings.errorGeneric,
      })
      sessionId = result.sessionId
      if (sessionId) {
        try {
          sessionStorage.setItem(sessionKey, sessionId)
        } catch {
          // Ignore — session just won't survive a page reload on this browser.
        }
      }

      typing.remove()
      const answerEl = appendMessage('assistant', '')
      let full = ''
      for await (const chunk of result.stream) {
        full += chunk.delta
        // re-render markdown on each delta to keep formatting live during streaming
        const escaped = full.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        answerEl.innerHTML = escaped
          .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
          .replace(/\*(.*?)\*/g, '<em>$1</em>')
          .replace(/^- (.+)/gm, '• $1')
          .replaceAll('\n', '<br>')
        messages.scrollTop = messages.scrollHeight
      }
      if (full) appendFeedbackRow(text, full)
    } catch (error) {
      typing.remove()
      appendMessage('error', error instanceof Error ? error.message : strings.errorGeneric)
    } finally {
      isSending = false
      sendBtn.disabled = false
    }
  }

  sendBtn.addEventListener('click', () => void send())
  textarea.addEventListener('keydown', (event) => {
    const ev = event as KeyboardEvent
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault()
      void send()
    }
  })
}

// Top-level await is not used deliberately: this file builds as a plain IIFE
// script (not an ES module) so it can be dropped in via a single <script> tag
// on any third-party site — IIFE output does not support top-level await.
void init()
