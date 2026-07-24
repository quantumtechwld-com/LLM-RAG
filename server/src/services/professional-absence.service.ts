import type { TenantNotificationTemplates } from '@shared/types'
import {
  createAbsence,
  deleteAbsence,
  listAbsences,
  type AbsenceInput,
  type AbsenceRecord,
  type AbsencesPage,
} from '@repositories/professional-absence.repository'
import { cancelActiveAppointmentsForProfessionalInRange } from '@repositories/appointment.repository'
import { addToWaitlist } from '@repositories/waitlist.repository'
import {
  sendCancellationNotification,
  sendCancellationWaitlistedNotification,
} from './notification.service'
import { logger } from '../logger'
import type { PaginationParams } from '@core/pagination'

export interface CreateAbsenceResult {
  absence: AbsenceRecord
  cancelledAppointments: number
  waitlistNotified: number
}

/**
 * F2 — Ausência de profissional. Cria o registo de ausência e, em bloco, cancela todas as
 * consultas activas desse profissional que caiam dentro do intervalo. Para cada consulta
 * cancelada, o próprio paciente afectado é automaticamente colocado na lista de espera (mesma
 * unidade/especialidade/profissional/serviço, sem data preferencial — fica elegível para
 * qualquer vaga futura) e recebe um único SMS combinando cancelamento + confirmação de entrada
 * na fila (best-effort; falha de envio ou de escrita na waitlist não impede a criação da
 * ausência nem o cancelamento em BD).
 *
 * Nota: ao contrário do cancelamento manual (admin.route.ts) e via chat (agenda.tool.ts →
 * handleCancelarConsulta) — onde o paciente cancela a SUA PRÓPRIA marcação e uma vaga real fica
 * livre para outro paciente já em espera — a ausência de profissional não liberta nenhuma vaga
 * (o profissional fica indisponível nesse intervalo); por isso aqui não faz sentido promover uma
 * entrada pré-existente da lista de espera, e o paciente cancelado é que passa a ser o
 * candidato à próxima vaga disponível.
 */
export async function createProfessionalAbsence(
  input: AbsenceInput,
  templates?: TenantNotificationTemplates,
): Promise<CreateAbsenceResult> {
  const absence = await createAbsence(input)

  const cancelled = await cancelActiveAppointmentsForProfessionalInRange(
    input.tenantSlug,
    input.professionalId,
    input.dateFrom,
    input.dateTo,
  )

  const waitlistedFlags = await Promise.all(
    cancelled.map(async (appt) => {
      let addedToWaitlist = false

      if (appt.telefone && appt.offer) {
        try {
          await addToWaitlist({
            tenantSlug: input.tenantSlug,
            paciente: appt.paciente,
            telefone: appt.telefone,
            offer: appt.offer,
          })
          addedToWaitlist = true
        } catch (err) {
          logger.error(
            {
              err,
              event: 'professional_absence.waitlist_add_failed',
              tenantSlug: input.tenantSlug,
            },
            'Falha ao colocar paciente na lista de espera após ausência de profissional',
          )
        }
      }

      const appointmentDetails = {
        // SMS destinado ao paciente — usa o shortCode amigável, não o ObjectId interno.
        consultaId: appt.shortCode,
        paciente: appt.paciente,
        date: appt.date,
        time: appt.time,
        tenantSlug: input.tenantSlug,
        ...(appt.telefone ? { telefone: appt.telefone } : {}),
      }

      try {
        if (addedToWaitlist) {
          await sendCancellationWaitlistedNotification(appointmentDetails, templates)
        } else {
          await sendCancellationNotification(appointmentDetails, templates)
        }
      } catch (err) {
        logger.error(
          { err, event: 'professional_absence.notification_failed', tenantSlug: input.tenantSlug },
          'Falha ao notificar paciente após ausência de profissional',
        )
      }

      return addedToWaitlist
    }),
  )
  const waitlistNotified = waitlistedFlags.filter(Boolean).length

  if (cancelled.length > 0) {
    logger.info(
      {
        event: 'professional_absence.appointments_cancelled',
        tenantSlug: input.tenantSlug,
        professionalId: input.professionalId,
        count: cancelled.length,
        waitlistNotified,
      },
      'Consultas canceladas automaticamente devido a ausência de profissional',
    )
  }

  return { absence, cancelledAppointments: cancelled.length, waitlistNotified }
}

export async function listProfessionalAbsences(
  tenantSlug: string,
  pagination: PaginationParams,
): Promise<AbsencesPage> {
  return listAbsences(tenantSlug, pagination)
}

export async function removeProfessionalAbsence(tenantSlug: string, id: string): Promise<boolean> {
  return deleteAbsence(tenantSlug, id)
}
