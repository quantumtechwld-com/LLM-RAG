import mongoose, { Types } from 'mongoose'
import { AppointmentModel, type IAppointment } from '@models/appointment.model'
import { AuditLogModel } from '@models/audit-log.model'
import { createReturnGrant } from '@repositories/return-grant.repository'

function normalizePhone(telefone: string): string {
  return telefone.replace(/\D/g, '')
}

export async function markAppointmentAttended(
  appointmentId: string,
  tenantSlug: string,
  actor: string,
): Promise<boolean> {
  if (!Types.ObjectId.isValid(appointmentId)) return false

  const session = await mongoose.startSession()
  try {
    let markedOrAlreadyAttended = false
    await session.withTransaction(async () => {
      const now = new Date()
      let appointment = await AppointmentModel.findOneAndUpdate(
        { _id: appointmentId, tenantSlug, status: 'active' },
        { $set: { status: 'attended', attendedAt: now, statusChangedBy: actor } },
        { new: true, session },
      ).exec()
      const markedAttended = Boolean(appointment)
      if (!appointment) {
        appointment = await AppointmentModel.findOne({
          _id: appointmentId,
          tenantSlug,
          status: 'attended',
        })
          .session(session)
          .exec()
      }
      if (!appointment) return

      markedOrAlreadyAttended = true
      if (markedAttended) {
        await AuditLogModel.create(
          [
            {
              tenant: tenantSlug,
              action: 'appointment_attended',
              source: `appointment:${appointment._id.toString()}`,
              actor,
              details: { appointmentId: appointment._id.toString() },
            },
          ],
          { session },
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
        return

      const created = await createReturnGrant({
        tenantSlug,
        originAppointmentId: appointment._id,
        normalizedPhone: normalizePhone(appointment.telefone),
        professionalId: appointment.professionalId,
        specialtyId: appointment.specialtyId,
        attendedAt: appointment.attendedAt ?? now,
        session,
      })
      if (created) {
        await AuditLogModel.create(
          [
            {
              tenant: tenantSlug,
              action: 'return_grant_created',
              source: `appointment:${appointment._id.toString()}`,
              actor,
              details: { originAppointmentId: appointment._id.toString() },
            },
          ],
          { session },
        )
      }
    })
    return markedOrAlreadyAttended
  } finally {
    await session.endSession()
  }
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
