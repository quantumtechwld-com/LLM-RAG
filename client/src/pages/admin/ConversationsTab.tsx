import { useCallback, useEffect, useRef, useState } from 'react'
import { Badge } from '@components/ui/badge'
import { Button } from '@components/ui/button'
import { claimWhatsAppConversation, fetchWhatsAppConversation, fetchWhatsAppConversations, resumeWhatsAppBot, sendWhatsAppHumanMessage, type WhatsAppConversation, type WhatsAppHandoffStatus } from '@api/admin'

const labels: Record<WhatsAppHandoffStatus, string> = { bot: 'Assistente', waiting_human: 'A aguardar atendimento', human_active: 'Atendimento humano' }
function newId(): string { return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}` }

export function ConversationsTab({ tenant }: Readonly<{ tenant: string }>): JSX.Element {
  const [filter, setFilter] = useState<WhatsAppHandoffStatus | undefined>()
  const [items, setItems] = useState<WhatsAppConversation[]>([])
  const [selected, setSelected] = useState<WhatsAppConversation | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [sendingSessionId, setSendingSessionId] = useState<string | null>(null)
  const selectedId = selected?.sessionId
  const requestVersion = useRef(0)
  const load = useCallback(async (signal?: AbortSignal) => {
    const version = ++requestVersion.current
    try { const result = await fetchWhatsAppConversations(tenant, filter, signal); if (version !== requestVersion.current) return; setItems(result.conversations); setError(null) }
    catch (e) { if (version === requestVersion.current && !(e instanceof DOMException && e.name === 'AbortError')) setError(String(e)) }
  }, [tenant, filter])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const controller = new AbortController()
    let cancelled = false
    const tick = async (): Promise<void> => { if (!document.hidden && !cancelled) await load(controller.signal); if (!cancelled) timer = setTimeout(() => void tick(), 12_000) }
    timer = setTimeout(() => void tick(), 12_000)
    const onVisibility = (): void => { if (!document.hidden) void load(controller.signal) }
    document.addEventListener('visibilitychange', onVisibility)
    return () => { cancelled = true; controller.abort(); if (timer) clearTimeout(timer); document.removeEventListener('visibilitychange', onVisibility) }
  }, [load])
  useEffect(() => { if (!selectedId) return; let cancelled = false; const controller = new AbortController(); void fetchWhatsAppConversation(tenant, selectedId, controller.signal).then((conversation) => { if (!cancelled) setSelected(conversation) }).catch((e: unknown) => { if (!cancelled && !(e instanceof DOMException && e.name === 'AbortError')) setError(String(e)) }); return () => { cancelled = true; controller.abort() } }, [tenant, selectedId])
  async function refreshSelected(): Promise<void> { if (selectedId) setSelected(await fetchWhatsAppConversation(tenant, selectedId)) }
  async function action(fn: () => Promise<void>): Promise<void> { try { await fn(); await load(); await refreshSelected() } catch (e) { setError(String(e)) } }
  async function send(): Promise<void> {
    if (!selectedId || sendingSessionId) return
    const body = (drafts[selectedId] ?? '').trim(); if (!body) return
    setSendingSessionId(selectedId)
    try { await sendWhatsAppHumanMessage(tenant, selectedId, body, newId()); setDrafts((current) => ({ ...current, [selectedId]: '' })); await refreshSelected() }
    catch (e) { setError(String(e)); await refreshSelected().catch(() => undefined) }
    finally { setSendingSessionId(null) }
  }
  const waitingCount = items.filter((item) => item.handoffStatus === 'waiting_human').length
  return <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-4">
    <section className="border rounded-lg bg-white p-3 space-y-2">
      <div className="flex flex-wrap gap-1">{([undefined, 'waiting_human', 'human_active', 'bot'] as const).map((value) => <Button key={value ?? 'all'} size="xs" variant={filter === value ? 'default' : 'outline'} onClick={() => setFilter(value)}>{value ? labels[value] : 'Todos'}{value === 'waiting_human' ? ` (${waitingCount})` : ''}</Button>)}</div>
      {items.map((item) => <button key={item.sessionId} disabled={Boolean(sendingSessionId)} className="w-full text-left border-b p-2 hover:bg-gray-50 disabled:opacity-60" onClick={() => { if (!sendingSessionId) setSelected(item) }}><div className="flex justify-between"><span className="font-medium">{item.handoffSummary?.collectedData?.patientName ?? item.phone}</span><Badge>{labels[item.handoffStatus]}</Badge></div><p className="text-xs text-gray-500 truncate">{item.lastMessage?.content ?? 'Sem mensagens'}</p></button>)}
      {items.length === 0 && <p className="text-sm text-gray-500 p-3">Nenhum atendimento WhatsApp.</p>}
    </section>
    <section className="border rounded-lg bg-white p-4 min-h-[500px]">
      {error && <p className="text-sm text-red-600 mb-3">{error}</p>}
      {!selected ? <p className="text-sm text-gray-500">Seleccione uma conversa.</p> : <>
        <div className="flex items-center justify-between border-b pb-3"><div><h2 className="font-semibold">{selected.handoffSummary?.collectedData?.patientName ?? selected.phone}</h2><p className="text-xs text-gray-500">{labels[selected.handoffStatus]}{selected.handoffPausedUntil ? ` · até ${new Date(selected.handoffPausedUntil).toLocaleString()}` : ''}</p></div><div className="flex gap-2">{selected.handoffStatus !== 'human_active' ? <Button size="sm" onClick={() => void action(() => claimWhatsAppConversation(tenant, selected.sessionId))}>Assumir atendimento</Button> : <Button size="sm" variant="outline" onClick={() => void action(() => resumeWhatsAppBot(tenant, selected.sessionId))}>Encerrar e devolver ao assistente</Button>}</div></div>
        <div className="grid sm:grid-cols-3 gap-2 py-3 text-sm"><div><b>Intenção:</b> {selected.handoffSummary?.intent ?? '—'}</div><div><b>Dados:</b> {Object.entries(selected.handoffSummary?.collectedData ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ') || '—'}</div><div><b>Motivo:</b> {selected.handoffSummary?.transferReason ?? '—'}</div></div>
        <div className="space-y-2 max-h-[420px] overflow-y-auto border-y py-3">{(selected.messages ?? []).map((message, index) => <div key={`${message.createdAt ?? ''}-${index}`} className={`rounded p-2 text-sm ${message.senderType === 'patient' ? 'bg-gray-100' : message.senderType === 'human' ? 'bg-blue-50 ml-6' : 'bg-green-50 ml-6'}`}><div className="text-xs text-gray-500">{message.senderType === 'human' ? 'Recepção' : message.senderType === 'patient' ? 'Paciente' : 'Assistente'}{message.deliveryStatus === 'failed' ? ' · Falha no envio' : message.deliveryStatus === 'pending' ? ' · A enviar' : message.deliveryStatus === 'delivery_unknown' ? ' · Entrega não confirmada' : ''}{message.audioTranscribed ? ' · Áudio transcrito' : ''}</div><p className="whitespace-pre-wrap">{message.content}</p></div>)}</div>
        {selected.handoffStatus === 'human_active' && <div className="flex gap-2 pt-3"><textarea className="min-h-20 flex-1 rounded-md border p-2 text-sm" value={drafts[selected.sessionId] ?? ''} maxLength={16000} placeholder="Mensagem para o paciente" disabled={sendingSessionId === selected.sessionId} onChange={(e) => setDrafts((current) => ({ ...current, [selected.sessionId]: e.target.value }))} /><Button disabled={!((drafts[selected.sessionId] ?? '').trim()) || Boolean(sendingSessionId)} onClick={() => void send()}>{sendingSessionId ? 'A enviar…' : 'Enviar'}</Button></div>}
      </>}
    </section>
  </div>
}
