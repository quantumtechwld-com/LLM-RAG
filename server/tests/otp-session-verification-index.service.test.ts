import { connection } from 'mongoose'
import { describe, expect, it } from 'vitest'
import { ensureTenantScopedOtpSessionVerificationIndex } from '../src/services/otp-session-verification-index.service'

const collectionName = 'otpsessionverifications'

describe('ensureTenantScopedOtpSessionVerificationIndex', () => {
  it('permite o mesmo par sessao e telefone em tenants diferentes', async () => {
    const collection = connection.collection(collectionName)
    await collection.deleteMany({})
    await collection.dropIndex('tenantSlug_1_sessionKey_1_normalizedPhone_1').catch(() => undefined)
    await collection.createIndex(
      { sessionKey: 1, normalizedPhone: 1 },
      { name: 'sessionKey_1_normalizedPhone_1', unique: true },
    )

    await ensureTenantScopedOtpSessionVerificationIndex(collection)

    await expect(
      collection.insertMany([
        { tenantSlug: 'tenant-a', sessionKey: 'same-session', normalizedPhone: '351919000001', expiresAt: new Date() },
        { tenantSlug: 'tenant-b', sessionKey: 'same-session', normalizedPhone: '351919000001', expiresAt: new Date() },
      ]),
    ).resolves.toBeDefined()
  })
})