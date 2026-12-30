import { useState, useEffect, useRef, useCallback, type KeyboardEvent, type ComponentProps } from 'react'
import { useParams, Navigate } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import { useTranslation, Trans } from 'react-i18next'
import { ThumbsUp, ThumbsDown, SendHorizonal, Plus, CalendarClock, CreditCard, MapPin, Activity } from 'lucide-react'
import { useTenantLocale } from '@hooks/useTenantLocale'
import {
  BookingProposalError,
  cancelPendingPayment,
  confirmBookingProposal,
  getPaymentStatus,
  invalidateBookingProposal,
  streamMessage,
  selectScheduleOption,
  submitFeedback,
  type BookingProposal,
  type BookingProposalConfirmation,
  type ChatStreamChunk,
} from '@api/chat'
import { ensureChatToken, storeKey } from '@api/auth'
import { AppFooter } from '@components/AppFooter'
import { BookingConfirmationNotice } from '@components/BookingConfirmationNotice'
import { BookingProposalCard } from '@components/BookingProposalCard'
import { ChatSidebar } from '@components/ChatSidebar'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@components/ui/tooltip'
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
      <span className="inline-flex gap-1 py-1">
        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400 [animation-delay:0ms]" />
        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400 [animation-delay:150ms]" />
        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400 [animation-delay:300ms]" />
      </span>
    )
  }

  return null
}

// Mostra logo se existir e carregar; fallback para inicial colorida se falhar
function LogoOrInitial({ displayName, logo, color }: Readonly<{ displayName?: string; logo?: string; color: string }>): JSX.Element {
  const [imgFailed, setImgFailed] = useState(false)
  const initial = displayName?.charAt(0) ?? '…'
  if (logo && !imgFailed) {
    return (
      <img
        src={logo}
        alt={displayName ?? ''}
        className="h-12 w-12 rounded-xl object-contain"
        style={{ backgroundColor: color }}
        onError={() => setImgFailed(true)}
      />
    )
  }
  return (
    <div className="flex h-12 w-12 items-center justify-center rounded-xl text-lg font-bold text-white" style={{ backgroundColor: color }}>
      {initial}
    </div>
  )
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
  const [bookingProposal, setBookingProposal] = useState<BookingProposal | null>(null)
  const [proposalError, setProposalError] = useState<string | null>(null)
  const [proposalBusy, setProposalBusy] = useState<'confirm' | 'alter' | null>(null)
  const [bookingOutcome, setBookingOutcome] = useState<BookingProposalConfirmation | null>(null)
  const [clock, setClock] = useState(() => Date.now())
  // GDPR Art. 7 — consentimento explícito antes da primeira mensagem
  const [consentGiven, setConsentGiven] = useState<boolean>(
    () => localStorage.getItem(`consent_${tenant}`) === '1',
  )
  const [feedbackMap, setFeedbackMap] = useState<Record<string, 'up' | 'down'>>({})
  const [ragSourcesMap, setRagSourcesMap] = useState<Record<string, string[]>>({})
  const [paymentRetry, setPaymentRetry] = useState<{ appointmentId: string; sessionId: string } | null>(null)
  const [scheduleOptions, setScheduleOptions] = useState<NonNullable<ChatStreamChunk['opcoes']> | null>(null)
  const [scheduleOptionsBusy, setScheduleOptionsBusy] = useState(false)
  const sessionIdRef = useRef<string | undefined>(
    sessionStorage.getItem(`de_chat_session_${tenant}`) ?? undefined,
  )
  const bookingProposalRef = useRef<BookingProposal | null>(null)
  const proposalActionInFlightRef = useRef(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const paymentVerificationControllerRef = useRef<AbortController | null>(null)

  const verifyPayment = useCallback(async (appointmentId: string, sessionId: string): Promise<void> => {
    paymentVerificationControllerRef.current?.abort()
    const controller = new AbortController()
    paymentVerificationControllerRef.current = controller
    setPaymentRetry(null)
    const message = (key: string): void => {
      setMessages([{ id: 'payment-status', role: 'assistant', content: t(key as never), createdAt: new Date() }])
    }
    try {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const status = await getPaymentStatus(tenant, appointmentId, sessionId, controller.signal)
        if (status.status === 'paid' && status.appointment) {
          const details = status.appointment
          const summary = [details.date, details.time, details.professional, details.service, details.unit]
            .filter(Boolean)
            .join(' — ')
          setMessages([{ id: 'payment-status', role: 'assistant', content: `${t('chat.payment_confirmed')} ${summary}`, createdAt: new Date() }])
          return
        }
        if (status.status === 'cancelled' || status.status === 'expired') { message('chat.payment_cancelled'); return }
        if (status.status === 'reconciliation_required') { message('chat.payment_reconciliation'); return }
        if (status.status === 'failed') { message('chat.payment_failed'); return }
        if (attempt < 9) await new Promise((resolve) => window.setTimeout(resolve, 2700))
      }
      if (!controller.signal.aborted) {
        message('chat.payment_pending_verification')
        setPaymentRetry({ appointmentId, sessionId })
      }
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        message('chat.payment_pending_verification')
        setPaymentRetry({ appointmentId, sessionId })
      }
    }
  }, [t, tenant])

  useEffect(() => {
    if (!bookingProposal?.expiresAt) return
    const timer = window.setInterval(() => setClock(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [bookingProposal?.expiresAt])

  useEffect(() => {
    if (bookingProposal || bookingOutcome || proposalError) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [bookingProposal, bookingOutcome, proposalError])

  const isProposalExpired = Boolean(
    bookingProposal?.expiresAt && Date.parse(bookingProposal.expiresAt) <= clock,
  )

  // ── Demo key auto-login ──────────────────────────────────────────────────
  const [authChecked, setAuthChecked] = useState(false)
  const [authBlocked, setAuthBlocked] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const paymentStatus = params.get('payment')
    const appointmentId = params.get('appointmentId')
    const cancelToken = params.get('cancelToken')
    const clean = new URL(window.location.href)
    let shouldCleanUrl = false

    if (paymentStatus === 'cancelled') {
      setMessages([{ id: 'payment-status', role: 'assistant', content: t('chat.payment_cancelled'), createdAt: new Date() }])
      if (appointmentId && cancelToken) {
        void cancelPendingPayment(tenant, appointmentId, cancelToken).catch(() => {
          setMessages([{
            id: 'payment-status-error',
            role: 'assistant',
            content: t('chat.payment_cancel_error'),
            createdAt: new Date(),
          }])
        })
      }
      clean.searchParams.delete('payment')
      clean.searchParams.delete('appointmentId')
      shouldCleanUrl = true
    }

    if (paymentStatus === 'success' && appointmentId) {
      const sessionId = sessionIdRef.current
      if (!sessionId) {
        setMessages([{ id: 'payment-status', role: 'assistant', content: t('chat.payment_pending_verification'), createdAt: new Date() }])
      } else {
        void verifyPayment(appointmentId, sessionId)
      }
      clean.searchParams.delete('payment')
      clean.searchParams.delete('appointmentId')
      shouldCleanUrl = true
      window.history.replaceState({}, '', clean.toString())
      return () => paymentVerificationControllerRef.current?.abort()
    }

    if (params.has('cancelToken')) {
      clean.searchParams.delete('cancelToken')
      shouldCleanUrl = true
    }

    if (shouldCleanUrl) {
      window.history.replaceState({}, '', clean.toString())
    }
  }, [t, tenant, verifyPayment])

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
    if (!input.trim() || streaming || bookingProposalRef.current) return
    setChatError(null)
    setProposalError(null)
    setBookingOutcome(null)
    setScheduleOptions(null)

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
        consentGiven,
      )
      sessionIdRef.current = sessionId
      sessionStorage.setItem(`de_chat_session_${tenant}`, sessionId)

      // Map ragSources to the assistant message placeholder (set when first token arrives)
      let assistantId: string | null = null

      for await (const chunk of stream) {
        if (chunk.proposta) {
          if (!sessionIdRef.current) {
            setProposalError(t('chat.booking_proposal_session_error'))
          } else {
            bookingProposalRef.current = chunk.proposta
            setBookingProposal(chunk.proposta)
            setProposalError(null)
          }
        }
        if (chunk.opcoes) setScheduleOptions(chunk.opcoes)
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
  }, [input, streaming, tenant, messages, t])

  const handleScheduleOption = useCallback(async (tipo: 'selecionar_horario' | 'ver_mais', data: string, hora?: string) => {
    const sessionId = sessionIdRef.current
    if (!sessionId || scheduleOptionsBusy || streaming) return
    setScheduleOptions(null)
    setScheduleOptionsBusy(true)
    const label = tipo === 'ver_mais' ? 'Ver mais horários' : `A validar horário: ${hora}`
    setMessages((prev) => [
      ...prev,
      { id: newId(), role: 'user', content: label, createdAt: new Date() },
      { id: newId(), role: 'assistant', content: '', createdAt: new Date() },
    ])
    try {
      const result = await selectScheduleOption(tenant, sessionId, {
        tipo,
        data,
        ...(hora ? { hora } : {}),
        ...(scheduleOptions?.scheduleOfferId ? { scheduleOfferId: scheduleOptions.scheduleOfferId } : {}),
      })
      sessionIdRef.current = result.sessionId
      for await (const chunk of result.stream) {
        if (chunk.proposta) {
          bookingProposalRef.current = chunk.proposta
          setBookingProposal(chunk.proposta)
        }
        if (chunk.opcoes) setScheduleOptions(chunk.opcoes)
        if (!chunk.done && chunk.delta) {
          setMessages((prev) => {
            const copy = [...prev]
            const last = copy[copy.length - 1]
            if (last?.role === 'assistant') copy[copy.length - 1] = { ...last, content: last.content + chunk.delta }
            return copy
          })
        }
      }
    } catch (error: unknown) {
      setChatError(error instanceof Error ? error.message : String(error))
    } finally {
      setScheduleOptionsBusy(false)
    }
  }, [scheduleOptionsBusy, streaming, tenant])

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

  function handleNewChat(): void {
    if (bookingProposalRef.current) {
      setProposalError(t('chat.booking_proposal_alter_first'))
      return
    }
    setMessages([])
    setInput('')
    setChatError(null)
    setProposalError(null)
    setBookingOutcome(null)
    sessionIdRef.current = undefined
    setTimeout(() => inputRef.current?.focus(), 50)
  }

  async function handleProposalAction(action: 'confirm' | 'alter'): Promise<void> {
    const proposal = bookingProposalRef.current
    const sessionId = sessionIdRef.current
    if (!proposal || !sessionId || streaming || proposalActionInFlightRef.current) return

    proposalActionInFlightRef.current = true
    setProposalBusy(action)
    setProposalError(null)
    try {
      if (action === 'confirm') {
        const result = await confirmBookingProposal(tenant, proposal.id, sessionId)
        bookingProposalRef.current = null
        setBookingProposal(null)
        setBookingOutcome(result)
      } else {
        await invalidateBookingProposal(tenant, proposal.id, sessionId)
        bookingProposalRef.current = null
        setBookingProposal(null)
        setBookingOutcome(null)
        setTimeout(() => inputRef.current?.focus(), 50)
      }
    } catch (error: unknown) {
      if (error instanceof BookingProposalError && error.kind === 'expired') {
        bookingProposalRef.current = null
        setBookingProposal(null)
        setProposalError(t('chat.booking_proposal_expired_error'))
      } else if (error instanceof BookingProposalError && error.kind === 'slot-unavailable') {
        bookingProposalRef.current = null
        setBookingProposal(null)
        setProposalError(t('chat.booking_slot_unavailable'))
      } else {
        setProposalError(t('chat.booking_proposal_action_error'))
      }
    } finally {
      proposalActionInFlightRef.current = false
      setProposalBusy(null)
    }
  }

  function handleQuickAction(message: string): void {
    setInput(message)
    setTimeout(() => inputRef.current?.focus(), 50)
  }

  const isEmpty = messages.length === 0
  const suggestionChips: { icon: React.ReactNode; label: string; message: string }[] = [
    { icon: <CalendarClock className="h-4 w-4" />, label: t('chat.suggestion_appointment'), message: t('chat.suggestion_appointment') },
    { icon: <CreditCard className="h-4 w-4" />, label: t('chat.suggestion_prices'), message: t('chat.suggestion_prices') },
    { icon: <MapPin className="h-4 w-4" />, label: t('chat.suggestion_units'), message: t('chat.suggestion_units') },
    { icon: <Activity className="h-4 w-4" />, label: t('chat.suggestion_specialties'), message: t('chat.suggestion_specialties') },
  ]

  return (
    <div className="flex h-screen flex-col bg-white">

      {/* ── Error / loading states ── */}
      {!authChecked && (
        <div className="flex h-screen items-center justify-center">
          <p className="text-sm text-gray-500">{t('chat.verifying_access')}</p>
        </div>
      )}
      {authChecked && authBlocked && (
        <div className="flex h-screen items-center justify-center p-8">
          <div className="max-w-sm rounded-lg border border-red-200 bg-red-50 p-6 text-center text-red-700">
            <p className="font-medium">{t('chat.unauthorized_title')}</p>
            <p className="mt-1 text-sm">{t('chat.unauthorized_desc')}</p>
          </div>
        </div>
      )}
      {authChecked && !authBlocked && configError && (
        <div className="flex h-screen items-center justify-center p-8">
          <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-red-700">
            <p className="font-medium">{t('chat.config_error_title')}</p>
            <p className="mt-1 text-sm">{configError}</p>
          </div>
        </div>
      )}

      {authChecked && !authBlocked && !configError && (
        <div className="flex flex-1 overflow-hidden">

          {/* ── Sidebar icon-only ── */}
          <ChatSidebar onNewChat={handleNewChat} onQuickAction={handleQuickAction} />

          {/* ── Main content ── */}
          <main className="flex flex-1 flex-col overflow-hidden">

            {/* Logo + nome da clínica — sempre visível no topo */}
            <div className="flex shrink-0 flex-col items-center pt-5 pb-4">
              <LogoOrInitial displayName={config?.ui.displayName} logo={config?.ui.logo} color={color} />
              <p className="mt-2 text-[15px] font-semibold text-gray-900">
                {config?.ui.displayName ?? '…'}
              </p>
              <p className="text-xs text-gray-400">{t('chat.assistant_label')}</p>
            </div>

            {/* ── EMPTY STATE ── */}
            {isEmpty && (
              <div className="flex flex-1 flex-col items-center justify-center gap-6 px-4 pb-8">
                <h1 className="text-center text-2xl font-semibold tracking-tight text-gray-900">
                  {t('chat.empty_heading')}
                </h1>

                {/* Input pill centrado */}
                <div className="w-full max-w-165">
                  <div className="flex items-center gap-3 rounded-full border border-gray-200 bg-white px-4 py-3 shadow-sm transition-shadow focus-within:border-gray-400 focus-within:shadow-md">
                    <button
                      aria-label={t('chat.attach_aria')}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                    <textarea
                      ref={inputRef}
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      onKeyDown={handleKeyDown}
                      placeholder={config?.ui.placeholder ?? t('chat.input_placeholder')}
                      rows={1}
                      disabled={streaming || !consentGiven}
                      autoFocus={consentGiven}
                      className="flex-1 resize-none bg-transparent text-[15px] text-gray-800 placeholder-gray-400 outline-none"
                    />
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        onClick={() => void handleSend()}
                        disabled={streaming || !input.trim() || !consentGiven}
                        aria-label={t('chat.send_aria')}
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-white transition disabled:cursor-not-allowed disabled:opacity-40"
                        style={{ backgroundColor: color }}
                      >
                        <SendHorizonal className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Consent compacto no empty state */}
                {!consentGiven && (
                  <div className="w-full max-w-165">
                    <label className="flex cursor-pointer select-none items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5">
                      <input type="checkbox" onChange={handleConsent} className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer" />
                      <span className="text-xs leading-relaxed text-gray-600">
                        <Trans
                          i18nKey="chat.consent_text"
                          components={{
                            privacyLink: (
                              <a href={`/${tenant}/privacy`} target="_blank" rel="noopener noreferrer" className="underline" style={{ color }} aria-label={t('chat.privacy_link_text')} onClick={(e) => e.stopPropagation()} />
                            ),
                          }}
                        />
                      </span>
                    </label>
                  </div>
                )}

                {/* Sugestões — mesmos ícones do sidebar */}
                <div className="flex flex-wrap justify-center gap-2">
                  {suggestionChips.map((chip) => (
                    <button
                      key={chip.label}
                      onClick={() => handleQuickAction(chip.message)}
                      className="flex items-center gap-2 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm text-gray-600 transition hover:border-gray-400 hover:text-gray-900"
                    >
                      <span className="text-gray-400">{chip.icon}</span>
                      {chip.label}
                    </button>
                  ))}
                </div>
                <p className="text-center text-[11px] text-gray-400">{t('chat.input_hint')}</p>
                <AppFooter />
              </div>
            )}

            {/* ── CONVERSATION STATE ── */}
            {!isEmpty && (
              <>
                {/* Messages */}
                <div className="flex-1 overflow-y-auto px-4 py-4">
                  <div className="mx-auto flex max-w-175 flex-col gap-5">

                    {messages.map((msg, idx) => (
                      <div key={msg.id} className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}>
                        {msg.role === 'assistant' && (
                          <p className="mb-1.5 text-xs font-semibold" style={{ color }}>
                            {t('chat.assistant_name')}
                          </p>
                        )}
                        <div
                          className={`text-sm leading-relaxed ${
                            msg.role === 'user'
                              ? 'max-w-[70%] rounded-2xl rounded-br-sm px-4 py-2.5 text-white'
                              : 'max-w-[88%] text-gray-800'
                          }`}
                          style={msg.role === 'user' ? { backgroundColor: color } : undefined}
                        >
                          {renderMessageContent(msg, streaming && idx === messages.length - 1)}
                        </div>

                        {/* Feedback — só em respostas com conteúdo que não estão a fazer stream */}
                        {msg.role === 'assistant' && msg.content && !streaming && (() => {
                          const prevContent = messages[idx - 1]?.content ?? ''
                          return prevContent.length >= 10 && /[a-zA-ZÀ-ú]{3}/.test(prevContent)
                        })() && (
                          <TooltipProvider>
                            <div className="mt-1.5 flex gap-1">
                              <Tooltip>
                                <TooltipTrigger>
                                  <button
                                    onClick={() => handleFeedback(msg.id, 'up', idx)}
                                    aria-label={t('chat.vote_up')}
                                    className={`rounded p-1 transition-colors ${feedbackMap[msg.id] === 'up' ? 'bg-green-100 text-green-700' : 'text-gray-300 hover:text-green-600'}`}
                                  >
                                    <ThumbsUp className="h-3.5 w-3.5" />
                                  </button>
                                </TooltipTrigger>
                                <TooltipContent>{t('chat.vote_up')}</TooltipContent>
                              </Tooltip>
                              <Tooltip>
                                <TooltipTrigger>
                                  <button
                                    onClick={() => handleFeedback(msg.id, 'down', idx)}
                                    aria-label={t('chat.vote_down')}
                                    className={`rounded p-1 transition-colors ${feedbackMap[msg.id] === 'down' ? 'bg-red-100 text-red-700' : 'text-gray-300 hover:text-red-600'}`}
                                  >
                                    <ThumbsDown className="h-3.5 w-3.5" />
                                  </button>
                                </TooltipTrigger>
                                <TooltipContent>{t('chat.vote_down')}</TooltipContent>
                              </Tooltip>
                            </div>
                          </TooltipProvider>
                        )}
                      </div>
                    ))}

                    {scheduleOptions && (
                      <div className="mx-auto w-full max-w-[88%] rounded-xl border border-gray-200 bg-white p-3" aria-label="Horários disponíveis">
                        {scheduleOptions.grupos.map((group) => (
                          <div key={group.periodo} className="mb-3 last:mb-0">
                            <p className="mb-1.5 text-xs font-semibold text-gray-500">
                              {group.periodo === 'manha' ? 'Manhã' : 'Tarde'}
                            </p>
                            <div className="flex flex-wrap gap-2">
                              {group.itens.map((item) => (
                                <button
                                  key={`${group.periodo}-${item.valor}`}
                                  type="button"
                                  disabled={scheduleOptionsBusy || streaming}
                                  aria-label={item.valor === 'ver_mais' ? 'Ver mais horários' : `Escolher ${item.rotulo}`}
                                  onClick={() => void handleScheduleOption(
                                    item.valor === 'ver_mais' ? 'ver_mais' : 'selecionar_horario',
                                    scheduleOptions.data,
                                    item.valor === 'ver_mais' ? undefined : item.valor,
                                  )}
                                  className="rounded-md border border-gray-300 px-3 py-1.5 text-sm hover:border-gray-500 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {item.rotulo}
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {bookingProposal && (
                      <BookingProposalCard
                        proposal={bookingProposal}
                        locale={locale}
                        busy={proposalBusy !== null || streaming}
                        expired={isProposalExpired}
                        error={proposalError}
                        onConfirm={() => void handleProposalAction('confirm')}
                        onAlter={() => void handleProposalAction('alter')}
                      />
                    )}
                    {bookingOutcome && (
                      <BookingConfirmationNotice tenant={tenant} confirmation={bookingOutcome} />
                    )}
                    {proposalError && !bookingProposal && (
                      <p className="mx-auto rounded-lg bg-destructive/10 px-4 py-2 text-sm text-destructive" role="alert">
                        {proposalError}
                      </p>
                    )}
                    {chatError && (
                      <div className="flex justify-center">
                        <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{chatError}</p>
                      </div>
                    )}
                    {paymentRetry && (
                      <button
                        type="button"
                        onClick={() => void verifyPayment(paymentRetry.appointmentId, paymentRetry.sessionId)}
                        className="mx-auto rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
                      >
                        {t('chat.payment_retry')}
                      </button>
                    )}
                    <div ref={bottomRef} />
                  </div>
                </div>

                {/* Consent Banner */}
                {!consentGiven && (
                  <div className="border-t border-amber-200 bg-amber-50 px-4 py-3">
                    <label className="flex cursor-pointer select-none items-start gap-3">
                      <input type="checkbox" onChange={handleConsent} className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer" />
                      <span className="text-xs leading-relaxed text-gray-600">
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

                {/* Bottom input */}
                <div className="border-t border-gray-100 bg-white px-4 py-3">
                  <div className="mx-auto max-w-175">
                    <div className="flex items-end gap-3 rounded-xl border border-gray-200 bg-white px-3 py-2.5 transition-shadow focus-within:border-gray-400 focus-within:shadow-sm">
                      <button aria-label={t('chat.attach_aria')} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-gray-200 text-gray-400 hover:bg-gray-50">
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                      <textarea
                        ref={inputRef}
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder={config?.ui.placeholder ?? t('chat.input_placeholder')}
                        rows={2}
                        disabled={streaming || !consentGiven}
                        autoFocus={consentGiven}
                        className="flex-1 resize-none bg-transparent text-sm text-gray-800 placeholder-gray-400 outline-none disabled:opacity-50"
                      />
                      <button
                        onClick={() => void handleSend()}
                        disabled={streaming || !input.trim() || !consentGiven || bookingProposal !== null}
                        aria-label={t('chat.send_aria')}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white transition disabled:cursor-not-allowed disabled:opacity-40"
                        style={{ backgroundColor: color }}
                      >
                        <SendHorizonal className="h-4 w-4" />
                      </button>
                    </div>
                    <p className="mt-1.5 text-center text-[11px] text-gray-400">{t('chat.input_hint')}</p>
                    <AppFooter />
                  </div>
                </div>
              </>
            )}

          </main>
        </div>
      )}
    </div>
  )
}
