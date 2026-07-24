import { OtpSessionVerificationModel } from '@models/otp-session-verification.model'

export async function saveOtpSessionVerification(
  tenantSlug: string,
  sessionKey: string,
  normalizedPhone: string,
  expiresAt: Date,
): Promise<void> {
  await OtpSessionVerificationModel.updateOne(
    { tenantSlug, sessionKey, normalizedPhone },
    { $set: { expiresAt } },
    { upsert: true },
  ).exec()
}

export async function findVerifiedPhoneForSession(
  tenantSlug: string,
  sessionKey: string,
  now = new Date(),
): Promise<string | null> {
  const verification = await OtpSessionVerificationModel.findOne({
    tenantSlug,
    sessionKey,
    expiresAt: { $gt: now },
  })
    .sort({ expiresAt: -1, _id: -1 })
    .lean()
    .exec()

  return verification?.normalizedPhone ?? null
}

export async function hasVerifiedPhoneForSession(
  tenantSlug: string,
  sessionKey: string,
  normalizedPhone: string,
  now = new Date(),
): Promise<boolean> {
  const verification = await OtpSessionVerificationModel.exists({
    tenantSlug,
    sessionKey,
    normalizedPhone,
    expiresAt: { $gt: now },
  })

  return verification !== null
}

export async function deleteOtpSessionVerifications(
  tenantSlug: string,
  sessionKey: string,
): Promise<void> {
  await OtpSessionVerificationModel.deleteMany({ tenantSlug, sessionKey }).exec()
}
