import { describe, it, expect, beforeEach } from 'vitest'
import { Types } from 'mongoose'
import { WaitlistModel } from '../src/models/waitlist.model'
import {
  addToWaitlist,
  getNextInQueue,
  getNextEligibleInQueue,
  findActiveWaitlistEntriesForOffer,
  markNotified,
  getWaitlist,
  getWaitlistCount,
  assignNextWaitlistOffer,
  claimWaitlistOfferByCode,
  getExpiredWaitlistOffers,
  retireWaitlistOfferWithAttempt,
  expireWaitlistOffer,
  resetWaitlistOfferAfterDeliveryFailure,
} from '../src/repositories/waitlist.repository'

const TENANT = 'test-tenant'
const OTHER_TENANT = 'other-tenant'

beforeEach(async () => {
  await WaitlistModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT] } })
})

describe('addToWaitlist', () => {
  it('creates an entry with status waiting and returns a string ID', async () => {
    const id = await addToWaitlist({ tenantSlug: TENANT, paciente: 'Ana', telefone: '+351900000001' })
    expect(typeof id).toBe('string')
    expect(id.length).toBeGreaterThan(0)
    const doc = await WaitlistModel.findById(id).lean()
    expect(doc?.status).toBe('waiting')
    expect(doc?.paciente).toBe('Ana')
  })

  it('persists optional dataPref', async () => {
    const id = await addToWaitlist({ tenantSlug: TENANT, paciente: 'Pedro', telefone: '+351900000002', dataPref: '2026-07-10' })
    const doc = await WaitlistModel.findById(id).lean()
    expect(doc?.dataPref).toBe('2026-07-10')
  })

  it('persists a normalizedPhone stripped of non-digit characters', async () => {
    const id = await addToWaitlist({ tenantSlug: TENANT, paciente: 'Rita', telefone: '+351 900-000-003' })
    const doc = await WaitlistModel.findById(id).lean()
    expect(doc?.normalizedPhone).toBe('351900000003')
  })
})

describe('getNextInQueue', () => {
  it('returns null for an empty queue', async () => {
    expect(await getNextInQueue(TENANT)).toBeNull()
  })

  it('returns the oldest waiting entry (FIFO order)', async () => {
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'Primeiro', telefone: '+1', status: 'waiting', createdAt: new Date('2026-01-01T10:00:00Z') })
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'Segundo', telefone: '+2', status: 'waiting', createdAt: new Date('2026-01-01T11:00:00Z') })
    const next = await getNextInQueue(TENANT)
    expect(next?.paciente).toBe('Primeiro')
  })

  it('does not return notified entries', async () => {
    const id = await addToWaitlist({ tenantSlug: TENANT, paciente: 'Notificado', telefone: '+1' })
    await markNotified(id)
    expect(await getNextInQueue(TENANT)).toBeNull()
  })

  it('returns entries without dataPref when filtering by date', async () => {
    await addToWaitlist({ tenantSlug: TENANT, paciente: 'Qualquer', telefone: '+1' })
    const next = await getNextInQueue(TENANT, '2026-07-10')
    expect(next?.paciente).toBe('Qualquer')
  })

  it('returns matching dataPref entries when filtering by date', async () => {
    await addToWaitlist({ tenantSlug: TENANT, paciente: 'DiaEspecifico', telefone: '+1', dataPref: '2026-07-10' })
    const next = await getNextInQueue(TENANT, '2026-07-10')
    expect(next?.paciente).toBe('DiaEspecifico')
  })

  it('does not cross tenant boundaries', async () => {
    await addToWaitlist({ tenantSlug: OTHER_TENANT, paciente: 'X', telefone: '+1' })
    expect(await getNextInQueue(TENANT)).toBeNull()
  })
})

describe('getNextEligibleInQueue', () => {
  const targetOffer = {
    offerId: 'uc-dermatology-miguel-first',
    unitId: 'uc',
    specialtyId: 'dermatology',
    professionalId: 'miguel-azevedo',
    serviceId: 'first-consultation',
  }

  it('does not select an entry from another unit without consent', async () => {
    await addToWaitlist({
      tenantSlug: TENANT,
      paciente: 'Sem Consentimento',
      telefone: '+1',
      offer: { ...targetOffer, offerId: 'un-dermatology-miguel-first', unitId: 'un' },
      acceptAnyEligibleUnit: false,
    })

    expect(await getNextEligibleInQueue(TENANT, targetOffer)).toBeNull()
  })

  it('selects an entry from another eligible unit only when consent is recorded', async () => {
    await addToWaitlist({
      tenantSlug: TENANT,
      paciente: 'Com Consentimento',
      telefone: '+1',
      offer: { ...targetOffer, offerId: 'un-dermatology-miguel-first', unitId: 'un' },
      acceptAnyEligibleUnit: true,
    })

    const next = await getNextEligibleInQueue(TENANT, targetOffer)
    expect(next?.paciente).toBe('Com Consentimento')
  })

  it('skips an older incompatible entry and selects the compatible one', async () => {
    await addToWaitlist({
      tenantSlug: TENANT,
      paciente: 'Incompativel',
      telefone: '+1',
      offer: { ...targetOffer, specialtyId: 'psychology' },
    })
    await addToWaitlist({ tenantSlug: TENANT, paciente: 'Compativel', telefone: '+2', offer: targetOffer })

    const next = await getNextEligibleInQueue(TENANT, targetOffer, '2026-07-10')

    expect(next?.paciente).toBe('Compativel')
  })
})

describe('markNotified', () => {
  it('sets the entry status to notified', async () => {
    const id = await addToWaitlist({ tenantSlug: TENANT, paciente: 'Test', telefone: '+1' })
    await markNotified(id)
    const doc = await WaitlistModel.findById(id).lean()
    expect(doc?.status).toBe('notified')
  })

  it('resolves without throwing for a malformed ID', async () => {
    await expect(markNotified('invalid-id')).resolves.toBeUndefined()
  })
})

describe('getWaitlist', () => {
  it('returns all entries for the tenant sorted by createdAt ascending', async () => {
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'A', telefone: '+1', status: 'waiting', createdAt: new Date('2026-01-01T10:00:00Z') })
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'B', telefone: '+2', status: 'waiting', createdAt: new Date('2026-01-01T11:00:00Z') })
    const { entries: list } = await getWaitlist(TENANT)
    expect(list).toHaveLength(2)
    expect(list[0]?.paciente).toBe('A')
    expect(list[1]?.paciente).toBe('B')
  })

  it('returns entries of all statuses', async () => {
    await addToWaitlist({ tenantSlug: TENANT, paciente: 'Waiting', telefone: '+1' })
    const id = await addToWaitlist({ tenantSlug: TENANT, paciente: 'Notified', telefone: '+2' })
    await markNotified(id)
    const { entries: list } = await getWaitlist(TENANT)
    expect(list).toHaveLength(2)
  })

  it('does not cross tenant boundaries', async () => {
    await addToWaitlist({ tenantSlug: OTHER_TENANT, paciente: 'X', telefone: '+1' })
    expect((await getWaitlist(TENANT)).entries).toHaveLength(0)
  })
})

describe('getWaitlistCount', () => {
  it('counts only waiting and notified entries, excluding booked and cancelled', async () => {
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'Waiting', telefone: '+1', status: 'waiting' })
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'Notified', telefone: '+2', status: 'notified' })
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'Booked', telefone: '+3', status: 'booked' })
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'Cancelled', telefone: '+4', status: 'cancelled' })

    expect(await getWaitlistCount(TENANT)).toBe(2)
  })

  describe('automated waitlist offer persistence', () => {
    const offer = {
      offerId: 'offer-auto',
      unitId: 'unit-auto',
      specialtyId: 'specialty-auto',
      professionalId: 'professional-auto',
      serviceId: 'service-auto',
    }
    const assignment = {
      tenantSlug: TENANT,
      offer,
      date: '2026-07-10',
      time: '09:00',
      slotId: 'slot-2026-07-10-0900-professional-auto',
      codeHash: 'keyed-hash-value',
      expiresAt: new Date(Date.now() + 15 * 60_000),
    }

    it('atribui uma única oferta pendente para o mesmo slot em chamadas concorrentes', async () => {
      await addToWaitlist({
        tenantSlug: TENANT,
        paciente: 'Ana',
        telefone: '+351900000004',
        offer,
      })

      const assigned = await Promise.all([
        assignNextWaitlistOffer(assignment),
        assignNextWaitlistOffer({ ...assignment, codeHash: 'different-hash' }),
      ])

      expect(assigned.filter(Boolean)).toHaveLength(1)
      expect(await WaitlistModel.countDocuments({ tenantSlug: TENANT, status: 'notified' })).toBe(1)
      expect(await WaitlistModel.countDocuments({ tenantSlug: TENANT, status: 'active' })).toBe(0)
    })

    it('exclui da rotação o registo que recusou ou falhou no envio', async () => {
      const entryId = await addToWaitlist({
        tenantSlug: TENANT,
        paciente: 'Já notificado',
        telefone: '+351900000008',
        offer,
      })

      await expect(
        assignNextWaitlistOffer({
          ...assignment,
          excludedEntryIds: [entryId],
        }),
      ).resolves.toBeNull()
    })

    it('persiste tentativas por entrada e vaga, sem bloquear uma vaga futura distinta', async () => {
      const previouslyAttemptedId = new Types.ObjectId()
      await WaitlistModel.create({
        _id: previouslyAttemptedId,
        tenantSlug: TENANT,
        paciente: 'Já recusou esta vaga',
        telefone: '+351900000009',
        ...offer,
        status: 'waiting',
        promotionAttempts: [{ sourceId: 'vacancy-A', reason: 'declined' }],
      })
      await WaitlistModel.create({
        tenantSlug: TENANT,
        paciente: 'Próximo paciente',
        telefone: '+351900000010',
        ...offer,
        status: 'waiting',
      })

      const sameVacancy = await assignNextWaitlistOffer({
        ...assignment,
        promotionSourceId: 'vacancy-A',
      })
      expect(sameVacancy?.paciente).toBe('Próximo paciente')

      await WaitlistModel.updateOne(
        { _id: previouslyAttemptedId, tenantSlug: TENANT },
        { $set: { status: 'waiting' } },
      )
      const futureVacancy = await assignNextWaitlistOffer({
        ...assignment,
        slotId: 'slot-future-vacancy',
        promotionSourceId: 'vacancy-B',
      })
      expect(futureVacancy?.paciente).toBe('Já recusou esta vaga')
    })

    it('persists a refusal atomically with releasing the offer and isolates by tenant', async () => {
      const entryId = new Types.ObjectId()
      await WaitlistModel.create({
        _id: entryId,
        tenantSlug: TENANT,
        paciente: 'Recusou',
        telefone: '+351900000011',
        ...offer,
        status: 'notified',
        promotionSourceId: 'vacancy-refused',
        offerClaimId: 'claim-refusal',
        offerCodeHash: 'secret-hash',
        offerExpiresAt: new Date(Date.now() + 60_000),
        offeredSlotId: assignment.slotId,
        offeredDate: assignment.date,
        offeredTime: assignment.time,
        offeredOfferId: offer.offerId,
      })

      expect(
        await retireWaitlistOfferWithAttempt({
          tenantSlug: OTHER_TENANT,
          entryId: entryId.toString(),
          claimId: 'claim-refusal',
          sourceId: 'vacancy-refused',
          reason: 'declined',
        }),
      ).toBe(false)
      expect(
        await retireWaitlistOfferWithAttempt({
          tenantSlug: TENANT,
          entryId: entryId.toString(),
          claimId: 'claim-refusal',
          sourceId: 'vacancy-refused',
          reason: 'declined',
        }),
      ).toBe(true)

      const persisted = await WaitlistModel.findById(entryId).lean().exec()
      expect(persisted?.status).toBe('waiting')
      expect(persisted?.promotionAttempts).toEqual([
        { sourceId: 'vacancy-refused', reason: 'declined' },
      ])
      expect(persisted?.offerCodeHash).toBeUndefined()
    })

    it('records an expiry attempt so a later promotion of the same vacancy skips the patient', async () => {
      const entryId = new Types.ObjectId()
      await WaitlistModel.create({
        _id: entryId,
        tenantSlug: TENANT,
        paciente: 'Expirou',
        telefone: '+351900000012',
        ...offer,
        status: 'notified',
        promotionSourceId: 'vacancy-expired',
        offerExpiresAt: new Date(Date.now() - 1_000),
        offeredSlotId: assignment.slotId,
        offeredDate: assignment.date,
        offeredTime: assignment.time,
        offeredOfferId: offer.offerId,
      })

      expect(
        await expireWaitlistOffer(
          TENANT,
          entryId.toString(),
          new Date(),
          'vacancy-expired',
        ),
      ).toBe(true)
      const persisted = await WaitlistModel.findById(entryId).lean().exec()
      expect(persisted?.promotionAttempts).toContainEqual({
        sourceId: 'vacancy-expired',
        reason: 'expired',
      })
    })

    it('persists SMS delivery failure against the same vacancy', async () => {
      const entryId = new Types.ObjectId()
      await WaitlistModel.create({
        _id: entryId,
        tenantSlug: TENANT,
        paciente: 'SMS falhou',
        telefone: '+351900000013',
        ...offer,
        status: 'notified',
        promotionSourceId: 'vacancy-sms-failed',
        offerCodeHash: 'delivery-hash',
        offerExpiresAt: new Date(Date.now() + 60_000),
        offeredSlotId: assignment.slotId,
        offeredDate: assignment.date,
        offeredTime: assignment.time,
        offeredOfferId: offer.offerId,
      })

      expect(
        await resetWaitlistOfferAfterDeliveryFailure(
          TENANT,
          entryId.toString(),
          'delivery-hash',
          'vacancy-sms-failed',
          'sms_failed',
        ),
      ).toBe(true)
      const persisted = await WaitlistModel.findById(entryId).lean().exec()
      expect(persisted?.status).toBe('waiting')
      expect(persisted?.promotionAttempts).toContainEqual({
        sourceId: 'vacancy-sms-failed',
        reason: 'sms_failed',
      })
    })

    it('permite reivindicação atómica de um código apenas uma vez', async () => {
      await WaitlistModel.create({
        tenantSlug: TENANT,
        paciente: 'Rita',
        telefone: '+351900000005',
        ...offer,
        status: 'notified',
        offerCodeHash: 'hash-once',
        offerExpiresAt: new Date(Date.now() + 60_000),
        offeredSlotId: assignment.slotId,
        offeredDate: assignment.date,
        offeredTime: assignment.time,
        offeredOfferId: offer.offerId,
      })
      const now = new Date()
      const [first, second] = await Promise.all([
        claimWaitlistOfferByCode({
          tenantSlug: TENANT,
          codeHash: 'hash-once',
          claimId: 'claim-one',
          now,
          claimExpiresAt: new Date(now.getTime() + 60_000),
        }),
        claimWaitlistOfferByCode({
          tenantSlug: TENANT,
          codeHash: 'hash-once',
          claimId: 'claim-two',
          now,
          claimExpiresAt: new Date(now.getTime() + 60_000),
        }),
      ])

      expect([first, second].filter(Boolean)).toHaveLength(1)
    })

    it('não permite reivindicar um código pertencente a outro tenant', async () => {
      await WaitlistModel.create({
        tenantSlug: OTHER_TENANT,
        paciente: 'Outro tenant',
        telefone: '+351900000006',
        ...offer,
        status: 'notified',
        offerCodeHash: 'tenant-hash',
        offerExpiresAt: new Date(Date.now() + 60_000),
        offeredSlotId: assignment.slotId,
        offeredDate: assignment.date,
        offeredTime: assignment.time,
        offeredOfferId: offer.offerId,
      })
      const now = new Date()

      await expect(
        claimWaitlistOfferByCode({
          tenantSlug: TENANT,
          codeHash: 'tenant-hash',
          claimId: 'wrong-tenant',
          now,
          claimExpiresAt: new Date(now.getTime() + 60_000),
        }),
      ).resolves.toBeNull()
    })

    it('expõe apenas ofertas expiradas para processamento de rotação', async () => {
      await WaitlistModel.create({
        tenantSlug: TENANT,
        paciente: 'Expirado',
        telefone: '+351900000007',
        ...offer,
        status: 'notified',
        offerCodeHash: 'expired-hash',
        offerExpiresAt: new Date(Date.now() - 1_000),
        offeredSlotId: assignment.slotId,
        offeredDate: assignment.date,
        offeredTime: assignment.time,
        offeredOfferId: offer.offerId,
      })

      const expired = await getExpiredWaitlistOffers(new Date())
      expect(expired.map((entry) => entry.paciente)).toContain('Expirado')
      expect(expired[0]?.tenantSlug).toBe(TENANT)
    })
  })

  it('returns 0 when there are no active entries', async () => {
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'Booked', telefone: '+1', status: 'booked' })
    expect(await getWaitlistCount(TENANT)).toBe(0)
  })

  it('does not cross tenant boundaries', async () => {
    await WaitlistModel.create({ tenantSlug: OTHER_TENANT, paciente: 'X', telefone: '+1', status: 'waiting' })
    expect(await getWaitlistCount(TENANT)).toBe(0)
  })
})
