import { describe, it, expect, beforeEach } from 'vitest'
import { WaitlistModel } from '../src/models/waitlist.model'
import {
  addToWaitlist,
  getNextInQueue,
  getNextEligibleInQueue,
  findActiveWaitlistEntriesForOffer,
  markNotified,
  getWaitlist,
  getWaitlistCount,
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

  it('returns 0 when there are no active entries', async () => {
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'Booked', telefone: '+1', status: 'booked' })
    expect(await getWaitlistCount(TENANT)).toBe(0)
  })

  it('does not cross tenant boundaries', async () => {
    await WaitlistModel.create({ tenantSlug: OTHER_TENANT, paciente: 'X', telefone: '+1', status: 'waiting' })
    expect(await getWaitlistCount(TENANT)).toBe(0)
  })
})
