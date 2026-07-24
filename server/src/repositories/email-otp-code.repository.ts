import { EmailOtpCodeModel, type IEmailOtpCode } from '@models/email-otp-code.model'

export async function saveEmailOtpCode(
  tenantSlug: string,
  email: string,
  codeHash: string,
  expiresAt: Date,
): Promise<void> {
  await EmailOtpCodeModel.updateOne(
    { tenantSlug, email },
    { $set: { codeHash, expiresAt, attempts: 0 } },
    { upsert: true },
  ).exec()
}

export async function findEmailOtpCode(
  tenantSlug: string,
  email: string,
): Promise<IEmailOtpCode | null> {
  return EmailOtpCodeModel.findOne({ tenantSlug, email }).exec()
}

/** Increments the failed-attempt counter and returns the new count. */
export async function incrementEmailOtpAttempts(
  tenantSlug: string,
  email: string,
): Promise<number> {
  const doc = await EmailOtpCodeModel.findOneAndUpdate(
    { tenantSlug, email },
    { $inc: { attempts: 1 } },
    { new: true },
  ).exec()
  return doc?.attempts ?? 0
}

export async function deleteEmailOtpCode(tenantSlug: string, email: string): Promise<void> {
  await EmailOtpCodeModel.deleteOne({ tenantSlug, email }).exec()
}
