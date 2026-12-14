import mongoose from 'mongoose'
import { WhatsAppMessageIdempotencyModel } from '@models/whatsapp-message-idempotency.model'

const RECEIPT_TTL_MS = 7 * 24 * 60 * 60 * 1000

function isMongoDuplicateKeyError(error: unknown): boolean {
  return error instanceof mongoose.mongo.MongoServerError && error.code === 11000
}

export async function claimWhatsAppMessage(
  tenantSlug: string,
  messageSid: string,
): Promise<boolean> {
  await WhatsAppMessageIdempotencyModel.init()

  try {
    await WhatsAppMessageIdempotencyModel.create({
      tenantSlug,
      messageSid,
      expiresAt: new Date(Date.now() + RECEIPT_TTL_MS),
    })
    return true
  } catch (error) {
    if (isMongoDuplicateKeyError(error)) return false
    throw error
  }
}
