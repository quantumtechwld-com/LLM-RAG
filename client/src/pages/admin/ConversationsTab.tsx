import { useCallback, useEffect, useState } from 'react'
import { Badge } from '@components/ui/badge'
import { Button } from '@components/ui/button'
import {
  claimWhatsAppConversation, fetchWhatsAppConversation, fetchWhatsAppConversations,
  resumeWhatsAppBot, sendWhatsAppHumanMessage, type WhatsAppConversation, type WhatsAppHandoffStatus,
} from '@api/admin'

const labels: Record<WhatsAppHandoffStatus, string> = { bot: 'Bot', waiting_human: 'Aguardando humano', human_active: 'Humano ativo' }

export function ConversationsTab({ tenant }: Readonly<{ tenant: string }>): JSX.Element {
  const [filter, setFilter] = useState<WhatsAppHandoffStatus | undefined>()
  const [items, setItems] = useState<WhatsAppConversation[]>([])
  const [selected, setSelected] = useState<WhatsAppConversation | null>(null)
  const [body, setBody] = useState('')
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    try { setItems((await fetchWhatsAppConversations(tenant, filter)).conversations); setError(null) }
    catch (e) { setError(String(e)) }
  }, [tenant, filter])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    const sessionId = selected?.sessionId
    if (!sessionId) return
    void fetchWhatsAppConversation(tenant, sessionId).then(setSelected).catch((e: unknown) => setError(String(e)))
  }, [tenant, selected?.sessionId])
  async function action(fn: () => Promise<void>): Promise<void> {
    try {
      await fn()
      await load()
      if (selected) setSelected(await fetchWhatsAppConversation(tenant, selected.sessionId))
    } catch (e) { setError(String(e)) }
  }
  return <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-4">
    <section className="border rounded-lg bg-white p-3 space-y-2">
      <div className="flex flex-wrap gap-1">{([undefined, 'waiting_human', 'human_active', 'bot'] as const).map((value) => <Button key={value ?? 'all'} size="xs" variant={filter === value ? 'default' : 'outline'} onClick={() => setFilter(value)}>{value ? labels[value] : 'Todos'}</Button>)}</div>
      {items.map((item) => <button key={item.sessionId} className="w-full text-left border-b p-2 hover:bg-gray-50" onClick={() => setSelected(item)}><div className="flex justify-between"><span className="font-medium">{item.phone}</span><Badge>{labels[item.handoffStatus]}</Badge></div><p className="text-xs text-gray-500 truncate">{item.lastMessage?.content ?? 'Sem mensagens'}</p></button>)}
      {items.length === 0 && <p className="text-sm text-gray-500 p-3">Nenhum atendimento WhatsApp.</p>}
    </section>
    <section className="border rounded-lg bg-white p-4 min-h-[500px]">
      {error && <p className="text-sm text-red-600 mb-3">{error}</p>}
      {!selected ? <p className="text-sm text-gray-500">Seleccione uma conversa.</p> : <>
        <div className="flex items-center justify-between border-b pb-3"><div><h2 className="font-semibold">{selected.phone}</h2><p className="text-xs text-gray-500">{labels[selected.handoffStatus]}{selected.handoffPausedUntil ? ` · TTL ${new Date(selected.handoffPausedUntil).toLocaleString()}` : ''}</p></div><div className="flex gap-2">{selected.handoffStatus !== 'human_active' ? <Button size="sm" onClick={() => void action(() => claimWhatsAppConversation(tenant, selected.sessionId))}>Assumir atendimento</Button> : <Button size="sm" variant="outline" onClick={() => void action(() => resumeWhatsAppBot(tenant, selected.sessionId))}>Retomar Bot</Button>}</div></div>
        <div className="grid sm:grid-cols-3 gap-2 py-3 text-sm"><div><b>Intenção:</b> {selected.handoffSummary?.intent ?? '—'}</div><div><b>Dados:</b> {Object.entries(selected.handoffSummary?.collectedData ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ') || '—'}</div><div><b>Motivo:</b> {selected.handoffSummary?.transferReason ?? '—'}</div></div>
        <div className="space-y-2 max-h-[420px] overflow-y-auto border-y py-3">{(selected.messages ?? []).map((message, index) => <div key={`${message.createdAt ?? ''}-${index}`} className={`rounded p-2 text-sm ${message.senderType === 'patient' ? 'bg-gray-100' : message.senderType === 'human' ? 'bg-blue-50 ml-6' : 'bg-green-50 ml-6'}`}><div className="text-xs text-gray-500">{message.senderType === 'human' ? 'Recepção' : message.senderType === 'patient' ? 'Paciente' : 'Bot'}{message.audioTranscribed ? ' · Áudio transcrito' : ''}</div><p className="whitespace-pre-wrap">{message.content}</p></div>)}</div>
        {selected.handoffStatus === 'human_active' && <div className="flex gap-2 pt-3"><textarea className="min-h-20 flex-1 rounded-md border p-2 text-sm" value={body} maxLength={16000} placeholder="Mensagem para o paciente" onChange={(e) => setBody(e.target.value)} /><Button disabled={!body.trim()} onClick={() => void action(async () => { await sendWhatsAppHumanMessage(tenant, selected.sessionId, body); setBody('') })}>Enviar</Button></div>}
      </>}
    </section>
  </div>
}
