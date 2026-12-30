import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ErrorCode } from '../src/core/errors'

const mockCreate = vi.hoisted(() => vi.fn())

vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: vi.fn() },
    chat: { completions: { create: mockCreate } },
  })),
}))

import { streamChat, toolResultCode } from '../src/services/llm.service'

const CONFIG = {
  slug: 'demo',
  persona: { name: 'Aria', systemPrompt: 'You are Aria.' },
  llm: { model: 'gpt-4o-mini', temperature: 0.7, maxTokens: 1024 },
  rag: { topK: 5, namespace: 'demo' },
  ui: { logo: '', primaryColor: '#000', placeholder: '', displayName: 'Demo' },
}

const MESSAGES = [{ role: 'user' as const, content: 'Olá!' }]

type ChatChunk = {
  delta: string
  done: boolean
  opcoes?: { tipo?: string }
  proposta?: { resumo?: Record<string, string> }
}

async function collect(gen: AsyncGenerator<ChatChunk>) {
  const chunks: ChatChunk[] = []
  for await (const chunk of gen) chunks.push(chunk)
  return chunks
}

function makeStream(...contents: Array<string | null>) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const content of contents) {
        yield { choices: [{ delta: { content } }] }
      }
    },
  }
}

function makeToolCallStream(toolName: string, argumentsStr: string) {
  return {
    async *[Symbol.asyncIterator]() {
      yield {
        choices: [
          { delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: toolName, arguments: argumentsStr } }] }, finish_reason: null },
        ],
      }
      yield { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
    },
  }
}

beforeEach(() => { mockCreate.mockReset() })

describe('streamChat', () => {
  it('uses one deterministic text when clickable schedule options are emitted', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('buscar_disponibilidade', JSON.stringify({
      unitId: 'unit-canonical',
      specialtyId: 'specialty-canonical',
      professionalId: 'professional-canonical',
      serviceId: 'service-canonical',
      data: '2027-01-04',
    })))
    mockCreate.mockResolvedValueOnce(makeStream('09:00, 11:00, 14:00 e 16:00', null))
    const config = {
      ...CONFIG,
      agent: { enabled: true, clickableOptions: true, bookingOrchestratorEnabled: false },
    }
    const tool = {
      name: 'agenda',
      functions: [{ name: 'buscar_disponibilidade', description: 'Busca horários', parameters: {} }],
      handler: async () => ({ data: '2027-01-04', horarios: [{ horario: '09:00' }, { horario: '11:00' }] }),
    }

    const result = await streamChat(
      MESSAGES,
      '',
      config,
      [tool],
      undefined,
      'pt',
      undefined,
      'web',
      undefined,
      undefined,
      undefined,
      ['options'],
    )
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const content = chunks.filter((chunk) => !chunk.done).map((chunk) => chunk.delta).join(' ')
    expect(content).toContain('horários disponíveis')
    expect(content).not.toContain('09:00, 11:00, 14:00 e 16:00')
    expect(chunks.some((chunk) => chunk.opcoes?.tipo === 'horario')).toBe(true)
  })

  it('passes the SSE abort signal to the OpenAI request', async () => {
    mockCreate.mockResolvedValueOnce(makeStream(null))
    const controller = new AbortController()

    const result = await streamChat(MESSAGES, '', CONFIG, undefined, undefined, undefined, undefined, undefined, controller.signal)

    expect(result.ok).toBe(true)
    expect(mockCreate.mock.calls[0]?.[1]).toEqual({ signal: controller.signal })
  })

  it('stops before executing a tool when the signal is already aborted', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('buscar_agenda', '{}'))
    const controller = new AbortController()
    const handler = vi.fn().mockResolvedValue({ ok: true })
    const tool = {
      name: 'agenda',
      functions: [{ name: 'buscar_agenda', description: 'Busca a agenda', parameters: {} }],
      handler,
    }

    const result = await streamChat(MESSAGES, '', CONFIG, [tool], undefined, undefined, undefined, undefined, controller.signal)
    if (!result.ok) throw new Error('expected ok result')
    controller.abort()
    await collect(result.value)

    expect(handler).not.toHaveBeenCalled()
    expect(mockCreate).toHaveBeenCalledTimes(1)
  })

  it('does not start a second OpenAI round after a running tool observes abort', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('buscar_agenda', '{}'))
    const controller = new AbortController()
    let release!: () => void
    const toolFinished = new Promise<void>((resolve) => { release = resolve })
    const handler = vi.fn(async () => {
      await toolFinished
      return { ok: true }
    })
    const tool = {
      name: 'agenda',
      functions: [{ name: 'buscar_agenda', description: 'Busca a agenda', parameters: {} }],
      handler,
    }

    const result = await streamChat(MESSAGES, '', CONFIG, [tool], undefined, undefined, undefined, undefined, controller.signal)
    if (!result.ok) throw new Error('expected ok result')
    const collecting = collect(result.value)
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce())
    controller.abort()
    release()
    await collecting

    expect(mockCreate).toHaveBeenCalledTimes(1)
  })

  it('interrupts retry backoff after abort without starting another OpenAI attempt', async () => {
    mockCreate.mockRejectedValue(new Error('temporary failure'))
    const controller = new AbortController()
    const request = streamChat(MESSAGES, '', CONFIG, undefined, undefined, undefined, undefined, undefined, controller.signal)
    await new Promise((resolve) => setTimeout(resolve, 10))
    controller.abort()
    const result = await request

    expect(result.ok).toBe(false)
    expect(mockCreate).toHaveBeenCalledTimes(1)
  })

  it('returns Ok with a generator on success', async () => {
    mockCreate.mockResolvedValueOnce(makeStream('Olá', ' mundo', null))

    const result = await streamChat(MESSAGES, '', CONFIG)

    expect(result.ok).toBe(true)
  })

  it('generator yields content chunks and final done chunk', async () => {
    mockCreate.mockResolvedValueOnce(makeStream('Olá', ' mundo', null))

    const result = await streamChat(MESSAGES, '', CONFIG)
    if (!result.ok) return

    const chunks = await collect(result.value)

    expect(chunks).toEqual([
      { delta: 'Olá', done: false },
      { delta: ' mundo', done: false },
      { delta: '', done: true },
    ])
  })

  it('streams Markdown links containing square brackets without duplicating them', async () => {
    mockCreate.mockResolvedValueOnce(makeStream('[Site](https://example.com)', null))

    const result = await streamChat(MESSAGES, '', CONFIG)
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)

    expect(chunks.filter((chunk) => !chunk.done).map((chunk) => chunk.delta).join('')).toBe(
      '[Site](https://example.com)',
    )
  })

  it('classifies a successful availability result as OK', () => {
    expect(toolResultCode({ horarios: [{ horario: '10:00' }] })).toBe('OK')
  })

  it('streams citation brackets without duplicating them for a tenant without reservation tools', async () => {
    mockCreate.mockResolvedValueOnce(makeStream('Resposta baseada na fonte [1].', null))

    const result = await streamChat(MESSAGES, '', CONFIG)
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)

    expect(chunks.filter((chunk) => !chunk.done).map((chunk) => chunk.delta).join('')).toBe(
      'Resposta baseada na fonte [1].',
    )
  })

  it('injects RAG context into system prompt', async () => {
    mockCreate.mockResolvedValueOnce(makeStream(null))

    await streamChat(MESSAGES, 'Contexto do documento.', CONFIG)

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const calledWith = mockCreate.mock.calls[0]?.[0]
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(calledWith?.messages?.[0]?.role).toBe('system')
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(calledWith?.messages?.[0]?.content).toContain('You are Aria.')
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(calledWith?.messages?.[0]?.content).toContain('Contexto do documento.')
  })

  it('uses system prompt alone when context is empty', async () => {
    mockCreate.mockResolvedValueOnce(makeStream(null))

    await streamChat(MESSAGES, '', CONFIG)

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
    const systemContent = mockCreate.mock.calls[0]?.[0]?.messages?.[0]?.content
    expect(systemContent).toContain('You are Aria.')
  })

  it('passes model, temperature and max_tokens from tenant config', async () => {
    mockCreate.mockResolvedValueOnce(makeStream(null))

    await streamChat(MESSAGES, '', CONFIG)

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const calledWith = mockCreate.mock.calls[0]?.[0]
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(calledWith?.model).toBe('gpt-4o-mini')
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(calledWith?.temperature).toBe(0.7)
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(calledWith?.max_tokens).toBe(1024)
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(calledWith?.stream).toBe(true)
  })

  it('returns Err LLM_FAILED when OpenAI throws', async () => {
    mockCreate.mockRejectedValue(new Error('invalid api key'))

    const result = await streamChat(MESSAGES, '', CONFIG)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe(ErrorCode.LLM_FAILED)
    expect(result.error.message).toContain('invalid api key')
  })

  it('skips null/undefined content chunks from the stream', async () => {
    mockCreate.mockResolvedValueOnce(makeStream(null, 'texto', null))

    const result = await streamChat(MESSAGES, '', CONFIG)
    if (!result.ok) return

    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toEqual([{ delta: 'texto', done: false }])
  })

  it('passes tools to OpenAI when provided', async () => {
    mockCreate.mockResolvedValueOnce(makeStream(null))

    const tool = {
      name: 'agenda',
      functions: [{ name: 'buscar_agenda', description: 'Busca a agenda', parameters: {} }],
      handler: async () => ({}),
    }

    await streamChat(MESSAGES, '', CONFIG, [tool])

    const calledWith = mockCreate.mock.calls[0]?.[0] as { tools?: unknown[] }
    expect(calledWith.tools).toBeDefined()
    expect(Array.isArray(calledWith.tools)).toBe(true)
    expect(calledWith.tools).toHaveLength(1)
  })

  it('does not include tools key when no tools provided', async () => {
    mockCreate.mockResolvedValueOnce(makeStream(null))

    await streamChat(MESSAGES, '', CONFIG)

    const calledWith = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>
    expect(calledWith['tools']).toBeUndefined()
  })

  it('yields a fallback message when the recursive tool-call request fails after all retries', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('buscar_agenda', '{}'))
    mockCreate.mockRejectedValue(new Error('boom'))

    const tool = {
      name: 'agenda',
      functions: [{ name: 'buscar_agenda', description: 'Busca a agenda', parameters: {} }],
      handler: async () => ({ ok: true }),
    }

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')

    const chunks = await collect(result.value)

    expect(chunks.some((c) => !c.done && c.delta.includes('instabilidade'))).toBe(true)
    expect(chunks[chunks.length - 1]).toEqual({ delta: '', done: true })
  })
})

describe('streamChat — booking confirmation cannot be hallucinated (BUG-FIX 2026-07-24)', () => {
  const reservationTool = (handler: () => Promise<unknown>) => ({
    name: 'agenda',
    functions: [{ name: 'reservar_consulta', description: 'Reserva uma consulta', parameters: {} }],
    handler,
  })

  it('always uses the tool\'s own deterministic mensagem on success, even if the LLM writes a different confirmation text', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('A sua consulta foi marcada com sucesso, parabéns!', null))

    const tool = reservationTool(async () => ({
      sucesso: true,
      consultaId: 'appt-real-123',
      mensagem: 'Consulta confirmada! ID: appt-real-123 | Paciente: Ana | Data: 2026-07-06 | Hora: 09:00',
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toEqual([
      { delta: 'Consulta confirmada! ID: appt-real-123 | Paciente: Ana | Data: 2026-07-06 | Hora: 09:00', done: false },
    ])
  })

  it('forces the canonical journey identifiers and time into a strict reservation tool call', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Reserva processada.', null))
    const handler = vi.fn().mockResolvedValue({ error: 'Horário já reservado.' })
    const tool = reservationTool(handler)

    const result = await streamChat(
      MESSAGES,
      '',
      CONFIG,
      [tool],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'reservar_consulta',
      {
        unitId: 'unit-canonical',
        specialtyId: 'specialty-canonical',
        professionalId: 'professional-canonical',
        serviceId: 'service-canonical',
        data: '2026-12-24',
        hora: '10:00',
        paciente: 'Paciente Teste',
      },
    )
    if (!result.ok) throw new Error('expected ok result')
    await collect(result.value)

    expect(mockCreate.mock.calls[0]?.[0]?.tool_choice).toEqual({
      type: 'function',
      function: { name: 'reservar_consulta' },
    })
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({
      function: 'reservar_consulta',
      arguments: {
        unitId: 'unit-canonical',
        specialtyId: 'specialty-canonical',
        professionalId: 'professional-canonical',
        serviceId: 'service-canonical',
        data: '2026-12-24',
        hora: '10:00',
        paciente: 'Paciente Teste',
      },
    }))
  })

  it('replaces a hallucinated confirmation with the tool\'s real error when reservar_consulta fails', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Consulta confirmada! ID: 6a62473a9fbcd0ed388adfda', null))

    const tool = reservationTool(async () => ({
      error: 'Horário 09:00 em 2026-07-06 já está reservado.',
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toHaveLength(1)
    expect(contentChunks[0]?.delta).toContain('Não foi possível concluir a marcação')
    expect(contentChunks[0]?.delta).toContain('Horário 09:00 em 2026-07-06 já está reservado.')
    expect(contentChunks[0]?.delta).not.toContain('6a62473a9fbcd0ed388adfda')
  })

  it('leaves a correct failure explanation from the LLM untouched (no false-positive override)', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Peço desculpa, esse horário já não está disponível. Pode escolher outro?', null))

    const tool = reservationTool(async () => ({ error: 'Horário já reservado.' }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toEqual([
      { delta: 'Peço desculpa, esse horário já não está disponível. Pode escolher outro?', done: false },
    ])
  })

  it('passes LLM text unchanged when reservar_consulta was never called (guardrail requires attempted=true)', async () => {
    // BUG-FIX 2026-07-30: previously the guardrail fired even without a booking attempt,
    // causing false positives in unrelated flows (e.g. OTP verification, status checks).
    // After fix: guardrail only fires when bookingState.attempted === true.
    mockCreate.mockResolvedValueOnce(makeStream('Consulta confirmada! ID: 6a62473a9fbcd0ed388adfda', null))

    const tool = reservationTool(async () => ({ sucesso: true, consultaId: 'x', mensagem: 'x' }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    // LLM text passes through — no false positive guardrail
    expect(contentChunks).toHaveLength(1)
    expect(contentChunks[0]?.delta).toContain('6a62473a9fbcd0ed388adfda')
  })

  it('does not trigger guardrail in OTP/status-check context ("nao recebi" scenario)', async () => {
    // Regression: after payment, user asks "verifique o estado" → LLM starts OTP flow.
    // User says "nao recebi". LLM may include appointmentId or "confirmad" in context
    // but bookingState.attempted is false → must NOT return "Não foi possível confirmar".
    mockCreate.mockResolvedValueOnce(makeStream('Compreendo. Vou reenviar o código de verificação. Aguarde o SMS.', null))

    const tool = reservationTool(async () => ({ sucesso: true, consultaId: 'x', mensagem: 'x' }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks[0]?.delta).toContain('Vou reenviar')
    expect(contentChunks[0]?.delta).not.toContain('Não foi possível confirmar')
  })

  it('does not alter unrelated (non-booking) answers when the tenant has the reservation tool available', async () => {
    mockCreate.mockResolvedValueOnce(makeStream('O nosso horário de funcionamento é das 9h às 18h.', null))

    const tool = reservationTool(async () => ({ sucesso: true, consultaId: 'x', mensagem: 'x' }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toEqual([
      { delta: 'O nosso horário de funcionamento é das 9h às 18h.', done: false },
    ])
  })
})

describe('streamChat — booking confirmation respects detected conversation language (BUG-FIX 2026-07-24)', () => {
  const reservationTool = (handler: () => Promise<unknown>) => ({
    name: 'agenda',
    functions: [{ name: 'reservar_consulta', description: 'Reserva uma consulta', parameters: {} }],
    handler,
  })

  it('builds the confirmation in English when detectedLanguage is "en", using structured "detalhes" from the tool', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Consulta confirmada!', null))

    const tool = reservationTool(async () => ({
      sucesso: true,
      consultaId: 'appt-en-1',
      mensagem: 'Consulta confirmada! ID: appt-en-1 | Paciente: John | Data: 2026-07-06 | Hora: 09:00.',
      detalhes: { consultaId: 'appt-en-1', paciente: 'John', data: '2026-07-06', hora: '09:00' },
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool], undefined, 'en')
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toEqual([
      { delta: 'Appointment confirmed! ID: appt-en-1 | Patient: John | Date: 2026-07-06 | Time: 09:00.', done: false },
    ])
  })

  it('keeps the Portuguese confirmation when detectedLanguage is "pt" or omitted', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Consulta confirmada!', null))

    const tool = reservationTool(async () => ({
      sucesso: true,
      consultaId: 'appt-pt-1',
      mensagem: 'Consulta confirmada! ID: appt-pt-1 | Paciente: Ana | Data: 2026-07-06 | Hora: 09:00.',
      detalhes: { consultaId: 'appt-pt-1', paciente: 'Ana', data: '2026-07-06', hora: '09:00' },
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toEqual([
      { delta: 'Consulta confirmada! ID: appt-pt-1 | Paciente: Ana | Data: 2026-07-06 | Hora: 09:00.', done: false },
    ])
  })

  it('falls back to the raw tool "mensagem" (Portuguese) when "detalhes" is missing from the tool result', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Consulta confirmada!', null))

    const tool = reservationTool(async () => ({
      sucesso: true,
      consultaId: 'appt-legacy-1',
      mensagem: 'Consulta confirmada! ID: appt-legacy-1 | Paciente: Maria | Data: 2026-07-06 | Hora: 09:00.',
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool], undefined, 'en')
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toEqual([
      { delta: 'Consulta confirmada! ID: appt-legacy-1 | Paciente: Maria | Data: 2026-07-06 | Hora: 09:00.', done: false },
    ])
  })

  it('keeps the Portuguese confirmation when detectedLanguage is "other" (no dedicated template — tenant default)', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Consulta confirmada!', null))

    const tool = reservationTool(async () => ({
      sucesso: true,
      consultaId: 'appt-other-1',
      mensagem: 'Consulta confirmada! ID: appt-other-1 | Paciente: Léa | Data: 2026-07-06 | Hora: 09:00.',
      detalhes: { consultaId: 'appt-other-1', paciente: 'Léa', data: '2026-07-06', hora: '09:00' },
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool], undefined, 'other')
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toEqual([
      { delta: 'Consulta confirmada! ID: appt-other-1 | Paciente: Léa | Data: 2026-07-06 | Hora: 09:00.', done: false },
    ])
  })
})

describe('streamChat — booking confirmation preserves "aviso_consulta_existente"/"aviso_risco" (BUG-FIX 2026-07-24)', () => {
  const reservationTool = (handler: () => Promise<unknown>) => ({
    name: 'agenda',
    functions: [{ name: 'reservar_consulta', description: 'Reserva uma consulta', parameters: {} }],
    handler,
  })

  it('appends a Portuguese warning about the existing appointment(s) after the confirmation', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Consulta confirmada!', null))

    const tool = reservationTool(async () => ({
      sucesso: true,
      consultaId: 'appt-warn-1',
      mensagem: 'Consulta confirmada! ID: appt-warn-1 | Paciente: Ana | Data: 2026-07-06 | Hora: 09:00.',
      detalhes: { consultaId: 'appt-warn-1', paciente: 'Ana', data: '2026-07-06', hora: '09:00' },
      aviso_consulta_existente: { quantidade: 2, instrucao_assistente: 'x', consultas_anteriores: [] },
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toHaveLength(1)
    expect(contentChunks[0]?.delta).toContain('Consulta confirmada! ID: appt-warn-1')
    expect(contentChunks[0]?.delta).toContain('já tinha 2 consulta(s) agendada(s)')
  })

  it('appends an English warning about the existing appointment(s) when detectedLanguage is "en"', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Consulta confirmada!', null))

    const tool = reservationTool(async () => ({
      sucesso: true,
      consultaId: 'appt-warn-2',
      mensagem: 'Consulta confirmada! ID: appt-warn-2 | Paciente: John | Data: 2026-07-06 | Hora: 09:00.',
      detalhes: { consultaId: 'appt-warn-2', paciente: 'John', data: '2026-07-06', hora: '09:00' },
      aviso_consulta_existente: { quantidade: 1, instrucao_assistente: 'x', consultas_anteriores: [] },
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool], undefined, 'en')
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toHaveLength(1)
    expect(contentChunks[0]?.delta).toContain('Appointment confirmed! ID: appt-warn-2')
    expect(contentChunks[0]?.delta).toContain('you already had 1 appointment(s) scheduled')
  })

  it('appends a Portuguese high-no-show-risk warning (de-jargonized, no "no-show"/"falta" wording) after the confirmation', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Consulta confirmada!', null))

    const tool = reservationTool(async () => ({
      sucesso: true,
      consultaId: 'appt-risk-1',
      mensagem: 'Consulta confirmada! ID: appt-risk-1 | Paciente: Ana | Data: 2026-07-06 | Hora: 09:00.',
      detalhes: { consultaId: 'appt-risk-1', paciente: 'Ana', data: '2026-07-06', hora: '09:00' },
      aviso_risco: { nivel: 'Alto', score: 80, fatores: [], instrucao: 'x' },
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toHaveLength(1)
    expect(contentChunks[0]?.delta).toContain('Consulta confirmada! ID: appt-risk-1')
    expect(contentChunks[0]?.delta).toContain('Para garantir a sua consulta')
    expect(contentChunks[0]?.delta).toContain('usando o ID appt-risk-1')
    expect(contentChunks[0]?.delta.toLowerCase()).not.toContain('no-show')
    expect(contentChunks[0]?.delta.toLowerCase()).not.toContain('risco elevado de falta')
  })

  it('appends both warnings together when the tool returns aviso_consulta_existente AND aviso_risco', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Consulta confirmada!', null))

    const tool = reservationTool(async () => ({
      sucesso: true,
      consultaId: 'appt-both-1',
      mensagem: 'Consulta confirmada! ID: appt-both-1 | Paciente: Ana | Data: 2026-07-06 | Hora: 09:00.',
      detalhes: { consultaId: 'appt-both-1', paciente: 'Ana', data: '2026-07-06', hora: '09:00' },
      aviso_consulta_existente: { quantidade: 3, instrucao_assistente: 'x', consultas_anteriores: [] },
      aviso_risco: { nivel: 'Alto', score: 90, fatores: [], instrucao: 'x' },
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toHaveLength(1)
    expect(contentChunks[0]?.delta).toContain('já tinha 3 consulta(s) agendada(s)')
    expect(contentChunks[0]?.delta).toContain('Para garantir a sua consulta')
  })

  it('does not append any warning when the tool returns neither aviso_consulta_existente nor aviso_risco', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Consulta confirmada!', null))

    const tool = reservationTool(async () => ({
      sucesso: true,
      consultaId: 'appt-clean-1',
      mensagem: 'Consulta confirmada! ID: appt-clean-1 | Paciente: Ana | Data: 2026-07-06 | Hora: 09:00.',
      detalhes: { consultaId: 'appt-clean-1', paciente: 'Ana', data: '2026-07-06', hora: '09:00' },
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks).toEqual([
      { delta: 'Consulta confirmada! ID: appt-clean-1 | Paciente: Ana | Data: 2026-07-06 | Hora: 09:00.', done: false },
    ])
  })

  it('builds the deterministic confirmation with specialty, unit and address from the tool', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Consulta confirmada!', null))

    const tool = reservationTool(async () => ({
      sucesso: true,
      consultaId: 'appt-address-1',
      mensagem: 'ignored by the deterministic formatter',
      detalhes: {
        consultaId: 'appt-address-1',
        paciente: 'Ana',
        data: '2026-07-06',
        hora: '09:00',
        especialidade: 'Cardiologia',
        unidade: 'Unidade Central',
        morada: 'Avenida da República, 45 — Lisboa',
      },
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const contentChunks = chunks.filter((c) => !c.done)

    expect(contentChunks[0]?.delta).toContain('Especialidade: Cardiologia')
    expect(contentChunks[0]?.delta).toContain('Unidade: Unidade Central')
    expect(contentChunks[0]?.delta).toContain('Morada: Avenida da República, 45 — Lisboa')
  })

  it('returns the exact safe message when the model emits a template marker without a proposal', async () => {
    mockCreate.mockResolvedValueOnce(
      makeStream('Especialidade: [Especialidade do Dr. Ricardo Oli]', null),
    )

    const result = await streamChat(MESSAGES, '', CONFIG)
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)

    expect(chunks.filter((c) => !c.done)).toEqual([
      { delta: 'Não há uma marcação pendente de confirmação. Pode indicar o horário que prefere?', done: false },
    ])
  })

  it('does not emit a proposal failure when no reservation attempt occurred', async () => {
    mockCreate.mockResolvedValueOnce(makeStream('Para confirmar a marcação às 16:00, confirma a marcação?', null))

    const result = await streamChat(MESSAGES, '', CONFIG, [reservationTool(async () => ({ sucesso: false }))])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)

    expect(chunks.filter((c) => !c.done).map((c) => c.delta).join('')).toBe(
      'Ainda não há uma proposta real pendente. Indique a data e o horário que prefere para eu verificar a disponibilidade.',
    )
  })

  it('emits the complete deterministic proposal summary in the SSE payload', async () => {
    mockCreate.mockResolvedValueOnce(makeToolCallStream('reservar_consulta', '{}'))
    mockCreate.mockResolvedValueOnce(makeStream('Proposta criada.', null))

    const tool = reservationTool(async () => ({
      sucesso: true,
      propostaId: 'proposal-1',
      proposta: {
        resumo: {
          servico: 'Primeira consulta',
          profissional: 'Dr. Ricardo Oli',
          especialidade: 'Cardiologia',
          unidade: 'Unidade Central',
          morada: 'Avenida da República, 45 — Lisboa',
          data: '2026-07-06',
          hora: '09:00',
        },
        expiresAt: '2026-07-06T10:00:00.000Z',
      },
      mensagem: 'A proposta foi criada.',
    }))

    const result = await streamChat(MESSAGES, '', CONFIG, [tool])
    if (!result.ok) throw new Error('expected ok result')
    const chunks = await collect(result.value)
    const proposalChunk = chunks.find((chunk) => chunk.proposta)

    expect(proposalChunk?.proposta?.resumo).toMatchObject({
      especialidade: 'Cardiologia',
      unidade: 'Unidade Central',
      morada: 'Avenida da República, 45 — Lisboa',
    })
  })
})
