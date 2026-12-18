import { createHmac, randomInt, randomUUID } from 'node:crypto'
import {
  claimWaitlistPromotion,
  completeWaitlistPromotionSource,
  isSlotBooked,
  listRecoverableWaitlistPromotions,
  updateWaitlistPromotion,
} from '@repositories/appointment.repository'
import {
  assignWaitlistEntryOffer,
  assignNextWaitlistOffer,
  claimWaitlistOfferByCode,
  expireWaitlistOffer,
  finishWaitlistOffer,
  getActiveWaitlistOfferForPromotion,
  getExpiredWaitlistOffers,
  resetWaitlistOfferAfterDeliveryFailure,
  releaseWaitlistOfferClaim,
  retireWaitlistOfferWithAttempt,
  type WaitlistOfferCandidate,
  type WaitlistOfferSelection,
} from '@repositories/waitlist.repository'
import { isProfessionalAbsentOnDate } from '@repositories/professional-absence.repository'
import { generateSlotsForDate } from '@utils/appointment-slots'
import { sendWaitlistOfferSms } from './notification.service'
import { logger } from '../logger'
import { env } from '../env'
import type { IAppointmentWaitlistPromotion } from '@models/appointment.model'

const OFFER_TTL_MS = 15 * 60 * 1000
const CLAIM_TTL_MS = 60 * 1000
const PROMOTION_LEASE_MS = 2 * 60 * 1000

export interface ReleasedAppointment {
  id: string
  date: string
  time: string
  slotId?: string
  offer?: WaitlistOfferSelection
}

export interface ClaimedWaitlistOffer extends WaitlistOfferCandidate {
  claimId: string
}

export type WaitlistOfferClaimResult =
  | { kind: 'claimed'; offer: ClaimedWaitlistOffer }
  | { kind: 'invalid' }

function hashCode(code: string): string {
  return createHmac('sha256', env.JWT_ACCESS_SECRET).update(code.trim().toUpperCase()).digest('hex')
}

function newOfferCode(): string {
  return String(randomInt(10_000_000, 100_000_000))
}

function mapPromotionOffer(promotion: IAppointmentWaitlistPromotion): WaitlistOfferSelection | null {
  const offer = promotion.offer
  if (
    !offer?.offerId ||
    !offer.unitId ||
    !offer.specialtyId ||
    !offer.professionalId ||
    !offer.serviceId
  ) return null
  return {
    offerId: offer.offerId,
    unitId: offer.unitId,
    specialtyId: offer.specialtyId,
    professionalId: offer.professionalId,
    serviceId: offer.serviceId,
  }
}

async function slotIsAvailable(
  tenantSlug: string,
  offer: WaitlistOfferSelection,
  date: string,
  time: string,
  slotId: string,
): Promise<boolean> {
  const generated = generateSlotsForDate(date, offer.professionalId).find(
    (slot) => slot.time === time && slot.id === slotId,
  )
  if (!generated) return false
  if (await isProfessionalAbsentOnDate(tenantSlug, offer.professionalId, date)) return false
  return !(await isSlotBooked(tenantSlug, slotId))
}

async function issueNextOffer(
  tenantSlug: string,
  released: ReleasedAppointment,
  sourceId: string,
): Promise<WaitlistOfferCandidate | null> {
  const offer = released.offer
  if (!offer || !released.slotId) return null
  while (released.slotId) {
    if (!(await slotIsAvailable(tenantSlug, offer, released.date, released.time, released.slotId))) {
      logger.info(
        { event: 'waitlist.offer.skipped_unavailable', tenantSlug, sourceId, date: released.date },
        'Vaga de lista de espera indisponível; sem rotação',
      )
      return null
    }

    const code = newOfferCode()
    const codeHash = hashCode(code)
    let candidate: WaitlistOfferCandidate | null
    try {
      candidate = await assignNextWaitlistOffer({
        tenantSlug,
        offer,
        date: released.date,
        time: released.time,
        slotId: released.slotId,
        codeHash,
        expiresAt: new Date(Date.now() + OFFER_TTL_MS),
        promotionSourceId: sourceId,
      })
    } catch (error) {
      const codeValue =
        typeof error === 'object' && error !== null && 'code' in error
          ? error.code
          : undefined
      if (codeValue !== 11000) throw error
      logger.warn(
        { event: 'waitlist.offer.assignment_conflict', tenantSlug, sourceId },
        'Oferta da vaga já atribuída',
      )
      return null
    }
    if (!candidate) return null

    if (!(await slotIsAvailable(tenantSlug, offer, released.date, released.time, released.slotId))) {
      await resetWaitlistOfferAfterDeliveryFailure(
        tenantSlug,
        candidate.id,
        codeHash,
        sourceId,
        'unavailable',
      )
      return null
    }

    const delivered = await sendWaitlistOfferSms({
      paciente: candidate.paciente,
      telefone: candidate.telefone,
      date: released.date,
      time: released.time,
      tenantSlug,
      code,
      expiresInMinutes: 15,
    })
    if (delivered) return candidate

    const reset = await resetWaitlistOfferAfterDeliveryFailure(
      tenantSlug,
      candidate.id,
      codeHash,
      sourceId,
      'sms_failed',
    )
    if (!reset) return null
    logger.warn(
      { event: 'waitlist.offer.rotated_after_sms_failure', tenantSlug, sourceId },
      'Falha de SMS; a vaga será oferecida ao próximo paciente elegível',
    )
  }
  return null
}

async function runClaimedPromotion(
  tenantSlug: string,
  sourceId: string,
  leaseId: string,
  promotion: IAppointmentWaitlistPromotion,
): Promise<WaitlistOfferCandidate | null> {
  const offer = mapPromotionOffer(promotion)
  if (!offer) {
    await completeWaitlistPromotionSource(tenantSlug, sourceId, 'skipped')
    return null
  }
  const released: ReleasedAppointment = {
    id: sourceId,
    date: promotion.date,
    time: promotion.time,
    slotId: promotion.slotId,
    offer,
  }

  if (!(await slotIsAvailable(tenantSlug, offer, released.date, released.time, promotion.slotId))) {
    await updateWaitlistPromotion(tenantSlug, sourceId, leaseId, 'skipped')
    logger.info(
      { event: 'waitlist.promotion.skipped_unavailable', tenantSlug, sourceId },
      'Promoção ignorada porque a vaga está ocupada ou indisponível',
    )
    return null
  }

  const activeOffer = await getActiveWaitlistOfferForPromotion(tenantSlug, sourceId)
  if (activeOffer) {
    const now = new Date()
    if (activeOffer.offerExpiresAt && activeOffer.offerExpiresAt > now) {
      await updateWaitlistPromotion(
        tenantSlug,
        sourceId,
        leaseId,
        'active',
        activeOffer.id,
        activeOffer.offerExpiresAt,
      )
      return activeOffer
    }
    const expired = await expireWaitlistOffer(
      tenantSlug,
      activeOffer.id,
      now,
      sourceId,
    )
    if (!expired) {
      // Another acceptance/refusal currently owns the short-lived claim. Keep the durable
      // source open; a later recovery pass will re-check it rather than sending another SMS.
      await updateWaitlistPromotion(
        tenantSlug,
        sourceId,
        leaseId,
        'active',
        activeOffer.id,
        activeOffer.offerClaimExpiresAt ?? new Date(now.getTime() + CLAIM_TTL_MS),
      )
      return null
    }
  }

  const next = await issueNextOffer(tenantSlug, released, sourceId)
  if (!next) {
    // A failed delivery has already been recorded against this vacancy. If the slot is still
    // free, exhausting the queue is terminal; if the slot became unavailable, do not rotate.
    const available = await slotIsAvailable(tenantSlug, offer, released.date, released.time, promotion.slotId)
    await updateWaitlistPromotion(
      tenantSlug,
      sourceId,
      leaseId,
      available ? 'completed' : 'skipped',
    )
    return null
  }

  await updateWaitlistPromotion(
    tenantSlug,
    sourceId,
    leaseId,
    'active',
    next.id,
    new Date(Date.now() + OFFER_TTL_MS),
  )
  return next
}

async function processWaitlistPromotion(
  tenantSlug: string,
  sourceId: string,
): Promise<WaitlistOfferCandidate | null> {
  const now = new Date()
  const leaseId = randomUUID()
  const promotion = await claimWaitlistPromotion(
    tenantSlug,
    sourceId,
    leaseId,
    now,
    new Date(now.getTime() + PROMOTION_LEASE_MS),
  )
  if (!promotion) return null
  return runClaimedPromotion(tenantSlug, sourceId, leaseId, promotion)
}

/**
 * Unified continuation for every real cancellation. The cancellation repository writes the
 * promotion intent in the same atomic update that frees the appointment slot; this call is
 * only the fast path. The existing payment cron also resumes any intent left by a crash.
 */
export async function promoteWaitlistAfterCancellation(
  tenantSlug: string,
  released: ReleasedAppointment,
): Promise<WaitlistOfferCandidate | null> {
  if (!released.id) {
    logger.error(
      { event: 'waitlist.promotion.missing_source', tenantSlug },
      'Cancelamento sem ID de origem; promoção durável não pode ser iniciada',
    )
    return null
  }
  try {
    return await processWaitlistPromotion(tenantSlug, released.id)
  } catch (error) {
    logger.error(
      {
        event: 'waitlist.promotion.processing_failed',
        tenantSlug,
        sourceId: released.id,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      },
      'A promoção persistida será retomada pelo cron',
    )
    return null
  }
}

export async function offerSpecificWaitlistEntry(input: {
  tenantSlug: string
  entryId: string
  offer: WaitlistOfferSelection
  date: string
  time: string
}): Promise<boolean> {
  const slot = generateSlotsForDate(input.date, input.offer.professionalId).find(
    (candidate) => candidate.time === input.time,
  )
  if (!slot) return false
  if (!(await slotIsAvailable(input.tenantSlug, input.offer, input.date, input.time, slot.id))) {
    return false
  }

  const code = newOfferCode()
  const codeHash = hashCode(code)
  let candidate: WaitlistOfferCandidate | null
  try {
    candidate = await assignWaitlistEntryOffer({
      ...input,
      slotId: slot.id,
      codeHash,
      expiresAt: new Date(Date.now() + OFFER_TTL_MS),
    })
  } catch (error) {
    const codeValue =
      typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    if (codeValue === 11000) return false
    throw error
  }
  if (!candidate) return false
  if (!(await slotIsAvailable(input.tenantSlug, input.offer, input.date, input.time, slot.id))) {
    await resetWaitlistOfferAfterDeliveryFailure(input.tenantSlug, candidate.id, codeHash)
    return false
  }
  return sendWaitlistOfferSms({
    paciente: candidate.paciente,
    telefone: candidate.telefone,
    date: input.date,
    time: input.time,
    tenantSlug: input.tenantSlug,
    code,
    expiresInMinutes: 15,
  })
}

export async function claimWaitlistOffer(
  tenantSlug: string,
  code: string,
): Promise<WaitlistOfferClaimResult> {
  const claimId = randomUUID()
  const now = new Date()
  const offer = await claimWaitlistOfferByCode({
    tenantSlug,
    codeHash: hashCode(code),
    claimId,
    now,
    claimExpiresAt: new Date(now.getTime() + CLAIM_TTL_MS),
  })
  if (!offer) return { kind: 'invalid' }
  return { kind: 'claimed', offer: { ...offer, claimId } }
}

export async function declineWaitlistOffer(
  tenantSlug: string,
  code: string,
): Promise<{ declined: false } | { declined: true; next: WaitlistOfferCandidate | null }> {
  const claimed = await claimWaitlistOffer(tenantSlug, code)
  if (claimed.kind === 'invalid') return { declined: false }
  const offer = claimed.offer
  const claimId = offer.claimId
  const sourceId = offer.promotionSourceId
  const retired = sourceId
    ? await retireWaitlistOfferWithAttempt({
        tenantSlug,
        entryId: offer.id,
        claimId,
        sourceId,
        reason: 'declined',
      })
    : await finishWaitlistOffer(tenantSlug, offer.id, claimId, 'waiting')
  if (!retired) return { declined: false }

  if (!sourceId) return { declined: true, next: null }
  try {
    return {
      declined: true,
      next: await processWaitlistPromotion(tenantSlug, sourceId),
    }
  } catch (error) {
    logger.error(
      {
        event: 'waitlist.promotion.refusal_resume_failed',
        tenantSlug,
        sourceId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      },
      'Recusa registada; a promoção será retomada pelo cron',
    )
    return { declined: true, next: null }
  }
}

export async function markWaitlistOfferBooked(
  tenantSlug: string,
  entryId: string,
  claimId: string,
  sourceId?: string,
): Promise<boolean> {
  const finished = await finishWaitlistOffer(tenantSlug, entryId, claimId, 'booked')
  if (finished && sourceId) {
    await completeWaitlistPromotionSource(tenantSlug, sourceId, 'completed')
  }
  return finished
}

export async function closeWaitlistOfferAsUnavailable(
  tenantSlug: string,
  entryId: string,
  claimId: string,
  sourceId?: string,
): Promise<boolean> {
  if (sourceId) {
    const retired = await retireWaitlistOfferWithAttempt({
      tenantSlug,
      entryId,
      claimId,
      sourceId,
      reason: 'unavailable',
      requireFollowUp: true,
    })
    if (retired) await completeWaitlistPromotionSource(tenantSlug, sourceId, 'skipped')
    return retired
  }
  return finishWaitlistOffer(tenantSlug, entryId, claimId, 'waiting', true)
}

export async function releaseWaitlistOfferForRetry(
  tenantSlug: string,
  entryId: string,
  claimId: string,
): Promise<boolean> {
  return releaseWaitlistOfferClaim(tenantSlug, entryId, claimId)
}

/**
 * The payment cron runs this recovery pass. A claimed offer remains active and is never
 * resent; when its entry was declined/expired/failed, the persisted source resumes rotation.
 */
export async function rotateExpiredWaitlistOffers(): Promise<number> {
  let promoted = 0
  const expired = await getExpiredWaitlistOffers(new Date())
  for (const candidate of expired) {
    const now = new Date()
    if (
      !(await expireWaitlistOffer(
        candidate.tenantSlug,
        candidate.id,
        now,
        candidate.promotionSourceId,
      ))
    ) continue
    if (candidate.promotionSourceId) {
      try {
        if (await processWaitlistPromotion(candidate.tenantSlug, candidate.promotionSourceId)) {
          promoted += 1
        }
      } catch (error) {
        logger.error(
          {
            event: 'waitlist.promotion.expiry_resume_failed',
            tenantSlug: candidate.tenantSlug,
            sourceId: candidate.promotionSourceId,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          },
          'Expiração registada; a promoção será retomada pelo cron',
        )
      }
    }
  }

  const recoverable = await listRecoverableWaitlistPromotions(new Date())
  for (const item of recoverable) {
    try {
      if (await processWaitlistPromotion(item.tenantSlug, item.promotion.sourceId)) promoted += 1
    } catch (error) {
      logger.error(
        {
          event: 'waitlist.promotion.recovery_failed',
          tenantSlug: item.tenantSlug,
          sourceId: item.promotion.sourceId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'Promoção pendente será retomada numa próxima execução',
      )
    }
  }
  return promoted
}
