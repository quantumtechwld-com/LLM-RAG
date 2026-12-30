import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./http', () => ({ apiFetch: vi.fn() }))

import {
  BookingProposalError,
  confirmBookingProposal,
  getPaymentStatus,
  invalidateBookingProposal,
  selectScheduleOption,
  streamMessage,
} from './chat'
import { apiFetch } from './http'
import { getSafeCheckoutHref } from '@lib/checkout'

const mockedApiFetch = vi.mocked(apiFetch)
const tenant = 'tenant-fixture'
const proposalId = 'proposal-fixture'
const sessionId = 'session-fixture'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('booking proposal API', () => {
  it('parses the safe payment status response and sends no-store', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 'paid',
          appointment: { date: '2026-12-24', time: '10:30', professional: 'Dra. Teste' },
        }),
        { status: 200 },
      ),
    )

    await expect(getPaymentStatus(tenant, 'appointment-1', sessionId)).resolves.toEqual({
      status: 'paid',
      appointment: { date: '2026-12-24', time: '10:30', professional: 'Dra. Teste' },
    })
    expect(mockedApiFetch).toHaveBeenCalledWith(
      tenant,
      `/api/payments/${tenant}/status/appointment-1?sessionId=${sessionId}`,
      'chat',
      expect.objectContaining({ cache: 'no-store' }),
    )
  })

  it('rejects empty or non-JSON payment status responses safely', async () => {
    mockedApiFetch.mockResolvedValue(new Response('', { status: 503 }))
    await expect(getPaymentStatus(tenant, 'appointment-1', sessionId)).rejects.toThrow(
      'Payment status unavailable',
    )
  })

  it('confirms the exact proposal using the current chat session', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response(JSON.stringify({ confirmado: true }), { status: 200 }),
    )

    await confirmBookingProposal(tenant, proposalId, sessionId)

    expect(mockedApiFetch).toHaveBeenCalledWith(
      tenant,
      `/api/chat/${tenant}/booking-proposals/${proposalId}/confirm`,
      'chat',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ sessionId }),
      }),
    )
  })

  it('does not announce a pending-payment prebooking as a confirmed appointment', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          confirmado: true,
          status: 'pending_payment',
          consultaId: 'appointment-123',
          checkoutUrl: 'https://app.example.test/payments/tenant-fixture/checkout/ABCDEFG',
          instructions: 'Complete payment to confirm.',
          expiryMinutes: 20,
        }),
        { status: 200 },
      ),
    )

    await expect(confirmBookingProposal(tenant, proposalId, sessionId)).resolves.toEqual({
      status: 'pending_payment',
      consultaId: 'appointment-123',
      checkoutUrl: 'https://app.example.test/payments/tenant-fixture/checkout/ABCDEFG',
      instructions: 'Complete payment to confirm.',
      expiryMinutes: 20,
    })
  })

  it('invalidates before resuming the conversation and includes the change reason', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response(JSON.stringify({ invalidada: true }), { status: 200 }),
    )

    await invalidateBookingProposal(tenant, proposalId, sessionId)

    expect(mockedApiFetch).toHaveBeenCalledWith(
      tenant,
      `/api/chat/${tenant}/booking-proposals/${proposalId}/invalidate`,
      'chat',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ sessionId, motivo: 'alterar' }),
      }),
    )
  })

  it('classifies expired responses and refuses an unsuccessful invalidation', async () => {
    mockedApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: 'PROPOSAL_EXPIRED' } }), { status: 410 }),
    )
    await expect(confirmBookingProposal(tenant, proposalId, sessionId)).rejects.toMatchObject({
      kind: 'expired',
    } satisfies Partial<BookingProposalError>)

    mockedApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ invalidada: false }), { status: 200 }),
    )
    await expect(invalidateBookingProposal(tenant, proposalId, sessionId)).rejects.toMatchObject({
      kind: 'generic',
    })
  })

  describe('checkout URL validation', () => {
    it('accepts the app checkout route and normalizes its relative form', () => {
      expect(
        getSafeCheckoutHref(
          'https://app.example.test/payments/tenant-fixture/checkout/ABCDEFG',
          tenant,
          'https://app.example.test',
        ),
      ).toBe('https://app.example.test/payments/tenant-fixture/checkout/ABCDEFG')
      expect(
        getSafeCheckoutHref(
          '/payments/tenant-fixture/checkout/ABCDEFG',
          tenant,
          'https://app.example.test',
        ),
      ).toBe('https://app.example.test/payments/tenant-fixture/checkout/ABCDEFG')
    })

    it.each([
      'https://attacker.example/payments/tenant-fixture/checkout/ABCDEFG',
      'javascript:alert(1)',
      'http://app.example.test/payments/tenant-fixture/checkout/ABCDEFG',
      '/payments/another-tenant/checkout/ABCDEFG',
      '/payments/tenant-fixture/checkout/ABCDEFG?redirect=https://attacker.example',
      '//attacker.example/payments/tenant-fixture/checkout/ABCDEFG',
    ])('rejects unsafe checkout URL %s', (url) => {
      expect(getSafeCheckoutHref(url, tenant, 'https://app.example.test')).toBeNull()
    })

    it('allows HTTP only for same-origin loopback development', () => {
      expect(
        getSafeCheckoutHref(
          'http://localhost:5173/payments/tenant-fixture/checkout/ABCDEFG',
          tenant,
          'http://localhost:5173',
        ),
      ).toBe('http://localhost:5173/payments/tenant-fixture/checkout/ABCDEFG')
    })
  })

  it('does not mistake an unrelated conflict for an unavailable time slot', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response(
        JSON.stringify({ error: { code: 'PROPOSAL_CONFIRMATION_IN_PROGRESS' } }),
        { status: 409 },
      ),
    )

    await expect(confirmBookingProposal(tenant, proposalId, sessionId)).rejects.toMatchObject({
      kind: 'generic',
    })
  })

  it('parses the structured proposal from an SSE event', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response(
        [
          `data: ${JSON.stringify({
            delta: 'Proposta disponível.',
            done: false,
            proposta: {
              id: proposalId,
              resumo: {
                servico: 'Consulta',
                profissional: 'Dra. Ana',
                data: '2027-01-11',
                hora: '09:00',
                especialidade: 'Cardiologia',
                unidade: 'Unidade Central',
                morada: 'Rua Teste, 1',
              },
              expiresAt: '2027-01-10T10:00:00.000Z',
            },
          })}`,
          'data: {"delta":"","done":true}',
          '',
        ].join('\n\n'),
        {
          status: 200,
          headers: {
            'content-type': 'text/event-stream',
            'x-session-id': sessionId,
          },
        },
      ),
    )

    const result = await streamMessage(
      tenant,
      { role: 'user', content: 'Marcar consulta' },
      undefined,
      true,
    )
    const chunks = []
    for await (const chunk of result.stream) chunks.push(chunk)

    expect(result.sessionId).toBe(sessionId)
    const requestBody = mockedApiFetch.mock.calls[0]?.[3]?.body
    expect(typeof requestBody).toBe('string')
    if (typeof requestBody === 'string') {
      expect(JSON.parse(requestBody)).toMatchObject({ consentGiven: true, clientCapabilities: ['options'] })
    }
    expect(chunks[0]?.proposta).toEqual({
      id: proposalId,
      resumo: {
        servico: 'Consulta',
        profissional: 'Dra. Ana',
        data: '2027-01-11',
        hora: '09:00',
        especialidade: 'Cardiologia',
        unidade: 'Unidade Central',
        morada: 'Rua Teste, 1',
      },
      expiresAt: '2027-01-10T10:00:00.000Z',
    })
  })

  it('posts a schedule option to its dedicated endpoint and parses selectable options', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response(
        [
          `data: ${JSON.stringify({
            delta: 'Escolha um horário.',
            done: false,
            opcoes: {
              tipo: 'horario',
              data: '2026-12-24',
              grupos: [{ periodo: 'manha', itens: [{ rotulo: '10:00', valor: '10:00' }] }],
            },
          })}`,
          'data: {"delta":"","done":true}',
          '',
        ].join('\n\n'),
        { status: 200, headers: { 'content-type': 'text/event-stream', 'x-session-id': sessionId } },
      ),
    )

    const result = await selectScheduleOption(tenant, sessionId, {
      tipo: 'selecionar_horario',
      data: '2026-12-24',
      hora: '10:00',
      scheduleOfferId: 'offer-123',
    })
    const chunks = []
    for await (const chunk of result.stream) chunks.push(chunk)

    expect(mockedApiFetch).toHaveBeenCalledWith(
      tenant,
      `/api/chat/${tenant}/options/select`,
      'chat',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({
        sessionId,
        tipo: 'selecionar_horario',
        data: '2026-12-24',
        hora: '10:00',
        scheduleOfferId: 'offer-123',
      }) }),
    )
    expect(chunks[0]?.opcoes?.grupos[0]?.itens[0]?.valor).toBe('10:00')
  })
})
