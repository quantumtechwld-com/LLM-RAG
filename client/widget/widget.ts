/**
 * demo-engine embeddable chat widget — fullscreen launcher.
 *
 * Usage on a third-party site:
 *   <script src="https://demo.quantumtechwld.com/widget.js"
 *           data-tenant="cmp"
 *           data-lang="en"
 *           defer></script>
 *
 * Clicking the FAB opens the full ChatPage in a fullscreen iframe overlay.
 * All chat logic (streaming, RAG, auth) runs inside the iframe — the widget
 * is a pure launcher with no embedded chat state.
 *
 * Optional attributes:
 *   data-api-base  — origin for API + chat page (default: same origin as the script)
 *   data-lang      — 'en' | 'pt' | 'es' for FAB aria label (default: 'pt')
 *   data-position  — 'bottom-right' | 'bottom-left' (default: 'bottom-right')
 */
import { buildStyles } from './styles'
import { getStrings } from './i18n'
import { fetchTenantUi, prefetchToken } from './api'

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
    apiBase: script.dataset['apiBase'] ?? new URL(script.src).origin,
    lang: script.dataset['lang'] ?? null,
    position,
  }
}

function escapeHtml(value: string): string {
  const div = document.createElement('div')
  div.textContent = value
  return div.innerHTML
}

// Ícone de chat embutido (Lucide MessageCircle)
const CHAT_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="24" height="24" aria-hidden="true">' +
  '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' +
  '</svg>'

// Ícone de fechar (Lucide X)
const CLOSE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="20" height="20" aria-hidden="true">' +
  '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
  '</svg>'

function openFullscreen(tenant: string, apiBase: string, closeLabel: string): void {
  if (document.getElementById('de-fullscreen-overlay')) return

  const overlay = document.createElement('div')
  overlay.id = 'de-fullscreen-overlay'
  overlay.style.cssText = [
    'position:fixed', 'inset:0', 'z-index:2147483646',
    'background:#fff', 'display:flex', 'flex-direction:column',
  ].join(';')

  const closeBtn = document.createElement('button')
  closeBtn.setAttribute('aria-label', closeLabel)
  closeBtn.innerHTML = CLOSE_SVG
  closeBtn.style.cssText = [
    'position:absolute', 'top:12px', 'right:14px', 'z-index:1',
    'width:36px', 'height:36px', 'border:1px solid #e5e7eb',
    'border-radius:8px', 'background:#fff', 'cursor:pointer',
    'display:flex', 'align-items:center', 'justify-content:center',
    'color:#6b7280',
  ].join(';')
  closeBtn.addEventListener('click', () => overlay.remove())

  const iframe = document.createElement('iframe')
  iframe.src = apiBase ? `${apiBase}/${tenant}` : `/${tenant}`
  iframe.title = 'Chat'
  iframe.style.cssText = 'width:100%;height:100%;border:none;flex:1'
  iframe.setAttribute('allow', 'microphone')

  overlay.appendChild(closeBtn)
  overlay.appendChild(iframe)
  document.body.appendChild(overlay)
  iframe.focus()

  // ESC fecha o overlay
  function onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') { overlay.remove(); document.removeEventListener('keydown', onKeyDown) }
  }
  document.addEventListener('keydown', onKeyDown)
  overlay.addEventListener('remove', () => document.removeEventListener('keydown', onKeyDown))
}

async function init(): Promise<void> {
  const options = readOptions()
  if (!options) {
    // eslint-disable-next-line no-console
    console.error('[demo-engine widget] a <script data-tenant="..."> attribute is required.')
    return
  }

  const { tenant, apiBase, position } = options
  const strings = getStrings(options.lang)

  // Pré-fetch do token para reduzir latência na primeira mensagem
  prefetchToken(apiBase, tenant, { errorStart: strings.errorStart, errorGeneric: strings.errorGeneric })

  let primaryColor = '#005b99'

  try {
    const ui = await fetchTenantUi(apiBase, tenant)
    primaryColor = ui.primaryColor || primaryColor
  } catch {
    // mantém cor padrão se a configuração do tenant falhar
  }

  // Shadow DOM isola o FAB do CSS do site anfitrião
  const host = document.createElement('div')
  host.id = `de-widget-host-${tenant}`
  document.body.appendChild(host)
  const shadow = host.attachShadow({ mode: 'closed' })

  const style = document.createElement('style')
  style.textContent = buildStyles(primaryColor)
  shadow.appendChild(style)

  const root = document.createElement('div')
  root.className = `de-widget de-widget--${position}`
  root.innerHTML = `<button class="de-fab" type="button" aria-label="${escapeHtml(strings.open)}">${CHAT_SVG}</button>`
  shadow.appendChild(root)

  const fab = root.querySelector('.de-fab') as HTMLButtonElement
  fab.addEventListener('click', () => openFullscreen(tenant, apiBase, strings.close))

  // Permite que elementos externos com data-de-widget-open abram o overlay
  document.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null
    const trigger = target?.closest('[data-de-widget-open]')
    if (!trigger) return
    const scopedTenant = (trigger as HTMLElement).dataset['deWidgetOpen']
    if (!scopedTenant || scopedTenant === tenant) openFullscreen(tenant, apiBase, strings.close)
  })
}

void init()

