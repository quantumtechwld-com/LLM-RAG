import { logger } from '../logger'
import { Types } from 'mongoose'
import { ensureReservableSlot, resolveOfferForReservation } from '../tools/agenda.tool'
import { generateSlotsForDate } from '@utils/appointment-slots'
import {
  AppointmentSlotConflictError,
  createAppointment,
  getAppointmentById,
  getBookedSlotIds,
  rescheduleAppointment,
} from '@repositories/appointment.repository'
import { isProfessionalAbsentOnDate } from '@repositories/professional-absence.repository'
import {
  quoteActiveOffer,
  quoteActiveOfferBySelection,
} from '@services/operational-catalog.service'
import { scorePatient } from '@services/noshow.service'
import {
  sendManualAppointmentConfirmation,
  sendManualRescheduleNotification,
} from '@services/notification.service'
import type {
  IAppointmentCommercialSnapshot,
  IAppointmentOfferSnapshot,
} from '@models/appointment.model'
import type { TenantConfig } from '@shared/types'
import { getTenant } from '@services/tenant.service'
import {
  getBusyIntervalsForDate,
  intervalOverlapsBusy,
} from '@services/google-calendar-availability.service'
import { localDateTimeToEpoch } from '@utils/tenant-datetime'
import {
  findProfessionalCalendarConnection,
  type CalendarSyncJob,
} from '@repositories/professional-calendar.repository'
import { assertCalendarSlotAvailable } from '@services/google-calendar-availability.service'
import { getOperationalCatalog } from '@repositories/operational-catalog.repository'
import { updateCalendarEventSynchronously } from '@services/google-calendar-sync.service'

export type ManualAppointmentResult =
  | { ok: true; appointmentId: string }
  | { ok: false; error: string }

export interface CreateManualAppointmentInput {
  offerId: string
  paciente: string
  telefone?: string | undefined
  data: string
  hora: string
  notify: boolean
}

export interface RescheduleManualAppointmentInput {
  data?: string | undefined
  hora?: string | undefined
  professionalId?: string | undefined
  notify: boolean
}

/**
 * F3 — CRUD manual de consultas: lista os horários livres de um profissional numa data,
 * reaproveitando a mesma lógica (geração de slots + ausências + ocupação) do agente de chat
 * (ver handleBuscarDisponibilidade em agenda.tool.ts), sem o formato de resposta do LLM.
 */
export async function listAvailableSlotsForAdmin(
  tenantSlug: string,
  professionalId: string,
  date: string,
): Promise<string[]> {
  const allSlots = generateSlotsForDate(date, professionalId)
  if (allSlots.length === 0) return []

  const absent = await isProfessionalAbsentOnDate(tenantSlug, professionalId, date)
  if (absent) return []

  const bookedIds = new Set(await getBookedSlotIds(tenantSlug, date))
  const tenantResult = await getTenant(tenantSlug)
  const timezone = tenantResult.ok ? tenantResult.value.timezone : undefined
  let busy = null
  try {
    if (timezone) {
      busy = await getBusyIntervalsForDate({
        tenantSlug,
        professionalId,
        date,
        timezone,
        useCache: true,
      })
    }
  } catch {
    // A connected Calendar must fail closed; the local-only path remains unchanged
    // when no availability flag is enabled and the service returns null above.
    return []
  }
  return allSlots
    .filter((slot) => {
      if (bookedIds.has(slot.id) || !busy) return !bookedIds.has(slot.id)
      if (!timezone) return false
      const start = new Date(localDateTimeToEpoch(date, slot.time, timezone))
      const end = new Date(start.getTime() + slot.duration * 60_000)
      return !intervalOverlapsBusy(start, end, busy)
    })
    .map((slot) => slot.time)
}

function buildOfferSnapshotAndCommercial(
  quote: NonNullable<Awaited<ReturnType<typeof quoteActiveOffer>>>,
  tenantConfig?: TenantConfig,
): {
  offerSnapshot: IAppointmentOfferSnapshot
  commercialSnapshot: IAppointmentCommercialSnapshot
} {
  return {
    offerSnapshot: {
      unitName: quote.offer.unitName,
      specialtyName: quote.offer.specialtyName,
      professionalName: quote.offer.professionalName,
      serviceName: quote.offer.serviceName,
      eligibilityRequired: quote.offer.eligibilityRequired,
      returnEligibilityRole: quote.offer.returnEligibilityRole,
    },
    commercialSnapshot: {
      privatePriceCents: quote.privatePriceCents,
      coveragePercent: quote.insurer?.coveragePercent ?? 0,
      coverageCents: quote.coverageCents,
      patientCopaymentCents: quote.patientPriceCents,
      currency: tenantConfig?.payment?.currency ?? 'EUR',
      regime: 'private',
      effectiveAt: new Date(),
    },
  }
}

/**
 * F3 — CRUD manual de consultas: cria uma consulta directamente a partir do Admin (sem
 * passar pelo chat/LLM). Reaproveita a mesma validação de oferta e de conflito de slot
 * usada pelo agente (reservar_consulta), sem OTP nem fuzzy-matching de IDs — o Admin já
 * está autenticado e escolhe a oferta canónica de uma lista fechada.
 */
export async function createManualAppointment(
  tenantSlug: string,
  input: CreateManualAppointmentInput,
  tenantConfig?: TenantConfig,
): Promise<ManualAppointmentResult> {
  const quote = await quoteActiveOffer(tenantSlug, input.offerId)
  const resolved = resolveOfferForReservation(quote)
  if ('error' in resolved) {
    return { ok: false, error: resolved.mensagem ?? resolved.error }
  }

  const slotResult = await ensureReservableSlot(
    tenantSlug,
    input.data,
    input.hora,
    resolved.offer.professionalId,
  )
  if ('error' in slotResult) {
    return { ok: false, error: slotResult.error }
  }

  const noShowScore = await scorePatient(input.paciente, tenantSlug, {
    date: input.data,
    time: input.hora,
  })
  const { offerSnapshot, commercialSnapshot } = buildOfferSnapshotAndCommercial(
    resolved,
    tenantConfig,
  )

  let appointmentId: string
  let shortCode: string
  try {
    const created = await createAppointment({
      tenantSlug,
      slotId: slotResult.slot.id,
      paciente: input.paciente,
      date: input.data,
      time: input.hora,
      ...(input.telefone ? { telefone: input.telefone } : {}),
      unidade: resolved.offer.unitName,
      offerId: resolved.offer.id,
      unitId: resolved.offer.unitId,
      specialtyId: resolved.offer.specialtyId,
      professionalId: resolved.offer.professionalId,
      serviceId: resolved.offer.serviceId,
      offerSnapshot,
      commercialSnapshot,
      noShowScore: noShowScore.score,
      noShowRisk: noShowScore.risk,
      noShowFactors: noShowScore.factors,
    })
    appointmentId = created.id
    shortCode = created.shortCode
  } catch (error) {
    if (error instanceof AppointmentSlotConflictError) {
      return { ok: false, error: `Horário ${input.hora} em ${input.data} já está reservado.` }
    }
    throw error
  }

  if (input.notify && input.telefone) {
    sendManualAppointmentConfirmation({
      // SMS destinado ao paciente — usa o shortCode amigável, não o ObjectId interno.
      consultaId: shortCode,
      paciente: input.paciente,
      date: input.data,
      time: input.hora,
      tenantSlug,
      telefone: input.telefone,
    }).catch((err: unknown) =>
      logger.error({ err }, 'Failed to send manual appointment confirmation'),
    )
  }

  return { ok: true, appointmentId }
}

/**
 * F3 — CRUD manual de consultas: reagenda uma consulta activa (data, hora e/ou
 * profissional). Se o profissional mudar, recalcula a oferta (mesma unidade/especialidade/
 * serviço) e o respectivo offerSnapshot/commercialSnapshot; caso contrário só actualiza
 * data/hora. Valida sempre o novo slot (ausência + conflito) antes de gravar.
 */
export async function rescheduleManualAppointment(
  tenantSlug: string,
  appointmentId: string,
  input: RescheduleManualAppointmentInput,
): Promise<ManualAppointmentResult> {
  const existing = await getAppointmentById(appointmentId, tenantSlug)
  if (existing?.status !== 'active') {
    return { ok: false, error: 'Consulta não encontrada ou não está activa.' }
  }
  if (
    !existing.professionalId ||
    !existing.unitId ||
    !existing.specialtyId ||
    !existing.serviceId
  ) {
    return {
      ok: false,
      error:
        'Esta consulta não tem oferta associada — reagendamento manual não é suportado para este registo.',
    }
  }
  const existingProfessionalId = existing.professionalId

  const newDate = input.data ?? existing.date
  const newTime = input.hora ?? existing.time
  const newProfessionalId = input.professionalId ?? existing.professionalId

  const changingSlot =
    newDate !== existing.date ||
    newTime !== existing.time ||
    newProfessionalId !== existing.professionalId
  if (!changingSlot) {
    return { ok: false, error: 'Nenhuma alteração indicada.' }
  }

  const professionalChanged = newProfessionalId !== existing.professionalId
  let offerSnapshot: IAppointmentOfferSnapshot | undefined
  let commercialSnapshot: IAppointmentCommercialSnapshot | undefined

  if (professionalChanged) {
    const quote = await quoteActiveOfferBySelection(tenantSlug, {
      unitId: existing.unitId,
      specialtyId: existing.specialtyId,
      professionalId: newProfessionalId,
      serviceId: existing.serviceId,
    })
    const resolved = resolveOfferForReservation(quote)
    if ('error' in resolved) {
      return { ok: false, error: resolved.mensagem ?? resolved.error }
    }
    const built = buildOfferSnapshotAndCommercial(resolved)
    offerSnapshot = built.offerSnapshot
    commercialSnapshot = built.commercialSnapshot
  }

  const slotResult = await ensureReservableSlot(tenantSlug, newDate, newTime, newProfessionalId)
  if ('error' in slotResult) {
    return { ok: false, error: slotResult.error }
  }

  const tenantResult = await getTenant(tenantSlug)
  const tenantConfig = tenantResult.ok ? tenantResult.value : undefined
  const existingConnection = await findProfessionalCalendarConnection(
    tenantSlug,
    existingProfessionalId,
  )
  const targetConnection = await findProfessionalCalendarConnection(tenantSlug, newProfessionalId)
  const calendarEnabled = existingConnection?.availabilityEnabled === true
  if (calendarEnabled && professionalChanged) {
    return {
      ok: false,
      error:
        'Não é possível mudar o profissional enquanto a disponibilidade Google está activa. Escolha outro horário para o mesmo profissional ou faça a alteração manualmente no Calendar.',
    }
  }
  if (!calendarEnabled && targetConnection?.availabilityEnabled === true) {
    return {
      ok: false,
      error:
        'Não é possível mover esta consulta para um profissional com disponibilidade Google activa neste fluxo.',
    }
  }

  const calendarTimezone = tenantConfig?.timezone
  const calendarEventId = existing.calendarSync?.eventId
  const calendarUpdateEnabled = calendarEnabled && Boolean(calendarEventId)
  const catalog = calendarUpdateEnabled ? await getOperationalCatalog(tenantSlug) : null
  const durationMinutes =
    catalog?.services.find((service) => service.id === existing.serviceId)?.durationMinutes ?? 30
  const calendarFlags = {
    includePatientDetailsInDescription:
      tenantConfig?.googleCalendar?.includePatientDetailsInDescription === true,
    includeClinicNameInTitle: tenantConfig?.googleCalendar?.includeClinicNameInTitle === true,
    includeSpecialtyInTitle: tenantConfig?.googleCalendar?.includeSpecialtyInTitle === true,
    includePatientNameInTitle: tenantConfig?.googleCalendar?.includePatientNameInTitle === true,
  }
  const buildCalendarAppointment = (date: string, time: string): CalendarSyncJob => ({
    _id: new Types.ObjectId(appointmentId),
    tenantSlug,
    professionalId: existingProfessionalId,
    paciente: existing.paciente,
    ...(existing.telefone ? { telefone: existing.telefone } : {}),
    ...(existing.specialtyId ? { specialtyId: existing.specialtyId } : {}),
    ...(existing.offerSnapshot?.specialtyName
      ? { specialtyName: existing.offerSnapshot.specialtyName }
      : {}),
    ...(existing.offerSnapshot?.unitName ? { clinicName: existing.offerSnapshot.unitName } : {}),
    ...(existing.serviceId ? { serviceId: existing.serviceId } : {}),
    ...(existing.unitId ? { unitId: existing.unitId } : {}),
    date,
    time,
    status: 'active' as const,
    calendarSync: { status: 'processing', attempts: 0 },
    calendarEventKind: 'appointment',
  })

  if (calendarEnabled && !calendarTimezone) {
    return { ok: false, error: 'O timezone do tenant é inválido; reagendamento bloqueado.' }
  }
  if (calendarEnabled) {
    try {
      await assertCalendarSlotAvailable({
        tenantSlug,
        professionalId: existingProfessionalId,
        date: newDate,
        time: newTime,
        durationMinutes: slotResult.slot.duration,
        timezone: calendarTimezone!,
      })
      if (!calendarEventId) {
        return { ok: false, error: 'O evento Google desta consulta ainda não está sincronizado.' }
      }
      await updateCalendarEventSynchronously({
        tenantSlug,
        professionalId: existingProfessionalId,
        eventId: calendarEventId,
        appointment: buildCalendarAppointment(newDate, newTime),
        timezone: calendarTimezone!,
        durationMinutes,
        ...calendarFlags,
      })
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof Error ? error.message : 'Não foi possível atualizar o Google Calendar.',
      }
    }
  }

  try {
    const updated = await rescheduleAppointment(appointmentId, tenantSlug, {
      slotId: slotResult.slot.id,
      date: newDate,
      time: newTime,
      professionalId: newProfessionalId,
      ...(offerSnapshot && commercialSnapshot ? { offerSnapshot, commercialSnapshot } : {}),
    })
    if (!updated) {
      if (calendarUpdateEnabled && calendarTimezone && calendarEventId) {
        await updateCalendarEventSynchronously({
          tenantSlug,
          professionalId: existingProfessionalId,
          eventId: calendarEventId,
          appointment: buildCalendarAppointment(existing.date, existing.time),
          timezone: calendarTimezone,
          durationMinutes,
          ...calendarFlags,
        })
      }
      return { ok: false, error: 'Consulta não encontrada ou não está activa.' }
    }
  } catch (error) {
    if (calendarUpdateEnabled && calendarTimezone && calendarEventId) {
      try {
        await updateCalendarEventSynchronously({
          tenantSlug,
          professionalId: existingProfessionalId,
          eventId: calendarEventId,
          appointment: buildCalendarAppointment(existing.date, existing.time),
          timezone: calendarTimezone,
          durationMinutes,
          ...calendarFlags,
        })
      } catch (rollbackError) {
        logger.error(
          {
            event: 'calendar.reschedule.rollback_failed',
            tenantSlug,
            appointmentId,
            errorName: rollbackError instanceof Error ? rollbackError.name : 'UnknownError',
          },
          'Calendar reschedule rollback failed; manual reconciliation is required',
        )
      }
    }
    if (error instanceof AppointmentSlotConflictError) {
      return { ok: false, error: `Horário ${newTime} em ${newDate} já está reservado.` }
    }
    throw error
  }

  if (input.notify && existing.telefone) {
    sendManualRescheduleNotification({
      // SMS destinado ao paciente — usa o shortCode amigável, não o ObjectId interno.
      consultaId: existing.shortCode,
      paciente: existing.paciente,
      date: newDate,
      time: newTime,
      tenantSlug,
      telefone: existing.telefone,
    }).catch((err: unknown) =>
      logger.error({ err }, 'Failed to send manual appointment reschedule notification'),
    )
  }

  return { ok: true, appointmentId }
}
