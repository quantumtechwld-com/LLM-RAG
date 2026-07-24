import { describe, it, expect, beforeEach } from 'vitest'
import { AppointmentModel } from '../src/models/appointment.model'
import { ProfessionalAbsenceModel } from '../src/models/professional-absence.model'
import { WaitlistModel } from '../src/models/waitlist.model'
import {
  createProfessionalAbsence,
  listProfessionalAbsences,
  removeProfessionalAbsence,
} from '../src/services/professional-absence.service'

const TENANT = 'absence-service-test'

beforeEach(async () => {
  await Promise.all([
    AppointmentModel.deleteMany({ tenantSlug: TENANT }),
    ProfessionalAbsenceModel.deleteMany({ tenantSlug: TENANT }),
    WaitlistModel.deleteMany({ tenantSlug: TENANT }),
  ])
})

describe('createProfessionalAbsence', () => {
  it('creates the absence record and reports zero cancelled appointments when none overlap', async () => {
    const result = await createProfessionalAbsence({
      tenantSlug: TENANT,
      professionalId: 'prof-a',
      dateFrom: '2026-08-01',
      dateTo: '2026-08-10',
      createdBy: 'admin@example.com',
    })

    expect(result.absence.professionalId).toBe('prof-a')
    expect(result.cancelledAppointments).toBe(0)
  })

  it('cancels active appointments for the professional within the date range and reports the count', async () => {
    await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-1',
      paciente: 'Ana',
      telefone: '+351900000001',
      date: '2026-08-05',
      time: '09:00',
      status: 'active',
      professionalId: 'prof-a',
    })
    await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-2',
      paciente: 'Bruno',
      date: '2026-08-20', // fora do intervalo — não deve ser cancelada
      time: '09:00',
      status: 'active',
      professionalId: 'prof-a',
    })
    await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-3',
      paciente: 'Carla',
      date: '2026-08-06',
      time: '09:00',
      status: 'attended', // já não está activa — não deve ser recontada
      professionalId: 'prof-a',
    })

    const result = await createProfessionalAbsence({
      tenantSlug: TENANT,
      professionalId: 'prof-a',
      dateFrom: '2026-08-01',
      dateTo: '2026-08-10',
      createdBy: 'admin@example.com',
    })

    expect(result.cancelledAppointments).toBe(1)

    const cancelled = await AppointmentModel.findOne({ tenantSlug: TENANT, slotId: 'slot-1' }).lean()
    expect(cancelled?.status).toBe('cancelled')

    const untouched = await AppointmentModel.findOne({ tenantSlug: TENANT, slotId: 'slot-2' }).lean()
    expect(untouched?.status).toBe('active')
  })

  it('adds the cancelled appointment\'s own patient to the waitlist when the appointment has offer data', async () => {
    await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-with-offer',
      paciente: 'Diana',
      telefone: '+351900000009',
      date: '2026-08-05',
      time: '09:00',
      status: 'active',
      offerId: 'uc-dermatology-prof-a-first',
      unitId: 'uc',
      specialtyId: 'dermatology',
      professionalId: 'prof-a',
      serviceId: 'first-consultation',
    })
    const preexisting = await WaitlistModel.create({
      tenantSlug: TENANT, paciente: 'OutroPaciente', telefone: '+351900000010', status: 'waiting',
      unitId: 'uc', specialtyId: 'dermatology', professionalId: 'prof-a', serviceId: 'first-consultation',
    })

    const result = await createProfessionalAbsence({
      tenantSlug: TENANT,
      professionalId: 'prof-a',
      dateFrom: '2026-08-01',
      dateTo: '2026-08-10',
      createdBy: 'admin@example.com',
    })

    expect(result.cancelledAppointments).toBe(1)
    expect(result.waitlistNotified).toBe(1)

    // A entrada pré-existente na waitlist NÃO deve ser tocada — não há vaga real libertada
    // pela ausência do profissional, por isso não faz sentido promovê-la.
    expect((await WaitlistModel.findById(preexisting._id).lean())?.status).toBe('waiting')

    // O próprio paciente cancelado (Diana) é que deve ter sido adicionado à waitlist.
    const dianaEntry = await WaitlistModel.findOne({ tenantSlug: TENANT, paciente: 'Diana' }).lean()
    expect(dianaEntry).not.toBeNull()
    expect(dianaEntry?.status).toBe('waiting')
    expect(dianaEntry?.telefone).toBe('+351900000009')
    expect(dianaEntry?.unitId).toBe('uc')
    expect(dianaEntry?.specialtyId).toBe('dermatology')
    expect(dianaEntry?.professionalId).toBe('prof-a')
    expect(dianaEntry?.serviceId).toBe('first-consultation')
  })

  it('does not add to the waitlist when the cancelled appointment has no phone or no offer data', async () => {
    await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-no-offer',
      paciente: 'SemOferta',
      telefone: '+351900000099',
      date: '2026-08-05',
      time: '09:00',
      status: 'active',
      professionalId: 'prof-a',
      // sem offerId/unitId/specialtyId/serviceId
    })

    const result = await createProfessionalAbsence({
      tenantSlug: TENANT,
      professionalId: 'prof-a',
      dateFrom: '2026-08-01',
      dateTo: '2026-08-10',
      createdBy: 'admin@example.com',
    })

    expect(result.cancelledAppointments).toBe(1)
    expect(result.waitlistNotified).toBe(0)
    expect(await WaitlistModel.findOne({ tenantSlug: TENANT, paciente: 'SemOferta' }).lean()).toBeNull()
  })
})

describe('listProfessionalAbsences', () => {
  it('returns absences created for the tenant', async () => {
    await createProfessionalAbsence({
      tenantSlug: TENANT,
      professionalId: 'prof-a',
      dateFrom: '2026-08-01',
      dateTo: '2026-08-10',
      createdBy: 'admin@example.com',
    })

    const { absences: result } = await listProfessionalAbsences(TENANT, { page: 1, limit: 20 })

    expect(result).toHaveLength(1)
    expect(result[0]?.professionalId).toBe('prof-a')
  })
})

describe('removeProfessionalAbsence', () => {
  it('removes an existing absence and returns true', async () => {
    const { absence } = await createProfessionalAbsence({
      tenantSlug: TENANT,
      professionalId: 'prof-a',
      dateFrom: '2026-08-01',
      dateTo: '2026-08-10',
      createdBy: 'admin@example.com',
    })

    const removed = await removeProfessionalAbsence(TENANT, absence.id)

    expect(removed).toBe(true)
    expect((await listProfessionalAbsences(TENANT, { page: 1, limit: 20 })).absences).toHaveLength(0)
  })

  it('returns false for a non-existent id', async () => {
    const removed = await removeProfessionalAbsence(TENANT, '507f1f77bcf86cd799439011')
    expect(removed).toBe(false)
  })
})
