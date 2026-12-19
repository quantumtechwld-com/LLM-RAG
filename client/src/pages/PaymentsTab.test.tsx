import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { fetchPayments } from '@api/admin'
import { PaymentsTab } from './PaymentsTab'

const translation = vi.hoisted(() => ({ t: (key: string, fallback?: string) => fallback ?? key }))

vi.mock('react-i18next', () => ({
  useTranslation: () => translation,
}))

vi.mock('@api/admin', () => ({
  fetchPayments: vi.fn(),
  settlePaymentBalance: vi.fn(),
}))

const mockedFetchPayments = vi.mocked(fetchPayments)

afterEach(() => cleanup())

describe('PaymentsTab expiration', () => {
  beforeEach(() => vi.clearAllMocks())

  it('shows a future expiration date', async () => {
    mockedFetchPayments.mockResolvedValue({
      data: [{ _id: 'p1', appointmentId: 'a1', provider: 'stripe', providerRef: 'cs_1', amountCents: 1000, currency: 'EUR', status: 'pending', expiresAt: '2099-01-02T10:30:00.000Z', createdAt: '2099-01-01T10:00:00.000Z' }],
      total: 1, page: 1, limit: 20,
    })
    render(<PaymentsTab tenant="cmp" locale="pt-PT" />)

    expect((await screen.findAllByText(/2099/)).length).toBeGreaterThanOrEqual(2)
  })

  it('marks an expired payment clearly', async () => {
    mockedFetchPayments.mockResolvedValue({
      data: [{ _id: 'p1', appointmentId: 'a1', provider: 'stripe', providerRef: 'cs_1', amountCents: 1000, currency: 'EUR', status: 'pending', expiresAt: '2020-01-02T10:30:00.000Z', createdAt: '2020-01-01T10:00:00.000Z' }],
      total: 1, page: 1, limit: 20,
    })
    render(<PaymentsTab tenant="cmp" locale="pt-PT" />)

    expect(await screen.findByText('Expirado')).toBeTruthy()
  })

  it('uses a dash when expiresAt is absent', async () => {
    mockedFetchPayments.mockResolvedValue({
      data: [{ _id: 'p1', appointmentId: 'a1', provider: 'stripe', providerRef: 'cs_1', amountCents: 1000, currency: 'EUR', status: 'pending', createdAt: '2020-01-01T10:00:00.000Z' }],
      total: 1, page: 1, limit: 20,
    })
    render(<PaymentsTab tenant="cmp" locale="pt-PT" />)

    expect((await screen.findAllByText('—')).length).toBeGreaterThanOrEqual(2)
  })
})
