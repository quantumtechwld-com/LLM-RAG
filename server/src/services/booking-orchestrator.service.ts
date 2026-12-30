import type { TenantConfig } from '@shared/types'
import type { OperationalCatalog } from '@repositories/operational-catalog.repository'
import type { SessionJourneyState } from '@repositories/session.repository'
import { logger } from '../logger'
import {
  createScheduleOffer,
  findActiveScheduleOffer,
  type NewScheduleOffer,
} from '@repositories/schedule-offer.repository'
import type { IScheduleOffer } from '@models/schedule-offer.model'

export type BookingOrchestratorCode =
  | 'CONTEXT_INCOMPLETE'
  | 'CONTEXT_READY'
  | 'PROPOSAL_CREATED'
  | 'TIME_SLOT_UNAVAILABLE'
  | 'PROPOSAL_EXPIRED'
  | 'EXTERNAL_SERVICE_ERROR'
  | 'HUMAN_HANDOFF'
  | 'HANDOFF_ESCALATE_AFTER_RETRIES'

export type BookingOrchestratorNextAction =
  | 'ask_missing_context'
  | 'show_current_availability'
  | 'ask_new_time'
  | 'retry_same_action'
  | 'queue_human_or_fallback'
  | 'offer_human_fallback'
  | 'continue'

export interface BookingOrchestratorResult {
  code: BookingOrchestratorCode
  reason: string
  missing: Array<'unit' | 'specialty' | 'professional' | 'service' | 'date'>
  nextAction: BookingOrchestratorNextAction
  journey: SessionJourneyState
}

export interface BookingOrchestratorContext {
  tenantConfig?: TenantConfig
  catalog: OperationalCatalog
  journey: SessionJourneyState
  tenantSlug: string
  channel: 'web' | 'whatsapp'
}

export interface ExternalActionState {
  appointmentStatus?: 'active' | 'pending_payment' | 'cancelled' | 'expired'
  paymentStatus?: 'pending' | 'paid' | 'expired' | 'cancelled' | 'failed'
  failureCount: number
}

export function decideExternalRetry(
  state: ExternalActionState,
): Pick<BookingOrchestratorResult, 'code' | 'nextAction' | 'reason'> {
  if (state.appointmentStatus === 'active' || state.paymentStatus === 'paid') {
    return {
      code: 'CONTEXT_READY',
      nextAction: 'continue',
      reason: 'existing_effect_is_already_final',
    }
  }
  if (state.appointmentStatus === 'pending_payment' || state.paymentStatus === 'pending') {
    return {
      code: 'EXTERNAL_SERVICE_ERROR',
      nextAction: 'continue',
      reason: 'existing_pending_effect_requires_reconciliation',
    }
  }
  if (state.failureCount >= 2) {
    return {
      code: 'HANDOFF_ESCALATE_AFTER_RETRIES',
      nextAction: 'offer_human_fallback',
      reason: 'external_action_failed_twice',
    }
  }
  return {
    code: 'EXTERNAL_SERVICE_ERROR',
    nextAction: 'retry_same_action',
    reason: 'external_action_can_be_retried',
  }
}

export function classifyBookingToolResult(
  result: unknown,
): Pick<BookingOrchestratorResult, 'code' | 'nextAction' | 'reason'> {
  const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
  const error = typeof record.error === 'string' ? record.error : undefined
  if (
    typeof record.propostaId === 'string' ||
    (record.proposta && typeof record.proposta === 'object')
  ) {
    return { code: 'PROPOSAL_CREATED', nextAction: 'continue', reason: 'proposal_created' }
  }
  if (error === 'SLOT_UNAVAILABLE') {
    return {
      code: 'TIME_SLOT_UNAVAILABLE',
      nextAction: 'show_current_availability',
      reason: 'slot_revalidation_failed',
    }
  }
  if (error === 'PROPOSAL_EXPIRED') {
    return { code: 'PROPOSAL_EXPIRED', nextAction: 'ask_new_time', reason: 'proposal_expired' }
  }
  if (error || record.calendarStatus === 'unavailable') {
    return {
      code: 'EXTERNAL_SERVICE_ERROR',
      nextAction: 'retry_same_action',
      reason: 'external_service_rejected_action',
    }
  }
  return {
    code: 'CONTEXT_READY',
    nextAction: 'continue',
    reason: 'action_completed_without_proposal',
  }
}

export function nextBookingFailureCount(
  current: number | null | undefined,
  code: BookingOrchestratorCode,
): number {
  if (code === 'PROPOSAL_CREATED' || code === 'CONTEXT_READY') return 0
  if (code !== 'TIME_SLOT_UNAVAILABLE' && code !== 'EXTERNAL_SERVICE_ERROR') return current ?? 0
  return Math.min(2, (current ?? 0) + 1)
}

export function bookingOrchestratorEnabled(tenantConfig: TenantConfig): boolean {
  return tenantConfig.agent?.bookingOrchestratorEnabled === true
}

function incomplete(
  context: BookingOrchestratorContext,
  missing: BookingOrchestratorResult['missing'],
  reason: string,
): BookingOrchestratorResult {
  return {
    code: 'CONTEXT_INCOMPLETE',
    reason,
    missing,
    nextAction: 'ask_missing_context',
    journey: context.journey,
  }
}

/**
 * Server-owned catalog resolution. It intentionally accepts only persisted
 * journey IDs; an LLM response is never an authority for catalog identity.
 * This function does not call tools, Calendar, payment providers or create a
 * proposal. It is safe to use from both text and clickable-option adapters.
 */
export function resolveBookingContext(
  context: BookingOrchestratorContext,
): BookingOrchestratorResult {
  const { catalog, journey } = context
  const professionalId = journey.pendingProfessionalId ?? journey.resolvedProfessionalId
  const professional = professionalId
    ? catalog.professionals.find((item) => item.id === professionalId && item.active)
    : undefined
  if (!professional) return incomplete(context, ['professional'], 'professional_not_resolved')

  const specialty = catalog.specialties.find(
    (item) => item.id === professional.specialtyId && item.active,
  )
  if (!specialty) return incomplete(context, ['specialty'], 'specialty_not_resolved')

  const units = professional.unitIds
    .map((id) => catalog.units.find((item) => item.id === id && item.active))
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
  const requestedUnit = journey.pendingUnitId ?? journey.resolvedUnitId
  const unit = requestedUnit
    ? units.find((item) => item.id === requestedUnit)
    : units.length === 1
      ? units[0]
      : undefined
  if (!unit) return incomplete(context, ['unit'], 'unit_not_resolved')

  const offers = catalog.offers.filter(
    (offer) =>
      offer.active &&
      !offer.eligibilityRequired &&
      offer.professionalId === professional.id &&
      offer.specialtyId === specialty.id &&
      offer.unitId === unit.id,
  )
  const serviceIds = [...new Set(offers.map((offer) => offer.serviceId))]
  const requestedService = journey.pendingServiceId ?? journey.resolvedServiceId
  const serviceId =
    requestedService && serviceIds.includes(requestedService)
      ? requestedService
      : serviceIds.length === 1
        ? serviceIds[0]
        : undefined
  if (!serviceId) return incomplete(context, ['service'], 'service_not_resolved')

  if (!journey.resolvedDate) return incomplete(context, ['date'], 'date_not_resolved')

  const resolvedJourney: SessionJourneyState = {
    ...journey,
    resolvedProfessionalId: professional.id,
    resolvedSpecialtyId: specialty.id,
    resolvedUnitId: unit.id,
    resolvedServiceId: serviceId,
  }
  return {
    code: 'CONTEXT_READY',
    reason: 'context_resolved_from_catalog',
    missing: [],
    nextAction: 'continue',
    journey: resolvedJourney,
  }
}

export function bookingOrchestratorResultLog(
  result: BookingOrchestratorResult,
): Record<string, unknown> {
  return {
    event: 'booking_orchestrator.context_result',
    code: result.code,
    reason: result.reason,
    missing: result.missing,
    nextAction: result.nextAction,
  }
}

export function logBookingOrchestratorResult(
  tenantSlug: string,
  result: BookingOrchestratorResult,
): void {
  logger.info({ tenantSlug, ...bookingOrchestratorResultLog(result) }, 'Booking context resolved')
}

export async function persistBookingScheduleOffer(
  input: NewScheduleOffer,
): Promise<IScheduleOffer> {
  return createScheduleOffer(input)
}

export async function getBookingScheduleOffer(
  tenantSlug: string,
  sessionId: string,
  scheduleOfferId?: string,
): Promise<IScheduleOffer | null> {
  return findActiveScheduleOffer(tenantSlug, sessionId, scheduleOfferId)
}
