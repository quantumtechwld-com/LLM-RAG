const ALLOWED_AUDIO_TYPES = new Set([
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/webm',
])

export function isSupportedWhatsAppAudioContentType(contentType: string): boolean {
  return ALLOWED_AUDIO_TYPES.has(contentType.trim().toLowerCase())
}

export function combineWhatsAppTextAndTranscript(body: string, transcript: string): string {
  if (!body) return transcript
  if (!transcript) return body
  return `${body}\n${transcript}`
}
