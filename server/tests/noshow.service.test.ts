import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockGetPatientHistory = vi.hoisted(() => vi.fn())

vi.mock('../src/repositories/appointment.repository', () => ({
  getPatientHistory: mockGetPatientHistory,
}))

import { scorePatient } from '../src/services/noshow.service'

// 2026-06-22 = Monday  (UTCDay 1) → +15pts day-of-week factor
// 2026-06-24 = Wednesday (UTCDay 3) → 0pts
// 2026-06-03 = Wednesday (UTCDay 3) → 0pts

beforeEach(() => {
  mockGetPatientHistory.mockReset()
})

describe('scorePatient — low risk', () => {
  it('returns low risk for a patient with no history and a midday Wednesday appointment', async () => {
    mockGetPatientHistory.mockResolvedValueOnce({ total: 0, noShows: 0, cancellations: 0, recentCancellations: 0 })
    const result = await scorePatient('Ana', 'test-tenant', { date: '2026-06-24', time: '14:00' })
    // Factor 1 (base, total < 2): 10pts
    // Factor 2 (14:00): 0pts
    // Factor 3 (Wednesday): 0pts
    // Factor 4 (recentCancellations=0): 0pts
    // Total: 10 → low
    expect(result.score).toBe(10)
    expect(result.risk).toBe('low')
    expect(result.factors.length).toBeGreaterThan(0)
  })
})

describe('scorePatient — medium risk', () => {
  it('returns medium risk when score is between 30 and 59', async () => {
    mockGetPatientHistory.mockResolvedValueOnce({ total: 4, noShows: 1, cancellations: 1, recentCancellations: 1 })
    const result = await scorePatient('Pedro', 'test-tenant', { date: '2026-06-24', time: '08:00' })
    // Factor 1 (1/4 → 0.25 * 50 = 12.5 → 13pts): 13pts
    // Factor 2 (08:00 → hour 8 <= 9): 20pts
    // Factor 3 (Wednesday): 0pts
    // Factor 4 (recentCancellations=1): 7pts
    // Total: 13 + 20 + 0 + 7 = 40 → medium
    expect(result.score).toBe(40)
    expect(result.risk).toBe('medium')
  })
})

describe('scorePatient — high risk', () => {
  it('returns high risk when score is 60 or above', async () => {
    mockGetPatientHistory.mockResolvedValueOnce({ total: 2, noShows: 2, cancellations: 0, recentCancellations: 2 })
    const result = await scorePatient('Carlos', 'test-tenant', { date: '2026-06-22', time: '08:00' })
    // Factor 1 (2/2 → 1.0 * 50 = 50pts): 50pts
    // Factor 2 (08:00 → 20pts): 20pts
    // Factor 3 (Monday → 15pts): 15pts
    // Factor 4 (recentCancellations=2 → 15pts): 15pts
    // Total: 100 → capped at 100 → high
    expect(result.score).toBe(100)
    expect(result.risk).toBe('high')
  })

  it('applies Friday day-of-week factor', async () => {
    mockGetPatientHistory.mockResolvedValueOnce({ total: 0, noShows: 0, cancellations: 0, recentCancellations: 0 })
    // 2026-06-26 = Friday (UTCDay 5) → +15pts
    const result = await scorePatient('Maria', 'test-tenant', { date: '2026-06-26', time: '14:00' })
    // Factor 1 (base): 10pts
    // Factor 2 (14:00): 0pts
    // Factor 3 (Friday): 15pts
    // Factor 4: 0pts
    expect(result.score).toBe(25)
    expect(result.risk).toBe('low')
  })

  it('applies late afternoon time factor', async () => {
    mockGetPatientHistory.mockResolvedValueOnce({ total: 0, noShows: 0, cancellations: 0, recentCancellations: 0 })
    // 17:00 → hour 17 >= 17 → +15pts
    const result = await scorePatient('Luisa', 'test-tenant', { date: '2026-06-24', time: '17:00' })
    expect(result.score).toBe(25)
  })
})

describe('scorePatient — risk thresholds', () => {
  it('scores below 30 are classified as low', async () => {
    mockGetPatientHistory.mockResolvedValueOnce({ total: 0, noShows: 0, cancellations: 0, recentCancellations: 0 })
    const r = await scorePatient('X', 'test-tenant', { date: '2026-06-24', time: '14:00' })
    expect(r.risk).toBe('low')
  })

  it('score of 30 is classified as medium', async () => {
    // base 10 + Monday 15 + 1 recentCancellation 7 = 32? Let me use: base(10) + early(20) = 30 exactly
    mockGetPatientHistory.mockResolvedValueOnce({ total: 0, noShows: 0, cancellations: 0, recentCancellations: 0 })
    // 10 (base) + 20 (early morning) = 30 → medium (score < 30 is low, so 30 is medium)
    const r = await scorePatient('X', 'test-tenant', { date: '2026-06-24', time: '08:00' })
    expect(r.score).toBe(30)
    expect(r.risk).toBe('medium')
  })

  it('score of 60 is classified as high', async () => {
    // Need exactly 60: 50 (all no-shows) + 0 (midday) + 0 (Wednesday) + 15 (2+ cancellations) = 65
    // Try: 50 + 0 + 0 + 7 = 57 (1 recent cancel) — medium
    // Try: base(10) + early(20) + Monday(15) + 2cancels(15) = 60 → high
    mockGetPatientHistory.mockResolvedValueOnce({ total: 0, noShows: 0, cancellations: 0, recentCancellations: 2 })
    const r = await scorePatient('X', 'test-tenant', { date: '2026-06-22', time: '08:00' })
    // 10 + 20 + 15 + 15 = 60 → high (score < 60 is medium, so 60 is high)
    expect(r.score).toBe(60)
    expect(r.risk).toBe('high')
  })
})
