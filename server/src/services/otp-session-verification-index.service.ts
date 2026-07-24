import type { Collection, Document } from 'mongodb'

const legacyIndexName = 'sessionKey_1_normalizedPhone_1'
const tenantIndexName = 'tenantSlug_1_sessionKey_1_normalizedPhone_1'

export async function ensureTenantScopedOtpSessionVerificationIndex(
  collection: Collection<Document>,
): Promise<void> {
  await collection.dropIndex(legacyIndexName).catch((error: unknown) => {
    if (!(error instanceof Error) || !error.message.includes('index not found')) throw error
  })
  await collection.createIndex(
    { tenantSlug: 1, sessionKey: 1, normalizedPhone: 1 },
    { name: tenantIndexName, unique: true },
  )
}
