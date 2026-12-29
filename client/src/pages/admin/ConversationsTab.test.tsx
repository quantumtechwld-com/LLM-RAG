import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ConversationsTab } from './ConversationsTab'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  detail: vi.fn(),
  claim: vi.fn(),
  resume: vi.fn(),
  send: vi.fn(),
}))

vi.mock('@api/admin', () => ({
  fetchWhatsAppConversations: mocks.list,
  fetchWhatsAppConversation: mocks.detail,
  claimWhatsAppConversation: mocks.claim,
  resumeWhatsAppBot: mocks.resume,
  sendWhatsAppHumanMessage: mocks.send,
}))

const waiting = {
  sessionId: 'session-1',
  phone: '+351900000001',
  handoffStatus: 'waiting_human' as const,
  messages: [{ role: 'user' as const, content: 'Preciso de ajuda', senderType: 'patient' as const }],
}

const active = { ...waiting, handoffStatus: 'human_active' as const, messages: waiting.messages }

beforeEach(() => {
  mocks.list.mockResolvedValue({ conversations: [waiting], total: 1 })
  mocks.detail.mockResolvedValue(waiting)
  mocks.claim.mockResolvedValue(undefined)
  mocks.resume.mockResolvedValue(undefined)
  mocks.send.mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('ConversationsTab operacional', () => {
  it('faz polling a cada 12s, pausa em document.hidden e limpa o timer no unmount', async () => {
    vi.useFakeTimers()
    const { unmount } = render(<ConversationsTab tenant="cmp" />)
    await act(async () => {})
    expect(mocks.list).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(12_000) })
    expect(mocks.list).toHaveBeenCalledTimes(2)
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    await act(async () => { vi.advanceTimersByTime(24_000) })
    expect(mocks.list).toHaveBeenCalledTimes(2)
    unmount()
    await act(async () => { vi.advanceTimersByTime(24_000) })
    expect(mocks.list).toHaveBeenCalledTimes(2)
  })

  it('mostra o contador, isola o rascunho e protege o envio contra clique duplo', async () => {
    mocks.detail.mockResolvedValue(active)
    const { rerender } = render(<ConversationsTab tenant="cmp" />)
    await act(async () => {})
    expect(screen.getByRole('button', { name: /A aguardar atendimento \(1\)/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /\+351900000001/ }))
    await act(async () => {})
    rerender(<ConversationsTab tenant="cmp" />)
    const textarea = await screen.findByPlaceholderText('Mensagem para o paciente')
    fireEvent.change(textarea, { target: { value: 'Resposta da recepção' } })
    mocks.send.mockReturnValue(new Promise<void>(() => undefined))
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await act(async () => {})
    expect((screen.getByRole('button', { name: 'A enviar…' }) as HTMLButtonElement).disabled).toBe(true)
    expect(mocks.send).toHaveBeenCalledTimes(1)
    expect(mocks.send.mock.calls[0]?.[2]).toBe('Resposta da recepção')
    expect(typeof mocks.send.mock.calls[0]?.[3]).toBe('string')
  })

  it('renderiza entrega pendente, falhada e não confirmada', async () => {
    mocks.detail.mockResolvedValue({
      ...active,
      messages: [
        { role: 'assistant', content: 'A enviar', senderType: 'human', deliveryStatus: 'pending' },
        { role: 'assistant', content: 'Falhou', senderType: 'human', deliveryStatus: 'failed' },
        { role: 'assistant', content: 'Incerta', senderType: 'human', deliveryStatus: 'delivery_unknown' },
      ],
    })
    render(<ConversationsTab tenant="cmp" />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: /\+351900000001/ }))
    expect(await screen.findByText('Incerta')).toBeTruthy()
    expect(document.body.textContent).toContain('Falha no envio')
    expect(document.body.textContent).toContain('Entrega não confirmada')
  })
})
