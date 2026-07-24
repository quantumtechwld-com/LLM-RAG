import mongoose, { type ClientSession, type Types } from 'mongoose'
import { AppointmentModel, type IAppointment } from '@models/appointment.model'
import { ReturnGrantModel } from '@models/return-grant.model'
import { AuditLogModel } from '@models/audit-log.model'
import {
  AppointmentSlotConflictError,
  isActiveSlotConflict,
  isShortCodeConflict,
} from '@repositories/appointment.repository'

export class ReturnEligibilityError extends Error {
  constructor() {
    super('Nenhum retorno gratuito elegível foi encontrado para esta reserva.')
    this.name = 'ReturnEligibilityError'
  }
}

const MAX_SHORT_CODE_CREATE_ATTEMPTS = 3

export async function createReturnGrant(input: {
  tenantSlug: string
  originAppointmentId: Types.ObjectId
  normalizedPhone: string
  professionalId: string
  specialtyId: string
  attendedAt: Date
  session?: ClientSession
}): Promise<boolean> {
  const { session, ...grant } = input
  const result = await ReturnGrantModel.updateOne(
    { tenantSlug: grant.tenantSlug, originAppointmentId: grant.originAppointmentId },
    { $setOnInsert: { ...grant, status: 'available' } },
    { upsert: true, ...(session ? { session } : {}) },
  ).exec()
  return result.upsertedCount === 1
}

export async function consumeReturnGrantAndCreateAppointment(input: {
  tenantSlug: string
  normalizedPhone: string
  professionalId: string
  specialtyId: string
  returnAt: Date
  actor: string
  appointment: Omit<Partial<IAppointment>, '_id' | 'commercialSnapshot'> & {
    tenantSlug: string
    slotId: string
    paciente: string
    date: string
    time: string
    commercialSnapshot: NonNullable<IAppointment['commercialSnapshot']>
  }
}): Promise<{ id: string; shortCode: string }> {
  const session = await mongoose.startSession()
  try {
    let result: { id: string; shortCode: string } | undefined
    await session.withTransaction(async () => {
      const minimumAttendedAt = new Date(input.returnAt.getTime() - 30 * 24 * 60 * 60 * 1000)
      const grant = await ReturnGrantModel.findOneAndUpdate(
        {
          tenantSlug: input.tenantSlug,
          normalizedPhone: input.normalizedPhone,
          professionalId: input.professionalId,
          specialtyId: input.specialtyId,
          status: 'available',
          attendedAt: { $gte: minimumAttendedAt, $lte: input.returnAt },
        },
        { $set: { status: 'consumed', consumedAt: new Date() } },
        { new: true, session },
      ).exec()
      if (!grant) throw new ReturnEligibilityError()

      let appointment: IAppointment | undefined
      for (let attempt = 1; attempt <= MAX_SHORT_CODE_CREATE_ATTEMPTS; attempt++) {
        try {
          ;[appointment] = await AppointmentModel.create([input.appointment], { session })
          break
        } catch (error) {
          if (isActiveSlotConflict(error)) {
            throw new AppointmentSlotConflictError(input.tenantSlug, input.appointment.slotId)
          }
          if (isShortCodeConflict(error) && attempt < MAX_SHORT_CODE_CREATE_ATTEMPTS) {
            continue
          }
          throw error
        }
      }
      if (!appointment) throw new ReturnEligibilityError()
      grant.returnAppointmentId = appointment._id
      await grant.save({ session })
      await AuditLogModel.create(
        [
          {
            tenant: input.tenantSlug,
            action: 'return_grant_consumed',
            source: `appointment:${appointment._id.toString()}`,
            actor: input.actor,
            details: {
              originAppointmentId: grant.originAppointmentId.toString(),
              returnAppointmentId: appointment._id.toString(),
            },
          },
        ],
        { session },
      )
      result = { id: appointment._id.toString(), shortCode: appointment.shortCode }
    })
    if (!result) throw new ReturnEligibilityError()
    return result
  } finally {
    await session.endSession()
  }
}
