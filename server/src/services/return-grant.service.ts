import { Types } from 'mongoose'
import { AppointmentModel, type IAppointment } from '@models/appointment.model'
import { AuditLogModel } from '@models/audit-log.model'
import { createReturnGrant } from '@repositories/return-grant.repository'
import { logger } from '../logger'

function normalizePhone(telefone: string): string {
  return telefone.replace(/\D/g, '')
}

export async function markAppointmentAttended(
  appointmentId: string,
  tenantSlug: string,
  actor: string,
): Promise<boolean> {
  if (!Types.ObjectId.isValid(appointmentId)) return false

  const now = new Date()
  // standalone MongoDB does not support multi-document transactions — operations are individually atomic
  let appointment = await AppointmentModel.findOneAndUpdate(
    { _id: appointmentId, tenantSlug, status: 'active' },
    { $set: { status: 'attended', attendedAt: now, statusChangedBy: actor } },
    { new: true },
  ).exec()
  const markedAttended = Boolean(appointment)
  if (!appointment) {
    appointment = await AppointmentModel.findOne({
      _id: appointmentId,
      tenantSlug,
      status: 'attended',
    }).exec()
  }
  if (!appointment) return false

  if (markedAttended) {
    await AuditLogModel.create({
      tenant: tenantSlug,
      action: 'appointment_attended',
      source: `appointment:${appointment._id.toString()}`,
      actor,
      details: { appointmentId: appointment._id.toString() },
    }).catch((err: unknown) =>
      logger.error(
        { err, event: 'attended.audit_failed', tenantSlug, appointmentId },
        'Audit log falhou ao marcar atendido',
      ),
    )
  }

  const isQualifyingOrigin =
    appointment.offerSnapshot?.returnEligibilityRole === 'qualifying_origin'
  if (
    !isQualifyingOrigin ||
    !appointment.telefone ||
    !appointment.professionalId ||
    !appointment.specialtyId
  )
    return true

  const created = await createReturnGrant({
    tenantSlug,
    originAppointmentId: appointment._id,
    normalizedPhone: normalizePhone(appointment.telefone),
    professionalId: appointment.professionalId,
    specialtyId: appointment.specialtyId,
    attendedAt: appointment.attendedAt ?? now,
  }).catch((err: unknown) => {
    logger.error(
      { err, event: 'return_grant.create_failed', tenantSlug, appointmentId },
      'Return grant nao criado — paciente pode perder beneficio de retorno',
    )
    return false
  })

  if (created) {
    await AuditLogModel.create({
      tenant: tenantSlug,
      action: 'return_grant_created',
      source: `appointment:${appointment._id.toString()}`,
      actor,
      details: { originAppointmentId: appointment._id.toString() },
    }).catch((err: unknown) =>
      logger.error(
        { err, event: 'return_grant.audit_failed', tenantSlug, appointmentId },
        'Audit log do return grant falhou',
      ),
    )
  }
  return true
}

export function buildFreeReturnCommercialSnapshot(
  snapshot: NonNullable<IAppointment['commercialSnapshot']>,
): {
  privatePriceCents: number
  coveragePercent: number
  coverageCents: number
  patientCopaymentCents: number
  currency: string
  regime: 'private'
  effectiveAt: Date
} {
  return {
    privatePriceCents: snapshot.privatePriceCents,
    coveragePercent: 0,
    coverageCents: 0,
    patientCopaymentCents: 0,
    currency: snapshot.currency,
    regime: 'private' as const,
    effectiveAt: snapshot.effectiveAt,
  }
}
