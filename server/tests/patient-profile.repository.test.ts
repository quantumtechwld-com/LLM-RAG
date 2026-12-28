import { describe, it, expect, vi, beforeEach } from 'vitest'

// ─── Mocks ────────────────────────────────────────────────────────────────────

const mockFindOne     = vi.hoisted(() => vi.fn())
const mockFindOneAndUpdate = vi.hoisted(() => vi.fn())
const mockDeleteOne   = vi.hoisted(() => vi.fn())

vi.mock('../src/models/patient-profile.model', () => ({
  PatientProfileModel: {
    findOne:          mockFindOne,
    findOneAndUpdate: mockFindOneAndUpdate,
    deleteOne:        mockDeleteOne,
  },
}))

import {
  getPatientProfile,
  upsertPatientProfile,
  deletePatientProfile,
} from '../src/repositories/patient-profile.repository'

beforeEach(() => {
  vi.resetAllMocks()
})

// ─── getPatientProfile ────────────────────────────────────────────────────────

describe('getPatientProfile', () => {
  it('returns null when no profile exists', async () => {
    mockFindOne.mockReturnValue({ select: () => ({ lean: () => ({ exec: async () => null }) }) })
    const result = await getPatientProfile('+351919000001', 'cmp')
    expect(result).toBeNull()
  })

  it('returns profile summary when found', async () => {
    const doc = {
      nome: 'Luiz Alves',
      unidadeHabitual: 'Unidade Central — Lisboa',
      totalConsultas: 3,
      ultimaConsulta: '2026-07-04',
      ultimaUnidade: 'Unidade Central — Lisboa',
    }
    mockFindOne.mockReturnValue({ select: () => ({ lean: () => ({ exec: async () => doc }) }) })
    const result = await getPatientProfile('+351919000001', 'cmp')
    expect(result).not.toBeNull()
    expect(result?.nome).toBe('Luiz Alves')
    expect(result?.unidadeHabitual).toBe('Unidade Central — Lisboa')
    expect(result?.totalConsultas).toBe(3)
  })

  it('normalizes the phone (strips non-digits) before querying', async () => {
    mockFindOne.mockReturnValue({ select: () => ({ lean: () => ({ exec: async () => null }) }) })
    await getPatientProfile('+351 919 000-001', 'cmp')
    const calledWith = mockFindOne.mock.calls[0]?.[0] as Record<string, string>
    expect(calledWith['telefone']).toBe('351919000001')
  })
})

// ─── upsertPatientProfile ─────────────────────────────────────────────────────

describe('upsertPatientProfile', () => {
  it('calls findOneAndUpdate with upsert:true', async () => {
    mockFindOneAndUpdate.mockReturnValue({ exec: async () => ({}) })
    await upsertPatientProfile({
      telefone: '+351919000001',
      tenantSlug: 'cmp',
      nome: 'Luiz Alves',
      unidade: 'Unidade Central — Lisboa',
    })
    expect(mockFindOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ telefone: '351919000001', tenantSlug: 'cmp' }),
       expect.objectContaining({
         $set: expect.not.objectContaining({ nome: 'Luiz Alves' }),
         $setOnInsert: { nome: 'Luiz Alves' },
         $inc: { totalConsultas: 1 },
       }),
      { upsert: true, new: true },
    )
  })

  // NOTE: especialidadesFrequentes removed (GDPR Art. 9 — dados de saúde não devem ser persistidos)
})

// ─── deletePatientProfile ─────────────────────────────────────────────────────

describe('deletePatientProfile', () => {
  it('returns 1 when profile was deleted', async () => {
    mockDeleteOne.mockReturnValue({ exec: async () => ({ deletedCount: 1 }) })
    const count = await deletePatientProfile('+351919000001', 'cmp')
    expect(count).toBe(1)
  })

  it('returns 0 when profile was not found', async () => {
    mockDeleteOne.mockReturnValue({ exec: async () => ({ deletedCount: 0 }) })
    const count = await deletePatientProfile('+351000000000', 'cmp')
    expect(count).toBe(0)
  })
})
