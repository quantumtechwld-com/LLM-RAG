import { describe, it, expect, beforeEach } from 'vitest'
import { ProfessionalAbsenceModel } from '../src/models/professional-absence.model'
import {
  listAbsences,
  createAbsence,
  deleteAbsence,
  isProfessionalAbsentOnDate,
} from '../src/repositories/professional-absence.repository'

const TENANT = 'absence-repo-test'
const OTHER_TENANT = 'other-tenant-absence'

beforeEach(async () => {
  await ProfessionalAbsenceModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT] } })
})

describe('createAbsence', () => {
  it('creates a record and returns it with a string id', async () => {
    const absence = await createAbsence({
      tenantSlug: TENANT,
      professionalId: 'prof-a',
      dateFrom: '2026-08-01',
      dateTo: '2026-08-10',
      createdBy: 'admin@example.com',
    })

    expect(typeof absence.id).toBe('string')
    expect(absence.professionalId).toBe('prof-a')
    expect(absence.dateFrom).toBe('2026-08-01')
    expect(absence.dateTo).toBe('2026-08-10')
    expect(absence.reason).toBeUndefined()
  })

  it('persists an optional reason', async () => {
    const absence = await createAbsence({
      tenantSlug: TENANT,
      professionalId: 'prof-a',
      dateFrom: '2026-08-01',
      dateTo: '2026-08-10',
      reason: 'Férias',
      createdBy: 'admin@example.com',
    })

    expect(absence.reason).toBe('Férias')
  })
})

describe('listAbsences', () => {
  it('returns only absences for the given tenant, newest dateFrom first', async () => {
    await createAbsence({ tenantSlug: TENANT, professionalId: 'prof-a', dateFrom: '2026-08-01', dateTo: '2026-08-05', createdBy: 'a' })
    await createAbsence({ tenantSlug: TENANT, professionalId: 'prof-b', dateFrom: '2026-09-01', dateTo: '2026-09-05', createdBy: 'a' })
    await createAbsence({ tenantSlug: OTHER_TENANT, professionalId: 'prof-c', dateFrom: '2026-08-01', dateTo: '2026-08-05', createdBy: 'a' })

    const { absences: result } = await listAbsences(TENANT, { page: 1, limit: 20 })

    expect(result).toHaveLength(2)
    expect(result[0]?.professionalId).toBe('prof-b')
    expect(result[1]?.professionalId).toBe('prof-a')
  })

  it('filters by professionalId when provided', async () => {
    await createAbsence({ tenantSlug: TENANT, professionalId: 'prof-a', dateFrom: '2026-08-01', dateTo: '2026-08-05', createdBy: 'a' })
    await createAbsence({ tenantSlug: TENANT, professionalId: 'prof-b', dateFrom: '2026-09-01', dateTo: '2026-09-05', createdBy: 'a' })

    const { absences: result } = await listAbsences(TENANT, { page: 1, limit: 20 }, 'prof-b')

    expect(result).toHaveLength(1)
    expect(result[0]?.professionalId).toBe('prof-b')
  })
})

describe('deleteAbsence', () => {
  it('removes the record and returns true', async () => {
    const absence = await createAbsence({ tenantSlug: TENANT, professionalId: 'prof-a', dateFrom: '2026-08-01', dateTo: '2026-08-05', createdBy: 'a' })

    const result = await deleteAbsence(TENANT, absence.id)

    expect(result).toBe(true)
    expect(await ProfessionalAbsenceModel.findById(absence.id)).toBeNull()
  })

  it('returns false when the id does not exist for the tenant', async () => {
    const result = await deleteAbsence(TENANT, '507f1f77bcf86cd799439011')
    expect(result).toBe(false)
  })

  it('does not delete a record belonging to another tenant', async () => {
    const absence = await createAbsence({ tenantSlug: OTHER_TENANT, professionalId: 'prof-a', dateFrom: '2026-08-01', dateTo: '2026-08-05', createdBy: 'a' })

    const result = await deleteAbsence(TENANT, absence.id)

    expect(result).toBe(false)
    expect(await ProfessionalAbsenceModel.findById(absence.id)).not.toBeNull()
  })
})

describe('isProfessionalAbsentOnDate', () => {
  it('returns true when the date falls within an absence range (inclusive bounds)', async () => {
    await createAbsence({ tenantSlug: TENANT, professionalId: 'prof-a', dateFrom: '2026-08-01', dateTo: '2026-08-10', createdBy: 'a' })

    expect(await isProfessionalAbsentOnDate(TENANT, 'prof-a', '2026-08-01')).toBe(true)
    expect(await isProfessionalAbsentOnDate(TENANT, 'prof-a', '2026-08-05')).toBe(true)
    expect(await isProfessionalAbsentOnDate(TENANT, 'prof-a', '2026-08-10')).toBe(true)
  })

  it('returns false when the date falls outside the absence range', async () => {
    await createAbsence({ tenantSlug: TENANT, professionalId: 'prof-a', dateFrom: '2026-08-01', dateTo: '2026-08-10', createdBy: 'a' })

    expect(await isProfessionalAbsentOnDate(TENANT, 'prof-a', '2026-07-31')).toBe(false)
    expect(await isProfessionalAbsentOnDate(TENANT, 'prof-a', '2026-08-11')).toBe(false)
  })

  it('returns false for a different professional in the same range', async () => {
    await createAbsence({ tenantSlug: TENANT, professionalId: 'prof-a', dateFrom: '2026-08-01', dateTo: '2026-08-10', createdBy: 'a' })

    expect(await isProfessionalAbsentOnDate(TENANT, 'prof-b', '2026-08-05')).toBe(false)
  })
})
