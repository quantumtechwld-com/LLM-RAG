import { connection } from 'mongoose'
import { describe, expect, it } from 'vitest'
import { claimWhatsAppMessage } from '../src/repositories/whatsapp-message-idempotency.repository'

const collectionName = 'whatsappmessageidempotencies'
const messageSid = 'MM-AUDIO-IDEMPOTENCY-REGRESSION'
const raceMessageSid = 'MM-AUDIO-IDEMPOTENCY-RACE'

describe('claimWhatsAppMessage — idempotência persistente de webhook Twilio', () => {
  it('deduplica por tenantSlug + MessageSid, isolando tenants e mantendo TTL de 7 dias', async () => {
    const collection = connection.collection(collectionName)
    await collection.deleteMany({ messageSid: { $in: [messageSid, raceMessageSid] } })

    const claimedAt = Date.now()
    expect(await claimWhatsAppMessage('audio-tenant-a', messageSid)).toBe(true)
    expect(await claimWhatsAppMessage('audio-tenant-a', messageSid)).toBe(false)
    expect(await claimWhatsAppMessage('audio-tenant-b', messageSid)).toBe(true)
    expect(await claimWhatsAppMessage('audio-tenant-b', messageSid)).toBe(false)

    const concurrentClaims = await Promise.all(
      Array.from({ length: 12 }, () => claimWhatsAppMessage('audio-tenant-race', raceMessageSid)),
    )
    expect(concurrentClaims.filter(Boolean)).toHaveLength(1)

    const [tenantA, tenantB] = await Promise.all([
      collection.findOne({ tenantSlug: 'audio-tenant-a', messageSid }),
      collection.findOne({ tenantSlug: 'audio-tenant-b', messageSid }),
    ])
    expect(tenantA).not.toBeNull()
    expect(tenantB).not.toBeNull()
    expect(tenantA?.['expiresAt']).toBeInstanceOf(Date)
    expect(tenantB?.['expiresAt']).toBeInstanceOf(Date)

    const indexes = await collection.indexes()
    const uniqueScope = indexes.find(
      (index) =>
        index.unique === true &&
        JSON.stringify(index.key) === JSON.stringify({ tenantSlug: 1, messageSid: 1 }),
    )
    const ttlIndex = indexes.find(
      (index) =>
        JSON.stringify(index.key) === JSON.stringify({ expiresAt: 1 }) &&
        index.expireAfterSeconds === 0,
    )

    expect(uniqueScope).toBeDefined()
    expect(ttlIndex).toBeDefined()
    const expiresAt = new Date(tenantA?.['expiresAt'] as Date).getTime()
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000
    expect(expiresAt - claimedAt).toBeGreaterThanOrEqual(sevenDaysMs - 5_000)
    expect(expiresAt - claimedAt).toBeLessThanOrEqual(sevenDaysMs + 5_000)
  })
})
