import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  combineWhatsAppTextAndTranscript,
  createTwilioAudioProcessor,
  validateAndTruncateWhatsAppTranscript,
} from '../src/services/whatsapp-audio.service'

const TWILIO_MEDIA_URL =
  'https://api.twilio.com/2010-04-01/Accounts/AC-test/Messages/MM-test/Media/ME-test'
const AUDIO_TYPES = ['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/webm']
const AUTHORIZATION = `Basic ${Buffer.from('AC-test:twilio-test-password').toString('base64')}`

function audioResponse(bytes = new Uint8Array([1, 2, 3])): Response {
  return new Response(bytes, { status: 200, headers: { 'content-type': 'application/octet-stream' } })
}

function createProcessor(
  fetchMedia: typeof fetch,
  transcribe: (audio: Buffer, contentType: string) => Promise<string> = vi
    .fn()
    .mockResolvedValue('transcrição fictícia'),
  lookupMedia: Parameters<typeof createTwilioAudioProcessor>[0]['lookup'] = vi
    .fn()
    .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
) {
  return createTwilioAudioProcessor({
    fetch: fetchMedia,
    lookup: lookupMedia,
    transcribe,
    accountSid: 'AC-test',
    authToken: 'twilio-test-password',
  })
}

describe('createTwilioAudioProcessor', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(AUDIO_TYPES)('transcreve o MIME permitido %s sem persistir o áudio', async (contentType) => {
    const fetchMedia = vi.fn<typeof fetch>().mockResolvedValue(audioResponse())
    const transcribe = vi.fn().mockResolvedValue('transcrição fictícia')
    const processor = createProcessor(fetchMedia, transcribe)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType }),
    ).resolves.toBe('transcrição fictícia')

    expect(fetchMedia).toHaveBeenCalledTimes(1)
    expect(transcribe).toHaveBeenCalledWith(expect.any(Buffer), contentType)
    expect(transcribe.mock.calls[0]?.[0]).toHaveLength(3)
  })

  it('combina Body e transcrição, preservando ambos como texto do utilizador', () => {
    expect(combineWhatsAppTextAndTranscript('Quero consulta', 'na próxima semana')).toBe(
      'Quero consulta\nna próxima semana',
    )
    expect(combineWhatsAppTextAndTranscript('', 'na próxima semana')).toBe('na próxima semana')
    expect(combineWhatsAppTextAndTranscript('Quero consulta', '')).toBe('Quero consulta')
  })

  it('rejeita MIME não permitido antes de fazer qualquer requisição', async () => {
    const fetchMedia = vi.fn<typeof fetch>()
    const transcribe = vi.fn()
    const processor = createProcessor(fetchMedia, transcribe)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/flac' }),
    ).rejects.toThrow()

    expect(fetchMedia).not.toHaveBeenCalled()
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('envia Basic Auth apenas ao host inicial Twilio e aceita um redirect 307 permitido', async () => {
    const fetchMedia = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 307,
          headers: { location: 'https://media.twiliocdn.com/recording/ME-test' },
        }),
      )
      .mockResolvedValueOnce(audioResponse())
    const processor = createProcessor(fetchMedia)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).resolves.toBe('transcrição fictícia')

    expect(fetchMedia).toHaveBeenCalledTimes(2)
    expect(fetchMedia.mock.calls[0]?.[0]).toBe(TWILIO_MEDIA_URL)
    expect(fetchMedia.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        redirect: 'manual',
        headers: expect.objectContaining({ Authorization: AUTHORIZATION }),
      }),
    )
    expect(fetchMedia.mock.calls[1]?.[0]).toBe('https://media.twiliocdn.com/recording/ME-test')
    expect(fetchMedia.mock.calls[1]?.[1]).toEqual(expect.objectContaining({ redirect: 'manual' }))
    expect(new Headers(fetchMedia.mock.calls[1]?.[1]?.headers).has('authorization')).toBe(false)
  })

  it.each([
    '127.0.0.1',
    '10.0.0.8',
    '172.16.0.4',
    '192.168.1.7',
    '169.254.169.254',
    '::1',
    'fc00::8',
    'fe80::1',
  ])('bloqueia destino que resolve para endereço privado ou reservado: %s', async (address) => {
    const fetchMedia = vi.fn<typeof fetch>()
    const lookupMedia = vi.fn().mockResolvedValue([{ address, family: address.includes(':') ? 6 : 4 }])
    const processor = createProcessor(fetchMedia, undefined, lookupMedia)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).rejects.toThrow('rede não permitida')
    expect(fetchMedia).not.toHaveBeenCalled()
  })

  it('aceita resolução pública e valida também o IP do redirect', async () => {
    const fetchMedia = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 307,
          headers: { location: 'https://media.twiliocdn.com/recording/ME-test' },
        }),
      )
      .mockResolvedValueOnce(audioResponse())
    const lookupMedia = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    const processor = createProcessor(fetchMedia, undefined, lookupMedia)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).resolves.toBe('transcrição fictícia')
    expect(lookupMedia).toHaveBeenCalledTimes(2)
    expect(lookupMedia).toHaveBeenNthCalledWith(1, 'api.twilio.com', {
      all: true,
      verbatim: true,
    })
    expect(lookupMedia).toHaveBeenNthCalledWith(2, 'media.twiliocdn.com', {
      all: true,
      verbatim: true,
    })
  })

  it.each([
    'https://media.twiliocdn.com/recording/ME-test',
    'https://s3-external-1.amazonaws.com/bucket/audio',
  ])('aceita um único redirect 307 HTTPS para host permitido: %s', async (location) => {
    const fetchMedia = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 307, headers: { location } }))
      .mockResolvedValueOnce(audioResponse())
    const processor = createProcessor(fetchMedia)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).resolves.toBe('transcrição fictícia')
    expect(fetchMedia).toHaveBeenCalledTimes(2)
    expect(fetchMedia.mock.calls[1]?.[0]).toBe(location)
  })

  it.each([
    ['redirect para host enganador', 'https://media.twiliocdn.com.attacker.invalid/file'],
    ['redirect para host arbitrário', 'https://attacker.invalid/file'],
    ['redirect sem HTTPS', 'http://media.twiliocdn.com/file'],
  ])('bloqueia %s', async (_label, location) => {
    const fetchMedia = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, { status: 307, headers: { location } }),
    )
    const transcribe = vi.fn()
    const processor = createProcessor(fetchMedia, transcribe)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).rejects.toThrow()

    expect(fetchMedia).toHaveBeenCalledTimes(1)
    expect(transcribe).not.toHaveBeenCalled()
  })

  it.each([302, 308])('não segue status redirect %s', async (status) => {
    const fetchMedia = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, {
        status,
        headers: { location: 'https://media.twiliocdn.com/recording/ME-test' },
      }),
    )
    const processor = createProcessor(fetchMedia)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).rejects.toThrow()

    expect(fetchMedia).toHaveBeenCalledTimes(1)
  })

  it('não segue um segundo redirect 307', async () => {
    const fetchMedia = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 307,
          headers: { location: 'https://s3-external-1.amazonaws.com/bucket/audio' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 307,
          headers: { location: 'https://media.twiliocdn.com/another-hop' },
        }),
      )
    const transcribe = vi.fn()
    const processor = createProcessor(fetchMedia, transcribe)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).rejects.toThrow()

    expect(fetchMedia).toHaveBeenCalledTimes(2)
    expect(transcribe).not.toHaveBeenCalled()
  })

  it.each([
    'http://api.twilio.com/recording/ME-test',
    'https://api.twilio.com.attacker.invalid/recording/ME-test',
    'https://attacker.invalid/recording/ME-test',
    'https://user:password@api.twilio.com/recording/ME-test',
    'https://api.twilio.com:8443/recording/ME-test',
  ])('recusa URL inicial não confiável: %s', async (mediaUrl) => {
    const fetchMedia = vi.fn<typeof fetch>()
    const processor = createProcessor(fetchMedia)

    await expect(processor.process({ mediaUrl, contentType: 'audio/ogg' })).rejects.toThrow()

    expect(fetchMedia).not.toHaveBeenCalled()
  })

  it.each([
    ['sem Location', new Response(null, { status: 307 })],
    ['Location malformado', new Response(null, { status: 307, headers: { location: 'https://[' } })],
  ])('rejeita redirect %s sem fazer segundo pedido', async (_label, redirectResponse) => {
    const fetchMedia = vi.fn<typeof fetch>().mockResolvedValue(redirectResponse)
    const transcribe = vi.fn()
    const processor = createProcessor(fetchMedia, transcribe)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).rejects.toThrow()

    expect(fetchMedia).toHaveBeenCalledTimes(1)
    expect(transcribe).not.toHaveBeenCalled()
  })

  it.each([206, 404, 500])('rejeita resposta final de download HTTP %s', async (status) => {
    const fetchMedia = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status }))
    const transcribe = vi.fn()
    const processor = createProcessor(fetchMedia, transcribe)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).rejects.toThrow()

    expect(fetchMedia).toHaveBeenCalledTimes(1)
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('aplica limite real de 5.000.000 bytes, mesmo sem Content-Length', async () => {
    const oversized = new Uint8Array(5_000_001)
    const fetchMedia = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(oversized, { status: 200 }),
    )
    const transcribe = vi.fn()
    const processor = createProcessor(fetchMedia, transcribe)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).rejects.toThrow()

    expect(transcribe).not.toHaveBeenCalled()
  })

  it('aceita exatamente 5.000.000 bytes', async () => {
    const exactLimit = new Uint8Array(5_000_000)
    const fetchMedia = vi.fn<typeof fetch>().mockResolvedValue(new Response(exactLimit, { status: 200 }))
    const transcribe = vi.fn().mockResolvedValue('ok')
    const processor = createProcessor(fetchMedia, transcribe)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).resolves.toBe('ok')

    expect(transcribe.mock.calls[0]?.[0]).toHaveLength(5_000_000)
  })

  it('aborta o processamento ao atingir o timeout total de 10 segundos', async () => {
    vi.useFakeTimers()
    const fetchMedia: typeof fetch = vi.fn((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    })
    const processor = createProcessor(fetchMedia)
    const processing = processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' })

    const assertion = expect(processing).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(10_001)
    await assertion

    expect(fetchMedia).toHaveBeenCalledTimes(1)
  })

  it('rejeita imediatamente a quinta operação enquanto quatro estão ativas, sem fila', async () => {
    const releaseTranscriptions: Array<(value: string) => void> = []
    const transcribe = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          releaseTranscriptions.push(resolve)
        }),
    )
    const fetchMedia = vi.fn<typeof fetch>().mockImplementation(async () => audioResponse())
    const processor = createProcessor(fetchMedia, transcribe)
    const firstFour = Array.from({ length: 4 }, (_, index) =>
      processor.process({
        mediaUrl: `${TWILIO_MEDIA_URL}-${index}`,
        contentType: 'audio/ogg',
      }),
    )

    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(4))
    expect(fetchMedia).toHaveBeenCalledTimes(4)

    let fifthOutcome: 'rejected' | 'resolved' | undefined
    const fifth = processor
      .process({
        mediaUrl: `${TWILIO_MEDIA_URL}-fifth`,
        contentType: 'audio/ogg',
      })
      .then(
        () => {
          fifthOutcome = 'resolved'
        },
        () => {
          fifthOutcome = 'rejected'
        },
      )

    await Promise.resolve()
    await Promise.resolve()
    const rejectedBeforeAFreeSlot = fifthOutcome === 'rejected'
    expect(fetchMedia).toHaveBeenCalledTimes(4)
    expect(transcribe).toHaveBeenCalledTimes(4)

    for (const release of releaseTranscriptions.slice(0, 4)) release('transcript')
    await Promise.all(firstFour)
    if (transcribe.mock.calls.length > 4) releaseTranscriptions[4]?.('queued transcript')
    await fifth
    expect(rejectedBeforeAFreeSlot).toBe(true)
    expect(fifthOutcome).toBe('rejected')
  })

  it('propaga falha de download ou Whisper sem produzir transcrição', async () => {
    const fetchMedia = vi.fn<typeof fetch>().mockRejectedValue(new Error('download indisponível'))
    const transcribe = vi.fn()
    const processor = createProcessor(fetchMedia, transcribe)

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).rejects.toThrow('download indisponível')
    expect(transcribe).not.toHaveBeenCalled()

    fetchMedia.mockResolvedValue(audioResponse())
    transcribe.mockRejectedValue(new Error('Whisper indisponível'))
    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).rejects.toThrow('Whisper indisponível')
  })

  it('retorna transcrição vazia sem inventar conteúdo quando Whisper não reconhece fala', async () => {
    const processor = createProcessor(
      vi.fn<typeof fetch>().mockResolvedValue(audioResponse()),
      vi.fn().mockResolvedValue('   '),
    )

    await expect(
      processor.process({ mediaUrl: TWILIO_MEDIA_URL, contentType: 'audio/ogg' }),
    ).resolves.toBe('')
  })
})

describe('validateAndTruncateWhatsAppTranscript', () => {
  it('limita a transcrição a 4.000 pontos de código Unicode, sem partir pares surrogate', () => {
    const input = '🙂'.repeat(4_001)
    const result = validateAndTruncateWhatsAppTranscript(input)

    expect(Array.from(result)).toHaveLength(4_000)
    expect(result).toBe('🙂'.repeat(4_000))
  })

  it('converte transcrição vazia ou apenas espaços em texto vazio', () => {
    expect(validateAndTruncateWhatsAppTranscript('')).toBe('')
    expect(validateAndTruncateWhatsAppTranscript('   \n\t  ')).toBe('')
  })

  it('recusa conteúdo de transcrição que não seja string', () => {
    expect(() => validateAndTruncateWhatsAppTranscript(null)).toThrow()
    expect(() => validateAndTruncateWhatsAppTranscript({ text: 'injetado' })).toThrow()
  })
})
