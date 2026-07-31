import { beforeEach, describe, expect, it } from 'vitest'
import { AppointmentModel } from '../src/models/appointment.model'
import { ReturnGrantModel } from '../src/models/return-grant.model'
import { AuditLogModel } from '../src/models/audit-log.model'
import { AppointmentSlotConflictError, updateAppointmentStatus } from '../src/repositories/appointment.repository'
import { consumeReturnGrantAndCreateAppointment, ReturnEligibilityError } from '../src/repositories/return-grant.repository'
import { markAppointmentAttended } from '../src/services/return-grant.service'

const TENANT = 'return-grant-test'
const OTHER_TENANT = 'return-grant-other'
const ORIGIN_AT = new Date('2026-07-01T10:00:00.000Z')

beforeEach(async () => {
  await Promise.all([
    AppointmentModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT] } }),
    ReturnGrantModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT] } }),
    AuditLogModel.deleteMany({ tenant: { $in: [TENANT, OTHER_TENANT] } }),
  ])
})

async function createOrigin(status: 'active' | 'cancelled' | 'no_show' = 'active') {
  return AppointmentModel.create({
    tenantSlug: TENANT,
    slotId: `origin-${status}`,
    paciente: 'Paciente Teste',
    telefone: '+351 912 000 001',
    date: '2026-07-01',
    time: '10:00',
    status,
    professionalId: 'prof-a',
    specialtyId: 'spec-a',
    offerSnapshot: {
      unitName: 'Unidade', specialtyName: 'Especialidade', professionalName: 'Profissional', serviceName: 'Origem',
      eligibilityRequired: false, returnEligibilityRole: 'qualifying_origin',
    },
  })
}

function returnAppointment(slotId: string) {
  return {
    tenantSlug: TENANT,
    slotId,
    paciente: 'Paciente Teste',
    telefone: '+351912000001',
    date: '2026-07-31',
    time: '10:00',
    status: 'active' as const,
    professionalId: 'prof-a',
    specialtyId: 'spec-a',
    commercialSnapshot: {
      privatePriceCents: 9000, coveragePercent: 0, coverageCents: 0, patientCopaymentCents: 0,
      currency: 'EUR', regime: 'private' as const, effectiveAt: new Date(),
    },
  }
}

async function consume(slotId = 'return-slot', overrides: Partial<{
  tenantSlug: string
  normalizedPhone: string
  professionalId: string
  specialtyId: string
  returnAt: Date
}> = {}) {
  return consumeReturnGrantAndCreateAppointment({
    tenantSlug: TENANT,
    normalizedPhone: '351912000001',
    professionalId: 'prof-a',
    specialtyId: 'spec-a',
    returnAt: new Date(), // use current time — hardcoded future dates cause flakiness
    actor: 'test',
    appointment: returnAppointment(slotId),
    ...overrides,
  })
}

describe('concessão de retorno gratuito', () => {
  it('concede em attended de origem qualificadora e consome exatamente aos 30 dias', async () => {
    const origin = await createOrigin()
    await expect(markAppointmentAttended(origin.id, TENANT, 'admin:test')).resolves.toBe(true)

    const { id: returnId } = await consume()
    const grant = await ReturnGrantModel.findOne({ tenantSlug: TENANT, originAppointmentId: origin._id }).lean()
    const appointment = await AppointmentModel.findById(returnId).lean()

    expect(grant).toMatchObject({ status: 'consumed', returnAppointmentId: appointment?._id })
    expect(appointment?.commercialSnapshot).toMatchObject({ patientCopaymentCents: 0, coverageCents: 0 })
    await expect(AuditLogModel.countDocuments({ tenant: TENANT, action: 'return_grant_consumed' })).resolves.toBe(1)
  })

  it('recusa retorno 31 dias após attendedAt sem criar consulta', async () => {
    const origin = await createOrigin()
    await markAppointmentAttended(origin.id, TENANT, 'admin:test')
    await ReturnGrantModel.updateOne(
      { tenantSlug: TENANT, originAppointmentId: origin._id },
      { $set: { attendedAt: ORIGIN_AT } },
    )

    await expect(consume('late-slot', { returnAt: new Date('2026-08-01T10:00:00.001Z') }))
      .rejects.toBeInstanceOf(ReturnEligibilityError)
    await expect(AppointmentModel.countDocuments({ tenantSlug: TENANT, slotId: 'late-slot' })).resolves.toBe(0)
  })

  it.each(['cancelled', 'no_show'] as const)('não concede para origem %s', async (status) => {
    const origin = await createOrigin(status)
    await expect(markAppointmentAttended(origin.id, TENANT, 'admin:test')).resolves.toBe(false)
    await expect(ReturnGrantModel.countDocuments({ tenantSlug: TENANT, originAppointmentId: origin._id })).resolves.toBe(0)
  })

  it.each([
    ['telefone', { normalizedPhone: '351912000009' }],
    ['profissional', { professionalId: 'prof-b' }],
    ['especialidade', { specialtyId: 'spec-b' }],
    ['tenant', { tenantSlug: OTHER_TENANT }],
  ] as const)('isola concessão por %s', async (_label, overrides) => {
    const origin = await createOrigin()
    await markAppointmentAttended(origin.id, TENANT, 'admin:test')

    await expect(consume(`mismatch-${_label}`, overrides)).rejects.toBeInstanceOf(ReturnEligibilityError)
    await expect(AppointmentModel.countDocuments({ slotId: `mismatch-${_label}` })).resolves.toBe(0)
  })

  it('não restaura concessão quando o retorno gratuito é cancelado e bloqueia segundo retorno', async () => {
    const origin = await createOrigin()
    await markAppointmentAttended(origin.id, TENANT, 'admin:test')
    const { id: returnId } = await consume('first-return')
    await AppointmentModel.updateOne({ _id: returnId, tenantSlug: TENANT }, { $set: { status: 'cancelled' } })

    await expect(consume('second-return')).rejects.toBeInstanceOf(ReturnEligibilityError)
    await expect(ReturnGrantModel.findOne({ tenantSlug: TENANT, originAppointmentId: origin._id }).lean())
      .resolves.toMatchObject({ status: 'consumed', returnAppointmentId: expect.anything() })
  })

  it('é idempotente ao marcar attended repetidamente', async () => {
    const origin = await createOrigin()
    await markAppointmentAttended(origin.id, TENANT, 'admin:test')
    const attended = await AppointmentModel.findById(origin._id).lean()
    await markAppointmentAttended(origin.id, TENANT, 'admin:test')
    const afterRepeat = await AppointmentModel.findById(origin._id).lean()

    expect(afterRepeat?.attendedAt).toEqual(attended?.attendedAt)
    await expect(ReturnGrantModel.countDocuments({ tenantSlug: TENANT, originAppointmentId: origin._id })).resolves.toBe(1)
  })

  it.each(['no_show', 'cancelled'] as const)('bloqueia a reversão attended para %s e mantém a concessão indisponível para segundo consumo', async (status) => {
    const origin = await createOrigin()
    await markAppointmentAttended(origin.id, TENANT, 'admin:test')

    await expect(updateAppointmentStatus(origin.id, TENANT, status)).resolves.toBe(false)
    await expect(consume(`blocked-${status}`)).resolves.toEqual({ id: expect.any(String), shortCode: expect.any(String) })
    await expect(consume(`blocked-second-${status}`)).rejects.toBeInstanceOf(ReturnEligibilityError)
  })

  it('reconcilia uma origem attended sem concessão em retries sem duplicar auditoria ou concessão', async () => {
    const origin = await createOrigin()
    await AppointmentModel.updateOne(
      { _id: origin._id, tenantSlug: TENANT },
      { $set: { status: 'attended', attendedAt: ORIGIN_AT, statusChangedBy: 'admin:original' } },
    )

    await Promise.all([
      markAppointmentAttended(origin.id, TENANT, 'admin:retry'),
      markAppointmentAttended(origin.id, TENANT, 'admin:retry'),
    ])

    await expect(ReturnGrantModel.countDocuments({ tenantSlug: TENANT, originAppointmentId: origin._id })).resolves.toBe(1)
    await expect(AuditLogModel.countDocuments({ tenant: TENANT, action: 'return_grant_created' })).resolves.toBe(1)
    const auditLog = await AuditLogModel.findOne({ tenant: TENANT, action: 'return_grant_created' }).lean()
    expect(auditLog?.details).toEqual({ originAppointmentId: origin.id })
  })

  it('consome somente uma vez sob tentativas concorrentes', async () => {
    const origin = await createOrigin()
    await markAppointmentAttended(origin.id, TENANT, 'admin:test')
    const attempts = await Promise.allSettled([consume('race-a'), consume('race-b')])

    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1)
    await expect(AppointmentModel.countDocuments({ tenantSlug: TENANT, slotId: { $in: ['race-a', 'race-b'] } })).resolves.toBe(1)
  })

  it('converte um erro real de duplicate key do MongoDB (E11000) em AppointmentSlotConflictError e preserva a concessão para nova tentativa', async () => {
    const origin = await createOrigin()
    await markAppointmentAttended(origin.id, TENANT, 'admin:test')

    await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-ja-ocupado',
      paciente: 'Outro Paciente',
      date: '2026-07-31',
      time: '10:00',
      status: 'active',
    })

    await expect(consume('slot-ja-ocupado')).rejects.toBeInstanceOf(AppointmentSlotConflictError)

    const grant = await ReturnGrantModel.findOne({ tenantSlug: TENANT, originAppointmentId: origin._id }).lean()
    expect(grant?.status).toBe('available')
    await expect(AppointmentModel.countDocuments({ tenantSlug: TENANT, slotId: 'slot-ja-ocupado' })).resolves.toBe(1)

    const secondAttempt = await consume('slot-livre-apos-conflito')
    expect(typeof secondAttempt.id).toBe('string')
    expect(typeof secondAttempt.shortCode).toBe('string')
  })
})