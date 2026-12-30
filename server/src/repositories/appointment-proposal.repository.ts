import { randomUUID } from 'node:crypto'
import {
  AppointmentProposalModel,
  type IAppointmentProposal,
} from '@models/appointment-proposal.model'

export interface ProposalScope {
  tenantSlug: string
  sessionId: string
  actorKey: string
  channel: 'web' | 'whatsapp'
}

export interface NewAppointmentProposal extends ProposalScope {
  paciente: string
  telefone?: string
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
  insurerId?: string
  data: string
  hora: string
  unidade?: string
  unitAddress?: string
  now?: Date
  scheduleOfferId?: string
}

export interface ProposalPaymentResult {
  checkoutUrl?: string
  instructions: string
  expiryMinutes: number
}

export type ProposalConfirmationEffect = 'reminder' | 'paymentSms'

const CONFIRMATION_CLAIM_LEASE_MS = 60_000

export async function createAppointmentProposal(
  input: NewAppointmentProposal,
): Promise<IAppointmentProposal> {
  if (input.scheduleOfferId)
    return createAppointmentProposalIdempotent(
      input as NewAppointmentProposal & { scheduleOfferId: string },
    )
  await AppointmentProposalModel.init()
  const now = input.now ?? new Date()
  await invalidatePendingAppointmentProposal(
    {
      tenantSlug: input.tenantSlug,
      sessionId: input.sessionId,
      actorKey: input.actorKey,
      channel: input.channel,
    },
    now,
  )
  return AppointmentProposalModel.create({
    ...input,
    proposalId: randomUUID(),
    status: 'pending',
    active: true,
    expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
  })
}

export async function createAppointmentProposalIdempotent(
  input: NewAppointmentProposal & { scheduleOfferId: string },
): Promise<IAppointmentProposal> {
  await AppointmentProposalModel.init()
  const now = input.now ?? new Date()
  const scheduleOfferTimeKey = `${input.professionalId}:${input.data}:${input.hora}`
  const alreadyCreated = await AppointmentProposalModel.findOne({
    tenantSlug: input.tenantSlug,
    scheduleOfferTimeKey,
    sessionId: input.sessionId,
  }).exec()
  if (alreadyCreated) return alreadyCreated
  await invalidatePendingAppointmentProposal(
    {
      tenantSlug: input.tenantSlug,
      sessionId: input.sessionId,
      actorKey: input.actorKey,
      channel: input.channel,
    },
    now,
  )
  const fields = { ...input }
  delete fields.now
  try {
    const proposal = (await AppointmentProposalModel.findOneAndUpdate(
      {
        tenantSlug: input.tenantSlug,
        scheduleOfferTimeKey,
        active: true,
        status: { $in: ['pending', 'confirming'] },
      },
      {
        $setOnInsert: {
          ...fields,
          proposalId: randomUUID(),
          scheduleOfferTimeKey,
          status: 'pending',
          active: true,
          expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).exec()) as IAppointmentProposal
    if (proposal.sessionId !== input.sessionId) {
      const conflict = new Error('Schedule slot already has a proposal') as Error & {
        code?: number
      }
      conflict.code = 11000
      throw conflict
    }
    return proposal
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error
    const existing = await AppointmentProposalModel.findOne({
      tenantSlug: input.tenantSlug,
      scheduleOfferTimeKey,
      sessionId: input.sessionId,
    }).exec()
    if (!existing) throw error
    return existing
  }
}

export async function findActiveAppointmentProposal(
  scope: ProposalScope,
  proposalId?: string,
): Promise<IAppointmentProposal | null> {
  return AppointmentProposalModel.findOne({
    ...scope,
    active: true,
    ...(proposalId ? { proposalId } : {}),
  }).exec()
}

export async function findAppointmentProposal(
  scope: ProposalScope,
  proposalId: string,
): Promise<IAppointmentProposal | null> {
  return AppointmentProposalModel.findOne({ ...scope, proposalId }).exec()
}

export async function invalidatePendingAppointmentProposal(
  scope: ProposalScope,
  now = new Date(),
): Promise<boolean> {
  const result = await AppointmentProposalModel.updateOne(
    { ...scope, active: true, status: 'pending' },
    { $set: { active: false, status: 'invalidated', updatedAt: now } },
  ).exec()
  return result.modifiedCount > 0
}

export async function claimAppointmentProposal(
  scope: ProposalScope,
  proposalId: string,
  now: Date,
): Promise<IAppointmentProposal | null> {
  return AppointmentProposalModel.findOneAndUpdate(
    {
      ...scope,
      proposalId,
      active: true,
      status: 'pending',
      expiresAt: { $gt: now },
    },
    {
      $set: {
        status: 'confirming',
        claimToken: randomUUID(),
        claimExpiresAt: new Date(now.getTime() + CONFIRMATION_CLAIM_LEASE_MS),
        updatedAt: now,
      },
    },
    { new: true },
  ).exec()
}

export async function claimStaleAppointmentProposal(
  scope: ProposalScope,
  proposalId: string,
  now: Date,
): Promise<IAppointmentProposal | null> {
  return AppointmentProposalModel.findOneAndUpdate(
    {
      ...scope,
      proposalId,
      active: true,
      status: 'confirming',
      $or: [{ claimExpiresAt: { $lte: now } }, { claimExpiresAt: { $exists: false } }],
    },
    {
      $set: {
        claimToken: randomUUID(),
        claimExpiresAt: new Date(now.getTime() + CONFIRMATION_CLAIM_LEASE_MS),
        updatedAt: now,
      },
    },
    { new: true },
  ).exec()
}

export async function markAppointmentProposalConfirmed(
  scope: ProposalScope,
  proposalId: string,
  result: { id: string; shortCode: string; status: 'active' | 'pending_payment' },
  claimToken?: string,
  payment?: ProposalPaymentResult,
): Promise<IAppointmentProposal | null> {
  return AppointmentProposalModel.findOneAndUpdate(
    {
      ...scope,
      proposalId,
      active: true,
      status: 'confirming',
      ...(claimToken ? { claimToken } : {}),
    },
    {
      $set: {
        status: 'confirmed',
        active: false,
        appointmentId: result.id,
        shortCode: result.shortCode,
        appointmentStatus: result.status,
        ...(payment?.checkoutUrl ? { checkoutUrl: payment.checkoutUrl } : {}),
        ...(payment ? { paymentInstructions: payment.instructions } : {}),
        ...(payment ? { paymentExpiryMinutes: payment.expiryMinutes } : {}),
        updatedAt: new Date(),
      },
      $unset: { claimToken: '', claimExpiresAt: '' },
    },
    { new: true },
  ).exec()
}

export async function markAppointmentProposalPaymentFailed(
  scope: ProposalScope,
  proposalId: string,
  appointment: { id: string; shortCode: string },
  claimToken: string,
): Promise<IAppointmentProposal | null> {
  return AppointmentProposalModel.findOneAndUpdate(
    { ...scope, proposalId, active: true, status: 'confirming', claimToken },
    {
      $set: {
        status: 'payment_failed',
        active: false,
        appointmentId: appointment.id,
        shortCode: appointment.shortCode,
        appointmentStatus: 'pending_payment',
        failureCode: 'PAYMENT_UNAVAILABLE',
        updatedAt: new Date(),
      },
      $unset: { claimToken: '', claimExpiresAt: '' },
    },
    { new: true },
  ).exec()
}

export async function claimAppointmentProposalEffect(
  scope: ProposalScope,
  proposalId: string,
  claimToken: string,
  effect: ProposalConfirmationEffect,
): Promise<boolean> {
  const field = effect === 'reminder' ? 'reminderAttemptedAt' : 'paymentSmsAttemptedAt'
  const result = await AppointmentProposalModel.updateOne(
    {
      ...scope,
      proposalId,
      active: true,
      status: 'confirming',
      claimToken,
      [field]: { $exists: false },
    },
    { $set: { [field]: new Date(), updatedAt: new Date() } },
  ).exec()
  return result.modifiedCount === 1
}

export async function releaseAppointmentProposalClaim(
  scope: ProposalScope,
  proposalId: string,
  claimToken: string,
  keepConfirming = false,
): Promise<void> {
  await AppointmentProposalModel.updateOne(
    { ...scope, proposalId, active: true, status: 'confirming', claimToken },
    {
      ...(keepConfirming
        ? { $set: { updatedAt: new Date() } }
        : { $set: { status: 'pending', updatedAt: new Date() } }),
      $unset: { claimToken: '', claimExpiresAt: '' },
    },
  ).exec()
}

export async function invalidateAppointmentProposal(
  scope: ProposalScope,
  proposalId: string,
  now = new Date(),
): Promise<boolean> {
  const result = await AppointmentProposalModel.updateOne(
    { ...scope, proposalId, active: true, status: 'pending' },
    { $set: { status: 'invalidated', active: false, updatedAt: now } },
  ).exec()
  return result.modifiedCount > 0
}

export async function expireAppointmentProposal(
  scope: ProposalScope,
  proposalId: string,
  now = new Date(),
): Promise<boolean> {
  const result = await AppointmentProposalModel.updateOne(
    {
      ...scope,
      proposalId,
      active: true,
      status: { $in: ['pending', 'confirming'] },
      expiresAt: { $lte: now },
    },
    { $set: { status: 'invalidated', active: false, updatedAt: now }, $unset: { claimToken: '' } },
  ).exec()
  return result.modifiedCount > 0
}
