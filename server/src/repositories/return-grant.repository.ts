import { type ClientSession, type QueryFilter, type Types } from 'mongoose'
import { AppointmentModel, type IAppointment } from '@models/appointment.model'
import { ReturnGrantModel, type IReturnGrant } from '@models/return-grant.model'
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

function isProposalIdConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const duplicate = error as { code?: number; keyPattern?: Record<string, unknown>; message?: string }
  return duplicate.code === 11000 && (
    duplicate.keyPattern?.['proposalId'] === 1 ||
    duplicate.message?.includes('uniq_appointment_proposal_per_tenant') === true
  )
}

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
  // standalone MongoDB does not support multi-document transactions — operations are sequentially atomic
  const minimumAttendedAt = new Date(input.returnAt.getTime() - 30 * 24 * 60 * 60 * 1000)
  const proposalId = input.appointment.proposalId
  if (proposalId) {
    const alreadyCreated = await AppointmentModel.findOne({
      tenantSlug: input.tenantSlug,
      proposalId,
    }).exec()
    if (alreadyCreated) {
      await ReturnGrantModel.updateOne(
        { tenantSlug: input.tenantSlug, consumedByProposalId: proposalId },
        { $set: { returnAppointmentId: alreadyCreated._id } },
      ).exec()
      return { id: alreadyCreated._id.toString(), shortCode: alreadyCreated.shortCode }
    }
  }

  const grantFilter: QueryFilter<IReturnGrant> = {
      tenantSlug: input.tenantSlug,
      normalizedPhone: input.normalizedPhone,
      professionalId: input.professionalId,
      specialtyId: input.specialtyId,
      attendedAt: { $gte: minimumAttendedAt, $lte: input.returnAt },
      $or: [
        { status: 'available' as const },
        ...(proposalId ? [{ status: 'consumed' as const, consumedByProposalId: proposalId }] : []),
      ],
    }
  const grant = await ReturnGrantModel.findOneAndUpdate(
    grantFilter,
    {
      $set: {
        status: 'consumed',
        consumedAt: new Date(),
        ...(proposalId ? { consumedByProposalId: proposalId } : {}),
      },
    },
    { new: true },
  ).exec()
  if (!grant) throw new ReturnEligibilityError()

  let appointment: IAppointment | undefined
  let createdThisAttempt = false
  for (let attempt = 1; attempt <= MAX_SHORT_CODE_CREATE_ATTEMPTS; attempt++) {
    try {
      ;[appointment] = await AppointmentModel.create([input.appointment])
      createdThisAttempt = true
      break
    } catch (error) {
      if (isActiveSlotConflict(error)) {
        // restore grant to available so the patient can retry with a different slot
        await ReturnGrantModel.updateOne(
          { _id: (grant as IReturnGrant)._id },
          { $set: { status: 'available' }, $unset: { consumedAt: '' } },
        ).exec()
        throw new AppointmentSlotConflictError(input.tenantSlug, input.appointment.slotId)
      }
      if (isShortCodeConflict(error) && attempt < MAX_SHORT_CODE_CREATE_ATTEMPTS) {
        continue
      }
      if (proposalId && isProposalIdConflict(error)) {
        appointment =
          (await AppointmentModel.findOne({ tenantSlug: input.tenantSlug, proposalId }).exec()) ??
          undefined
        if (appointment) break
      }
      throw error
    }
  }
  if (!appointment) throw new ReturnEligibilityError()
  grant.returnAppointmentId = appointment._id
  await grant.save()
  if (createdThisAttempt) {
    await AuditLogModel.create({
      tenant: input.tenantSlug,
      action: 'return_grant_consumed',
      source: `appointment:${appointment._id.toString()}`,
      actor: input.actor,
      details: {
        originAppointmentId: grant.originAppointmentId.toString(),
        returnAppointmentId: appointment._id.toString(),
      },
    }).catch(() => undefined) // non-critical: audit log failure does not affect the booking
  }
  return { id: appointment._id.toString(), shortCode: appointment.shortCode }
}
