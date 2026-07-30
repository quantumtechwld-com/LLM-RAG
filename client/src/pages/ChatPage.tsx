import { useState, useEffect, useRef, useCallback, type KeyboardEvent, type ComponentProps } from 'react'
import { useParams, Navigate } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import { useTranslation, Trans } from 'react-i18next'
import { ThumbsUp, ThumbsDown, MessageCircle, SendHorizonal } from 'lucide-react'
import { useTenantLocale } from '@hooks/useTenantLocale'
import { streamMessage, submitFeedback } from '@api/chat'
import { ensureChatToken, storeKey } from '@api/auth'
import { AppFooter } from '@components/AppFooter'
import type { Message } from '@shared/types'

// Componentes de markdown para mensagens do assistente
const mdComponents: ComponentProps<typeof ReactMarkdown>['components'] = {
  p: ({ children }) => <p className="mb-1.5 last:mb-0">{children}</p>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  ul: ({ children }) => <ul className="list-disc pl-4 mb-1.5 space-y-0.5">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal pl-4 mb-1.5 space-y-0.5">{children}</ol>,
  li: ({ children }) => <li>{children}</li>,
  h1: ({ children }) => <h1 className="text-base font-bold mb-1">{children}</h1>,
  h2: ({ children }) => <h2 className="text-sm font-bold mb-1">{children}</h2>,
  h3: ({ children }) => <h3 className="text-sm font-semibold mb-1">{children}</h3>,
  code: ({ children }) => <code className="bg-black/10 rounded px-1 py-0.5 text-xs font-mono">{children}</code>,
  pre: ({ children }) => <pre className="bg-black/10 rounded p-2 text-xs font-mono overflow-x-auto mb-1.5">{children}</pre>,
  a: ({ href, children }) => (
    <a href={href} className="underline opacity-80 hover:opacity-100" target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  // SEC-018: nunca renderizar <img> vindo do assistente — uma imagem remota
  // carrega automaticamente sem clique do utilizador e pode ser usada como
  // canal de exfiltração/beacon por uma injecção indirecta vinda do RAG.
  // Este chat nunca precisa de mostrar imagens; mostra apenas o texto alternativo.
  img: ({ alt }) => (alt ? <span className="italic opacity-70">[{alt}]</span> : null),
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-current pl-3 opacity-70 mb-1.5">{children}</blockquote>
  ),
}

type ChatMessage = Message & { id: string; createdAt: Date }

function newId(): string {
  return crypto.randomUUID()
}

function formatTime(date: Date, locale = 'pt-PT'): string {
  return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
}

/** Technical/internal error messages that should never reach the user verbatim —
 * translated via i18n (`chat.session_error`) instead of a hardcoded PT/EN check,
 * so any locale the app supports (including future additions) is covered
 * automatically instead of silently falling back to English. */
function isSessionValidationError(message: string): boolean {
  return message === 'Missing Authorization header' || message === 'Invalid or expired access token'
}

function renderMessageContent(message: ChatMessage, isStreaming: boolean): JSX.Element | null {
  if (message.role === 'user') {
    return <span className="whitespace-pre-wrap">{message.content}</span>
  }

  if (message.content) {
    return <ReactMarkdown components={mdComponents}>{message.content}</ReactMarkdown>
  }

  if (isStreaming) {
    return (
      <span className="inline-flex gap-1">
        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400 [animation-delay:0ms]" />
        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400 [animation-delay:150ms]" />
        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400 [animation-delay:300ms]" />
      </span>
    )
  }

  return null
}

export default function ChatPage(): JSX.Element {
  const { tenant } = useParams<{ tenant: string }>()
  if (!tenant) return <Navigate to="/" replace />
  return <Chat tenant={tenant} />
}

function Chat({ tenant }: Readonly<{ tenant: string }>): JSX.Element {
  const { t } = useTranslation()
  const { config, configError, locale } = useTenantLocale(tenant)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [chatError, setChatError] = useState<string | null>(null)
  // GDPR Art. 7 — consentimento explícito antes da primeira mensagem
  const [consentGiven, setConsentGiven] = useState<boolean>(
    () => localStorage.getItem(`consent_${tenant}`) === '1',
  )
  const [feedbackMap, setFeedbackMap] = useState<Record<string, 'up' | 'down'>>({})
  const [ragSourcesMap, setRagSourcesMap] = useState<Record<string, string[]>>({})
  const sessionIdRef = useRef<string | undefined>(undefined)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)

  // ── Demo key auto-login ──────────────────────────────────────────────────
  const [authChecked, setAuthChecked] = useState(false)
  const [authBlocked, setAuthBlocked] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const paymentStatus = params.get('payment')
    const appointmentId = params.get('appointmentId')
    if (paymentStatus === 'success' || paymentStatus === 'cancelled') {
      const key = paymentStatus === 'success' ? 'chat.payment_success' : 'chat.payment_cancelled'
      setMessages([{ id: 'payment-status', role: 'assistant', content: t(key), createdAt: new Date() }])
      if (paymentStatus === 'cancelled' && appointmentId) {
        // free the slot immediately rather than waiting for the expiry cron
        fetch(`/api/payments/${tenant}/webhook/${appointmentId}/cancel`, { method: 'POST' }).catch(() => undefined)
      }
      const clean = new URL(window.location.href)
      clean.searchParams.delete('payment')
      clean.searchParams.delete('appointmentId')
      window.history.replaceState({}, '', clean.toString())
    }
  }, [t, tenant])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const urlKey = params.get('key')

    if (urlKey) {
      storeKey(tenant, urlKey)
      const clean = new URL(window.location.href)
      clean.searchParams.delete('key')
      window.history.replaceState({}, '', clean.toString())
    }

    void ensureChatToken(tenant)
      .then((token) => {
        if (token) {
          setAuthChecked(true)
        } else {
          setAuthBlocked(true)
          setAuthChecked(true)
        }
      })
      .catch(() => {
        setAuthBlocked(true)
        setAuthChecked(true)
      })
  }, [tenant])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // Restore focus to input whenever streaming ends
  useEffect(() => {
    if (!streaming && consentGiven) {
      setTimeout(() => inputRef.current?.focus(), 50)
    }
  }, [streaming, consentGiven])

  // Refocus input when user clicks anywhere outside interactive elements
  useEffect(() => {
    if (!consentGiven) return
    function handleDocumentMouseDown(e: MouseEvent): void {
      const target = e.target as HTMLElement
      const isInteractive = target.closest('a, button, input, textarea, select, [role="button"]')
      if (!isInteractive && inputRef.current && document.activeElement !== inputRef.current) {
        setTimeout(() => inputRef.current?.focus(), 0)
      }
    }
    document.addEventListener('mousedown', handleDocumentMouseDown)
    return () => document.removeEventListener('mousedown', handleDocumentMouseDown)
  }, [consentGiven])

  const handleSend = useCallback(async () => {
    if (!input.trim() || streaming) return
    setChatError(null)

    const userContent = input.trim()
    const userMsg: ChatMessage = { id: newId(), role: 'user', content: userContent, createdAt: new Date() }
    const outgoing = [...messages, userMsg]
    setMessages([...outgoing, { id: newId(), role: 'assistant', content: '', createdAt: new Date() }])
    setInput('')
    setStreaming(true)

    try {
      const { sessionId, ragSources, stream } = await streamMessage(
        tenant,
        { role: 'user', content: userContent },
        sessionIdRef.current,
      )
      sessionIdRef.current = sessionId

      // Map ragSources to the assistant message placeholder (set when first token arrives)
      let assistantId: string | null = null

      for await (const chunk of stream) {
        if (!chunk.done) {
          setMessages((prev) => {
            const copy = [...prev]
            const last = copy[copy.length - 1]
            if (last?.role === 'assistant') {
              if (!assistantId) {
                assistantId = last.id
                if (ragSources.length > 0) {
                  setRagSourcesMap((m) => ({ ...m, [last.id]: ragSources }))
                }
              }
              copy[copy.length - 1] = { ...last, content: last.content + chunk.delta }
            }
            return copy
          })
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      setChatError(isSessionValidationError(message) ? t('chat.session_error') : message)
      setMessages((prev) => {
        const copy = [...prev]
        const last = copy[copy.length - 1]
        if (last?.role === 'assistant' && !last.content) copy.pop()
        return copy
      })
    } finally {
      setStreaming(false)
      // Defer focus to after React re-renders (removes disabled from textarea)
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [input, streaming, tenant, messages])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        void handleSend()
      }
    },
    [handleSend],
  )

  const color = config?.ui.primaryColor ?? '#1a1a2e'

  function handleConsent(): void {
    localStorage.setItem(`consent_${tenant}`, '1')
    setConsentGiven(true)
    setTimeout(() => inputRef.current?.focus(), 50)
  }

  function handleFeedback(msgId: string, rating: 'up' | 'down', msgIndex: number): void {
    if (feedbackMap[msgId]) return
    setFeedbackMap((prev) => ({ ...prev, [msgId]: rating }))
    const question = messages[msgIndex - 1]?.content ?? ''
    const answer = messages[msgIndex]?.content ?? ''
    if (!sessionIdRef.current || !question || !answer) return
    const ragChunks = ragSourcesMap[msgId]
    void submitFeedback(tenant, {
      sessionId: sessionIdRef.current,
      rating,
      question,
      answer,
      ...(ragChunks && ragChunks.length > 0 ? { ragChunks } : {}),
    })
  }

  if (!authChecked) {
    return (
      <div className="flex h-screen items-center justify-center bg-gray-50">
        <p className="text-sm text-gray-500">{t('chat.verifying_access')}</p>
      </div>
    )
  }

  if (authBlocked) {
    return (
      <div className="flex h-screen items-center justify-center p-8">
        <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-center text-red-700 max-w-sm">
          <p className="font-medium">{t('chat.unauthorized_title')}</p>
          <p className="mt-1 text-sm">{t('chat.unauthorized_desc')}</p>
        </div>
      </div>
    )
  }

  if (configError) {
    return (
      <div className="flex h-screen items-center justify-center p-8">
        <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-red-700">
          <p className="font-medium">{t('chat.config_error_title')}</p>
          <p className="mt-1 text-sm">{configError}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-screen flex-col bg-gray-50 font-sans">
      {/* Header */}
      <header
        className="flex items-center gap-3 px-5 py-4 shadow-sm"
        style={{ backgroundColor: color }}
      >
        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-white/20 text-sm font-bold text-white">
          {config?.ui.displayName?.charAt(0) ?? '…'}
        </div>
        <div>
          <p className="text-sm font-semibold leading-none text-white">
            {config?.ui.displayName ?? '…'}
          </p>
          <p className="mt-0.5 text-xs text-white/70">
            {streaming ? t('chat.status_typing') : t('chat.status_online')}
          </p>
        </div>
      </header>

      {/* Messages */}
      <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-5">
        {messages.length === 0 && config && (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
            <div
              className="flex h-12 w-12 items-center justify-center rounded-full text-white"
              style={{ backgroundColor: color }}
            >
              <MessageCircle className="h-6 w-6" />
            </div>
            <p className="mt-2 text-sm text-gray-400">{config.ui.placeholder ?? t('chat.input_placeholder')}</p>
          </div>
        )}

        {messages.map((msg, idx) => (
          <div
            key={msg.id}
            className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
          >
            <div
              className={`max-w-[72%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                msg.role === 'user'
                  ? 'rounded-br-sm text-white'
                  : 'rounded-bl-sm text-gray-800 shadow-sm'
              }`}
              style={
                msg.role === 'user'
                  ? { backgroundColor: color }
                  : { backgroundColor: '#f0f2f5', borderLeft: `3px solid ${color}` }
              }
            >
              {renderMessageContent(msg, streaming)}
            </div>
            <span className="mt-0.5 text-[10px] text-gray-400">
              {formatTime(msg.createdAt, locale)}
            </span>
            {msg.role === 'assistant' && msg.content && !streaming && (() => {
              // Only show feedback when the preceding user message looks like a knowledge question
              // — not when it's a data input (phone number, date, time, single word)
              const prevContent = messages[idx - 1]?.content ?? ''
              return prevContent.length >= 10 && /[a-zA-ZÀ-ú]{3}/.test(prevContent)
            })() && (
              <div className="mt-1 flex gap-1">
                <button
                  onClick={() => handleFeedback(msg.id, 'up', idx)}
                  title={t('chat.vote_up')}
                  aria-label={t('chat.vote_up')}
                  className={`rounded p-1 transition-colors ${feedbackMap[msg.id] === 'up' ? 'bg-green-100 text-green-700' : 'text-gray-400 hover:text-green-600'}`}
                >
                  <ThumbsUp className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => handleFeedback(msg.id, 'down', idx)}
                  title={t('chat.vote_down')}
                  aria-label={t('chat.vote_down')}
                  className={`rounded p-1 transition-colors ${feedbackMap[msg.id] === 'down' ? 'bg-red-100 text-red-700' : 'text-gray-400 hover:text-red-600'}`}
                >
                  <ThumbsDown className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        ))}

        {chatError && (
          <div className="flex justify-center">
            <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{chatError}</p>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Consent Banner — GDPR Art. 7: consentimento antes da primeira mensagem */}
      {!consentGiven && (
        <div className="border-t border-amber-200 bg-amber-50 px-4 py-3">
          <label className="flex items-start gap-3 cursor-pointer select-none">
            <input
              type="checkbox"
              onChange={handleConsent}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer"
            />
            <span className="text-xs text-gray-600 leading-relaxed">
              <Trans
                i18nKey="chat.consent_text"
                components={{
                  privacyLink: (
                    <a
                      href={`/${tenant}/privacy`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline"
                      style={{ color }}
                      aria-label={t('chat.privacy_link_text')}
                      onClick={(e) => e.stopPropagation()}
                    />
                  ),
                }}
              />
            </span>
          </label>
        </div>
      )}

      {/* Input */}
      <div className="border-t border-gray-200 bg-white px-4 py-3">
        <div className="flex items-end gap-3">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={config?.ui.placeholder ?? t('chat.input_placeholder')}
            rows={2}
            disabled={streaming || !consentGiven}
            autoFocus={consentGiven}
            className="flex-1 resize-none rounded-xl border border-gray-300 bg-gray-50 px-4 py-2.5 text-sm text-gray-800 placeholder-gray-400 outline-none transition focus:border-transparent focus:ring-2 disabled:opacity-50"
            style={{ '--tw-ring-color': color } as React.CSSProperties}
          />
          <button
            onClick={() => void handleSend()}
            disabled={streaming || !input.trim() || !consentGiven}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white shadow-sm transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            style={{ backgroundColor: color }}
            aria-label={t('chat.send_aria')}
          >
            <SendHorizonal className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-2 text-center text-xs text-gray-400">{t('chat.input_hint')}</p>
        <AppFooter />
      </div>
    </div>
  )
}
