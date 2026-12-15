import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto'
import { env } from '../env'
import type { IEncryptedCalendarSecret } from '@models/professional-calendar.model'

const AES_GCM_NONCE_BYTES = 12

export interface CalendarEncryptionContext {
  tenantSlug: string
  professionalId: string
  provider: string
}

function getKeyring(): Map<string, Buffer> {
  if (!env.GOOGLE_CALENDAR_ENCRYPTION_KEYS || !env.GOOGLE_CALENDAR_ENCRYPTION_PRIMARY_KEY_ID) {
    throw new Error('Google Calendar encryption keyring is not configured')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(env.GOOGLE_CALENDAR_ENCRYPTION_KEYS)
  } catch {
    throw new Error('Google Calendar encryption keyring is invalid')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Google Calendar encryption keyring is invalid')
  }
  const keys = new Map<string, Buffer>()
  for (const [keyId, encoded] of Object.entries(parsed)) {
    if (!/^[a-zA-Z0-9._-]{1,64}$/.test(keyId) || typeof encoded !== 'string') {
      throw new Error('Google Calendar encryption keyring is invalid')
    }
    const key = Buffer.from(encoded, 'base64')
    if (key.length !== 32 || key.toString('base64') !== encoded) {
      throw new Error('Every Google Calendar key must be canonical base64 for exactly 32 bytes')
    }
    keys.set(keyId, key)
  }
  if (!keys.has(env.GOOGLE_CALENDAR_ENCRYPTION_PRIMARY_KEY_ID)) {
    throw new Error('Google Calendar primary encryption key ID is not in the keyring')
  }
  return keys
}

export function validateCalendarEncryptionKeyring(): void {
  getKeyring()
}

function associatedData(context: CalendarEncryptionContext): Buffer {
  return Buffer.from(
    JSON.stringify([context.tenantSlug, context.professionalId, context.provider]),
    'utf8',
  )
}

export function encryptCalendarSecret(
  plaintext: string,
  context: CalendarEncryptionContext,
): IEncryptedCalendarSecret {
  const keyring = getKeyring()
  const keyId = env.GOOGLE_CALENDAR_ENCRYPTION_PRIMARY_KEY_ID
  const key = keyring.get(keyId)
  if (!key) throw new Error('Google Calendar primary encryption key is unavailable')
  const nonce = randomBytes(AES_GCM_NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(associatedData(context))
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    version: 'v1',
    keyId,
    nonce: nonce.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  }
}

export function decryptCalendarSecret(
  encrypted: IEncryptedCalendarSecret,
  context: CalendarEncryptionContext,
): string {
  if (encrypted.version !== 'v1') {
    throw new Error('Encrypted Google Calendar secret has an unsupported version')
  }
  const key = getKeyring().get(encrypted.keyId)
  if (!key) throw new Error('Encrypted Google Calendar secret uses an unavailable key')
  const nonce = Buffer.from(encrypted.nonce, 'base64')
  const tag = Buffer.from(encrypted.tag, 'base64')
  if (nonce.length !== AES_GCM_NONCE_BYTES || tag.length !== 16) {
    throw new Error('Encrypted Google Calendar secret has invalid parameters')
  }
  const decipher = createDecipheriv('aes-256-gcm', key, nonce)
  decipher.setAAD(associatedData(context))
  decipher.setAuthTag(tag)
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext, 'base64')),
    decipher.final(),
  ])
  return plaintext.toString('utf8')
}

export function createOAuthState(): string {
  return randomBytes(32).toString('base64url')
}

export function createPkceVerifier(): string {
  return randomBytes(32).toString('base64url')
}

export function createPkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}
