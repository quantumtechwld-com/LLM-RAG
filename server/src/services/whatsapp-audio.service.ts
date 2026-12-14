import OpenAI from 'openai'
import { toFile } from 'openai/uploads'
import { env } from '../env'
import { isSupportedWhatsAppAudioContentType } from './whatsapp-audio.utils'

export {
  combineWhatsAppTextAndTranscript,
  isSupportedWhatsAppAudioContentType,
} from './whatsapp-audio.utils'

const MAX_AUDIO_BYTES = 5_000_000
const DOWNLOAD_TIMEOUT_MS = 10_000
const MAX_CONCURRENT_AUDIO = 4
const ALLOWED_REDIRECT_HOSTS = new Set([
  'media.twiliocdn.com',
  's3-external-1.amazonaws.com',
])

export interface WhatsAppAudioInput {
  mediaUrl: string
  contentType: string
}

export interface WhatsAppMediaItem {
  url: string
  contentType: string
}

export interface WhatsAppInboundMedia {
  numMedia: number
  items: WhatsAppMediaItem[]
}

interface TwilioAudioProcessorDependencies {
  fetch: typeof fetch
  transcribe: (audio: Buffer, contentType: string) => Promise<unknown>
  accountSid: string
  authToken: string
}

interface TwilioAudioProcessor {
  process(input: WhatsAppAudioInput): Promise<string>
}

function parseTrustedUrl(rawUrl: string, allowedHosts: Set<string>): URL {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error('URL de mídia inválida')
  }

  if (
    url.protocol !== 'https:' ||
    !allowedHosts.has(url.hostname) ||
    (url.port !== '' && url.port !== '443') ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== ''
  ) {
    throw new Error('URL de mídia não permitida')
  }
  return url
}

async function cancelResponseBody(response: Response): Promise<void> {
  if (!response.body) return
  try {
    await response.body.cancel()
  } catch {
    // Cleanup must not hide the original HTTP, timeout, or validation error.
  }
}

async function readBoundedBody(
  response: Response,
  controller: AbortController,
): Promise<Buffer> {
  const declaredLength = response.headers.get('content-length')
  if (declaredLength !== null) {
    if (!/^\d+$/.test(declaredLength)) {
      await cancelResponseBody(response)
      throw new Error('Content-Length inválido')
    }
    const declaredBytes = Number(declaredLength)
    if (!Number.isSafeInteger(declaredBytes) || declaredBytes > MAX_AUDIO_BYTES) {
      await cancelResponseBody(response)
      throw new Error('Áudio excede o limite permitido')
    }
  }

  if (!response.body) throw new Error('Resposta de mídia vazia')

  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>
  const chunks: Buffer[] = []
  let totalBytes = 0
  let completed = false
  try {
    while (!completed) {
      const result = await reader.read()
      if (result.done) {
        completed = true
        break
      }

      const value = result.value
      if (!value) throw new Error('Bloco de mídia inválido')
      totalBytes += value.byteLength
      if (totalBytes > MAX_AUDIO_BYTES) {
        controller.abort()
        throw new Error('Áudio excede o limite permitido')
      }
      chunks.push(Buffer.from(value))
    }
    if (totalBytes === 0) throw new Error('Resposta de mídia vazia')
    return Buffer.concat(chunks, totalBytes)
  } finally {
    if (!completed) {
      await reader.cancel().catch(() => undefined)
    }
    reader.releaseLock()
    for (const chunk of chunks) chunk.fill(0)
  }
}

export function createTwilioAudioProcessor(
  dependencies: TwilioAudioProcessorDependencies,
): TwilioAudioProcessor {
  let activeOperations = 0

  return {
    async process(input: WhatsAppAudioInput): Promise<string> {
      const contentType = input.contentType.trim().toLowerCase()
      if (!isSupportedWhatsAppAudioContentType(contentType)) {
        throw new Error('Tipo de áudio não permitido')
      }
      const initialUrl = parseTrustedUrl(input.mediaUrl, new Set(['api.twilio.com']))

      if (activeOperations >= MAX_CONCURRENT_AUDIO) {
        throw new Error('Limite de concorrência de áudio atingido')
      }
      activeOperations += 1

      const controller = new AbortController()
      const deadline = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS)
      let audioBuffer: Buffer | undefined
      try {
        const authorization = `Basic ${Buffer.from(
          `${dependencies.accountSid}:${dependencies.authToken}`,
        ).toString('base64')}`
        const initialResponse = await dependencies.fetch(initialUrl.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: { Authorization: authorization },
        })

        let response = initialResponse
        if (response.status === 307) {
          const location = response.headers.get('location')
          await cancelResponseBody(response)
          if (!location) throw new Error('Redirect de mídia inválido')
          const redirectUrl = parseTrustedUrl(
            new URL(location, initialUrl).toString(),
            ALLOWED_REDIRECT_HOSTS,
          )
          response = await dependencies.fetch(redirectUrl.toString(), {
            method: 'GET',
            redirect: 'manual',
            signal: controller.signal,
            headers: {},
          })
        }

        if (response.status !== 200) {
          await cancelResponseBody(response)
          throw new Error('Download de áudio indisponível')
        }

        audioBuffer = await readBoundedBody(response, controller)
        clearTimeout(deadline)

        const transcription = await dependencies.transcribe(audioBuffer, contentType)
        return validateAndTruncateWhatsAppTranscript(transcription)
      } finally {
        clearTimeout(deadline)
        audioBuffer?.fill(0)
        activeOperations -= 1
      }
    },
  }
}

export function validateAndTruncateWhatsAppTranscript(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('Transcrição de áudio inválida')
  }
  return Array.from(value.trim()).slice(0, 4_000).join('')
}

const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY })
const extensionByContentType: Record<string, string> = {
  'audio/ogg': 'audio.ogg',
  'audio/mpeg': 'audio.mp3',
  'audio/mp4': 'audio.mp4',
  'audio/wav': 'audio.wav',
  'audio/webm': 'audio.webm',
}

async function transcribeWithWhisper(audio: Buffer, contentType: string): Promise<unknown> {
  const file = await toFile(audio, extensionByContentType[contentType], { type: contentType })
  const result = await openai.audio.transcriptions.create({
    file,
    model: 'whisper-1',
  })
  return result.text
}

const twilioAudioProcessor = createTwilioAudioProcessor({
  fetch,
  transcribe: transcribeWithWhisper,
  accountSid: env.TWILIO_ACCOUNT_SID,
  authToken: env.TWILIO_AUTH_TOKEN,
})

export async function transcribeWhatsAppAudio(
  mediaUrl: string,
  contentType: string,
): Promise<string> {
  return twilioAudioProcessor.process({ mediaUrl, contentType })
}
