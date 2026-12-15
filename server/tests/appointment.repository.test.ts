import { describe, it, expect, beforeEach, vi } from 'vitest'
import { AppointmentModel } from '../src/models/appointment.model'
import {
  AppointmentSlotConflictError,
  createAppointment,
  isSlotBooked,
  getBookedSlotIds,
  cancelAppointment,
  cancelAppointmentByDetails,
  claimWaitlistPromotion,
  listRecoverableWaitlistPromotions,
  updateWaitlistPromotion,
  completeWaitlistPromotionSource,
  getPatientHistory,
  getAppointmentsByPhone,
  listAppointments,
} from '../src/repositories/appointment.repository'

const TENANT = 'appointment-repository-test'
const OTHER_TENANT = 'appointment-repository-other-test'
const PAGINATION = { page: 1, limit: 20 }
const HISTORY_OTHER_TENANT = 'appointment-repository-history-other-test'
const EXTERNAL_SLOT_ID = 'appointment-repository-external-slot'

beforeEach(async () => {
  await AppointmentModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT, HISTORY_OTHER_TENANT] } })
})

describe('createAppointment', () => {
  it('creates a document and returns a non-empty string ID', async () => {
    const { id } = await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-2026-07-06-0900',
      paciente: 'João Silva',
      date: '2026-07-06',
      time: '09:00',
    })
    expect(typeof id).toBe('string')
    expect(id.length).toBeGreaterThan(0)
  })

  it('persists noShowScore, noShowRisk and noShowFactors when provided', async () => {
    const { id } = await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-2026-07-06-1000',
      paciente: 'Risco Alto',
      date: '2026-07-06',
      time: '10:00',
      noShowScore: 75,
      noShowRisk: 'high',
      noShowFactors: ['Histórico: 3 faltas', 'Horário de risco'],
    })
    const doc = await AppointmentModel.findById(id).lean().exec()
    expect(doc?.noShowScore).toBe(75)
    expect(doc?.noShowRisk).toBe('high')
    expect(doc?.noShowFactors).toEqual(['Histórico: 3 faltas', 'Horário de risco'])
  })

  it('persists canonical offer IDs and a partner insurance snapshot', async () => {
    const { id } = await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-2026-07-06-1030',
      paciente: 'Seguro Parceiro',
      date: '2026-07-06',
      time: '10:30',
      offerId: 'uc-dermatology-miguel-first',
      unitId: 'uc',
      specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo',
      serviceId: 'first-consultation',
      offerSnapshot: {
        unitName: 'UC Unidade Centro Lisboa',
        specialtyName: 'Dermatologia',
        professionalName: 'Dr Miguel Azevedo',
        serviceName: 'primeira consulta',
        eligibilityRequired: false,
      },
      commercialSnapshot: {
        privatePriceCents: 9500,
        coveragePercent: 70,
        coverageCents: 6650,
        patientCopaymentCents: 2850,
        currency: 'EUR',
        regime: 'partner_insurance',
        insurerId: 'vida-plena-premium',
        insurerName: 'VidaPlena Premium',
        effectiveAt: new Date('2026-07-01T00:00:00Z'),
      },
    })

    const doc = await AppointmentModel.findById(id).lean().exec()
    expect(doc).toMatchObject({
      offerId: 'uc-dermatology-miguel-first',
      unitId: 'uc',
      professionalId: 'miguel-azevedo',
      commercialSnapshot: {
        privatePriceCents: 9500,
        coveragePercent: 70,
        coverageCents: 6650,
        patientCopaymentCents: 2850,
        currency: 'EUR',
        regime: 'partner_insurance',
      },
    })
  })

  it('creates a document without noshow fields when omitted', async () => {
    const { id } = await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-2026-07-06-1100',
      paciente: 'Novo Paciente',
      date: '2026-07-06',
      time: '11:00',
    })
    const doc = await AppointmentModel.findById(id).lean().exec()
    expect(doc?.noShowScore).toBeUndefined()
    expect(doc?.noShowRisk).toBeUndefined()
  })

  it('throws a typed conflict when creating a second active appointment for the same slot and tenant', async () => {
    await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-2026-07-06-1130',
      paciente: 'Primeiro',
      date: '2026-07-06',
      time: '11:30',
    })

    await expect(
      createAppointment({
        tenantSlug: TENANT,
        slotId: 'slot-2026-07-06-1130',
        paciente: 'Segundo',
        date: '2026-07-06',
        time: '11:30',
      }),
    ).rejects.toBeInstanceOf(AppointmentSlotConflictError)
  })

  it('allows reusing the same slot after the previous appointment is cancelled', async () => {
    const { id } = await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-2026-07-06-1200',
      paciente: 'Paciente 1',
      date: '2026-07-06',
      time: '12:00',
    })

    await cancelAppointment(id, TENANT)

    const { id: replacementId } = await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-2026-07-06-1200',
      paciente: 'Paciente 2',
      date: '2026-07-06',
      time: '12:00',
    })

    expect(typeof replacementId).toBe('string')
    expect(replacementId.length).toBeGreaterThan(0)
  })
})

describe('isSlotBooked', () => {
  it('returns false when no active booking exists for the slot', async () => {
    expect(await isSlotBooked(TENANT, 'slot-free')).toBe(false)
  })

  it('returns true after an active booking is created', async () => {
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-2026-07-06-0900', paciente: 'Ana', date: '2026-07-06', time: '09:00' })
    expect(await isSlotBooked(TENANT, 'slot-2026-07-06-0900')).toBe(true)
  })

  it('returns false after the booking is cancelled', async () => {
    const { id } = await createAppointment({ tenantSlug: TENANT, slotId: 'slot-2026-07-06-0900', paciente: 'Ana', date: '2026-07-06', time: '09:00' })
    await cancelAppointment(id, TENANT)
    expect(await isSlotBooked(TENANT, 'slot-2026-07-06-0900')).toBe(false)
  })
})

describe('getBookedSlotIds', () => {
  it('returns only active slot IDs for the given tenant and date', async () => {
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-A', paciente: 'A', date: '2026-07-06', time: '09:00' })
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-B', paciente: 'B', date: '2026-07-06', time: '10:00' })
    const { id: idC } = await createAppointment({ tenantSlug: TENANT, slotId: 'slot-C', paciente: 'C', date: '2026-07-06', time: '11:00' })
    await cancelAppointment(idC, TENANT)

    const ids = await getBookedSlotIds(TENANT, '2026-07-06')
    expect(ids).toContain('slot-A')
    expect(ids).toContain('slot-B')
    expect(ids).not.toContain('slot-C')
  })

  it('does not return slots from a different tenant', async () => {
    await createAppointment({ tenantSlug: OTHER_TENANT, slotId: EXTERNAL_SLOT_ID, paciente: 'X', date: '2026-07-06', time: '09:00' })
    const ids = await getBookedSlotIds(TENANT, '2026-07-06')
    expect(ids).toHaveLength(0)
  })

  it('does not return slots from a different date', async () => {
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-X', paciente: 'X', date: '2026-07-07', time: '09:00' })
    const ids = await getBookedSlotIds(TENANT, '2026-07-06')
    expect(ids).toHaveLength(0)
  })
})

describe('cancelAppointment', () => {
  it('returns appointment details and marks it as cancelled', async () => {
    const { id } = await createAppointment({ tenantSlug: TENANT, slotId: 'slot-2026-07-06-0900', paciente: 'Maria', date: '2026-07-06', time: '09:00' })
    const result = await cancelAppointment(id, TENANT)
    expect(result).toMatchObject({ paciente: 'Maria', date: '2026-07-06', time: '09:00' })
    expect(typeof result?.shortCode).toBe('string')
    expect(result?.shortCode.length).toBeGreaterThan(0)
    expect(await isSlotBooked(TENANT, 'slot-2026-07-06-0900')).toBe(false)
  })

  it('persists promotion intent atomically with cancellation', async () => {
    const { id } = await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-durable-outbox',
      paciente: 'Maria',
      date: '2026-07-06',
      time: '09:00',
      offerId: 'offer-a',
      unitId: 'unit-a',
      specialtyId: 'specialty-a',
      professionalId: 'professional-a',
      serviceId: 'service-a',
    })

    await cancelAppointment(id, TENANT)
    const doc = await AppointmentModel.findOne({ _id: id, tenantSlug: TENANT }).lean().exec()

    expect(doc?.status).toBe('cancelled')
    expect(doc?.waitlistPromotion).toMatchObject({
      state: 'pending',
      sourceId: id,
      slotId: 'slot-durable-outbox',
      date: '2026-07-06',
      time: '09:00',
      offer: {
        offerId: 'offer-a',
        unitId: 'unit-a',
        specialtyId: 'specialty-a',
        professionalId: 'professional-a',
        serviceId: 'service-a',
      },
    })
  })

  it('claims promotion intents with tenant isolation and recovers expired worker leases', async () => {
    const { id } = await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-promotion-recovery',
      paciente: 'Maria',
      date: '2026-07-06',
      time: '09:00',
      offerId: 'offer-a',
      unitId: 'unit-a',
      specialtyId: 'specialty-a',
      professionalId: 'professional-a',
      serviceId: 'service-a',
    })
    await cancelAppointment(id, TENANT)
    const now = new Date()
    const leaseId = 'worker-one'

    expect(await claimWaitlistPromotion(OTHER_TENANT, id, 'wrong-tenant-worker', now, new Date(now.getTime() + 60_000))).toBeNull()
    const claimed = await claimWaitlistPromotion(
      TENANT,
      id,
      leaseId,
      now,
      new Date(now.getTime() + 60_000),
    )
    expect(claimed?.state).toBe('processing')
    const recoverable = await listRecoverableWaitlistPromotions(now)
    expect(recoverable.some((item) => item.promotion.sourceId === id)).toBe(false)

    const reclaimed = await claimWaitlistPromotion(
      TENANT,
      id,
      'worker-two',
      new Date(now.getTime() + 61_000),
      new Date(now.getTime() + 121_000),
    )
    expect(reclaimed?.state).toBe('processing')
    expect(await updateWaitlistPromotion(TENANT, id, 'worker-one', 'active', 'entry', new Date())).toBe(false)
    expect(await updateWaitlistPromotion(TENANT, id, 'worker-two', 'active', 'entry', new Date())).toBe(true)
    const activeRecoverable = await listRecoverableWaitlistPromotions(new Date())
    expect(activeRecoverable.some((item) => item.promotion.sourceId === id)).toBe(true)
    expect(await completeWaitlistPromotionSource(TENANT, id, 'completed')).toBe(true)
  })

  it('continues cancellation when Calendar enqueue throws', async () => {
    const { id } = await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-calendar-failure',
      paciente: 'Maria',
      date: '2026-07-06',
      time: '09:00',
      calendarSync: { status: 'synced', attempts: 0 },
    })
    const updateSpy = vi.spyOn(AppointmentModel, 'updateOne').mockImplementationOnce(
      (() => ({
        exec: () => Promise.reject(new Error('simulated Calendar queue failure')),
      })) as typeof AppointmentModel.updateOne,
    )

    try {
      const cancelled = await cancelAppointment(id, TENANT)

      expect(cancelled?.id).toBe(id)
      expect(await AppointmentModel.findOne({ _id: id, tenantSlug: TENANT }).select('status').lean()).toMatchObject({
        status: 'cancelled',
      })
    } finally {
      updateSpy.mockRestore()
    }
  })

  it('returns null for an ID that does not exist', async () => {
    expect(await cancelAppointment('507f1f77bcf86cd799439011', TENANT)).toBeNull()
  })

  it('returns null for a malformed ObjectId (and no matching shortCode)', async () => {
    expect(await cancelAppointment('not-an-id', TENANT)).toBeNull()
  })

  it('cancels an appointment by shortCode when the ID is not a valid ObjectId', async () => {
    const { shortCode } = await createAppointment({ tenantSlug: TENANT, slotId: 'slot-2026-07-06-1400', paciente: 'Sofia', date: '2026-07-06', time: '14:00' })
    const result = await cancelAppointment(shortCode, TENANT)
    expect(result).toMatchObject({ paciente: 'Sofia', date: '2026-07-06', time: '14:00', shortCode })
    expect(await isSlotBooked(TENANT, 'slot-2026-07-06-1400')).toBe(false)
  })

  it('returns null when tenantSlug does not match', async () => {
    const { id } = await createAppointment({ tenantSlug: TENANT, slotId: 'slot-2026-07-06-0900', paciente: 'Carlos', date: '2026-07-06', time: '09:00' })
    expect(await cancelAppointment(id, 'wrong-tenant')).toBeNull()
  })
})

describe('cancelAppointmentByDetails', () => {
  it('returns the canonical offer selection from the cancelled appointment', async () => {
    await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-details-canonical',
      paciente: 'Maria',
      date: '2026-07-06',
      time: '09:00',
      offerId: 'uc-dermatology-miguel-first',
      unitId: 'uc',
      specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo',
      serviceId: 'first-consultation',
    })

    const result = await cancelAppointmentByDetails('Maria', '2026-07-06', '09:00', TENANT)

    expect(result).toMatchObject({
      paciente: 'Maria',
      offer: {
        offerId: 'uc-dermatology-miguel-first', unitId: 'uc', specialtyId: 'dermatology',
        professionalId: 'miguel-azevedo', serviceId: 'first-consultation',
      },
    })
  })
})

describe('getPatientHistory', () => {
  it('returns all zeros for a patient with no history', async () => {
    const h = await getPatientHistory('Novo Paciente', TENANT)
    expect(h).toEqual({ total: 0, noShows: 0, cancellations: 0, recentCancellations: 0 })
  })

  it('counts attended, no_show and cancelled statuses', async () => {
    await AppointmentModel.create({ tenantSlug: TENANT, slotId: 'a1', paciente: 'João', date: '2026-01-01', time: '09:00', status: 'attended' })
    await AppointmentModel.create({ tenantSlug: TENANT, slotId: 'a2', paciente: 'João', date: '2026-01-02', time: '09:00', status: 'no_show' })
    await AppointmentModel.create({ tenantSlug: TENANT, slotId: 'a3', paciente: 'João', date: '2026-01-03', time: '09:00', status: 'cancelled' })

    const h = await getPatientHistory('João', TENANT)
    expect(h.total).toBe(3)
    expect(h.noShows).toBe(1)
    expect(h.cancellations).toBe(1)
  })

  it('does not cross tenant boundaries', async () => {
    await AppointmentModel.create({ tenantSlug: HISTORY_OTHER_TENANT, slotId: 'x1', paciente: 'João', date: '2026-01-01', time: '09:00', status: 'no_show' })
    const h = await getPatientHistory('João', TENANT)
    expect(h.total).toBe(0)
  })

  it('does not count active appointments in total', async () => {
    await createAppointment({ tenantSlug: TENANT, slotId: 's1', paciente: 'João', date: '2026-07-06', time: '09:00' })
    const h = await getPatientHistory('João', TENANT)
    expect(h.total).toBe(0)
  })
})

describe('getAppointmentsByPhone', () => {
  it('finds appointments booked under different patient names, as long as the phone matches', async () => {
    // Bug corrigido: identidade do paciente resolvida pelo telefone verificado, não pelo nome —
    // um mesmo paciente pode escrever o nome de forma diferente entre marcações (apelido, erro
    // de digitação, nome de familiar), e o telefone é a chave de identidade fiável.
    await createAppointment({
      tenantSlug: TENANT, slotId: 'phone-1', paciente: 'Eduardo Silva', date: '2026-07-01', time: '09:00', telefone: '+351912000000',
    })
    await createAppointment({
      tenantSlug: TENANT, slotId: 'phone-2', paciente: 'Edu', date: '2026-07-10', time: '10:00', telefone: '+351912000000',
    })

    const result = await getAppointmentsByPhone('+351912000000', TENANT)
    expect(result).toHaveLength(2)
    expect(result.map((r) => r.paciente).sort()).toEqual(['Edu', 'Eduardo Silva'])
  })

  it('does not match a different phone number, even with the exact same patient name', async () => {
    await createAppointment({
      tenantSlug: TENANT, slotId: 'phone-3', paciente: 'Mesmo Nome', date: '2026-07-01', time: '09:00', telefone: '+351912000001',
    })

    const result = await getAppointmentsByPhone('+351912000002', TENANT)
    expect(result).toHaveLength(0)
  })

  it('respects the status filter', async () => {
    await createAppointment({
      tenantSlug: TENANT, slotId: 'phone-4', paciente: 'Filtro Status', date: '2026-07-01', time: '09:00', telefone: '+351912000003',
    })

    const active = await getAppointmentsByPhone('+351912000003', TENANT, { status: 'active' })
    expect(active).toHaveLength(1)
    const cancelled = await getAppointmentsByPhone('+351912000003', TENANT, { status: 'cancelled' })
    expect(cancelled).toHaveLength(0)
  })

  it('does not cross tenant boundaries', async () => {
    await createAppointment({
      tenantSlug: HISTORY_OTHER_TENANT, slotId: 'phone-5', paciente: 'Outro Tenant', date: '2026-07-01', time: '09:00', telefone: '+351912000004',
    })

    const result = await getAppointmentsByPhone('+351912000004', TENANT)
    expect(result).toHaveLength(0)
  })
})

describe('listAppointments', () => {
  it('returns appointments sorted by date and time', async () => {
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-b', paciente: 'B', date: '2026-07-06', time: '10:00' })
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-a', paciente: 'A', date: '2026-07-06', time: '09:00' })

    const { appointments: result } = await listAppointments(TENANT, {}, PAGINATION)
    expect(result[0]?.paciente).toBe('A')
    expect(result[1]?.paciente).toBe('B')
  })

  it('filters by date', async () => {
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-1', paciente: 'Dia1', date: '2026-07-06', time: '09:00' })
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-2', paciente: 'Dia2', date: '2026-07-07', time: '09:00' })

    const { appointments: result } = await listAppointments(TENANT, { dateFrom: '2026-07-06', dateTo: '2026-07-06' }, PAGINATION)
    expect(result).toHaveLength(1)
    expect(result[0]?.paciente).toBe('Dia1')
  })

  it('filters by date range', async () => {
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-a', paciente: 'A', date: '2026-07-05', time: '09:00' })
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-b', paciente: 'B', date: '2026-07-06', time: '09:00' })
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-c', paciente: 'C', date: '2026-07-07', time: '09:00' })
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-d', paciente: 'D', date: '2026-07-08', time: '09:00' })

    const { appointments: result } = await listAppointments(TENANT, { dateFrom: '2026-07-06', dateTo: '2026-07-07' }, PAGINATION)
    expect(result).toHaveLength(2)
    expect(result.map((r) => r.paciente)).toEqual(['B', 'C'])
  })

  it('returns all when no date filter is set', async () => {
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-x', paciente: 'X', date: '2026-07-06', time: '09:00' })
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-y', paciente: 'Y', date: '2026-07-10', time: '09:00' })
    expect((await listAppointments(TENANT, {}, PAGINATION)).appointments).toHaveLength(2)
  })

  it('includes noShowScore, noShowRisk and noShowFactors in returned documents', async () => {
    await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-risk',
      paciente: 'Paciente Risco',
      date: '2026-07-08',
      time: '09:00',
      noShowScore: 60,
      noShowRisk: 'medium',
      noShowFactors: ['factor-a'],
    })

    const { appointments: result } = await listAppointments(TENANT, { dateFrom: '2026-07-08', dateTo: '2026-07-08' }, PAGINATION)
    expect(result).toHaveLength(1)
    expect(result[0]?.noShowScore).toBe(60)
    expect(result[0]?.noShowRisk).toBe('medium')
    expect(result[0]?.noShowFactors).toEqual(['factor-a'])
  })

  it('returns empty noshow fields for appointments without risk data', async () => {
    await createAppointment({ tenantSlug: TENANT, slotId: 'slot-no-risk', paciente: 'Sem Risco', date: '2026-07-09', time: '09:00' })
    const { appointments: result } = await listAppointments(TENANT, { dateFrom: '2026-07-09', dateTo: '2026-07-09' }, PAGINATION)
    expect(result[0]?.noShowScore).toBeUndefined()
    expect(result[0]?.noShowRisk).toBeUndefined()
  })

  it('includes unidade and offerSnapshot (especialidade/médico/unidade) in returned documents', async () => {
    await createAppointment({
      tenantSlug: TENANT,
      slotId: 'slot-offer-snapshot',
      paciente: 'Paciente Catálogo',
      date: '2026-07-10',
      time: '09:00',
      unidade: 'Unidade Centro',
      offerId: 'uc-dermatology-miguel-first',
      unitId: 'uc',
      specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo',
      serviceId: 'first-consultation',
      offerSnapshot: {
        unitName: 'UC Unidade Centro Lisboa',
        specialtyName: 'Dermatologia',
        professionalName: 'Dr Miguel Azevedo',
        serviceName: 'primeira consulta',
        eligibilityRequired: false,
      },
    })

    const { appointments: result } = await listAppointments(TENANT, { dateFrom: '2026-07-10', dateTo: '2026-07-10' }, PAGINATION)
    expect(result).toHaveLength(1)
    expect(result[0]?.unidade).toBe('Unidade Centro')
    expect(result[0]?.offerSnapshot).toMatchObject({
      unitName: 'UC Unidade Centro Lisboa',
      specialtyName: 'Dermatologia',
      professionalName: 'Dr Miguel Azevedo',
    })
  })

  it('does not cross tenant boundaries', async () => {
    await createAppointment({ tenantSlug: OTHER_TENANT, slotId: EXTERNAL_SLOT_ID, paciente: 'Outro', date: '2026-07-06', time: '09:00' })
    const { appointments: result } = await listAppointments(TENANT, {}, PAGINATION)
    expect(result).toHaveLength(0)
  })
})
