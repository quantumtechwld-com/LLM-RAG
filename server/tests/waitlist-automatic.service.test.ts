import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockIsSlotBooked = vi.hoisted(() => vi.fn())
const mockIsProfessionalAbsentOnDate = vi.hoisted(() => vi.fn())
const mockClaimPromotion = vi.hoisted(() => vi.fn())
const mockCompletePromotion = vi.hoisted(() => vi.fn())
const mockListRecoverable = vi.hoisted(() => vi.fn())
const mockUpdatePromotion = vi.hoisted(() => vi.fn())
const mockAssignNext = vi.hoisted(() => vi.fn())
const mockExpireOffer = vi.hoisted(() => vi.fn())
const mockGetExpired = vi.hoisted(() => vi.fn())
const mockResetDelivery = vi.hoisted(() => vi.fn())
const mockSendOffer = vi.hoisted(() => vi.fn())
const mockFinish = vi.hoisted(() => vi.fn())
const mockRetire = vi.hoisted(() => vi.fn())
const mockGetActive = vi.hoisted(() => vi.fn())
const mockClaimByCode = vi.hoisted(() => vi.fn())

vi.mock('../src/repositories/appointment.repository', () => ({
  claimWaitlistPromotion: mockClaimPromotion,
  completeWaitlistPromotionSource: mockCompletePromotion,
  isSlotBooked: mockIsSlotBooked,
  listRecoverableWaitlistPromotions: mockListRecoverable,
  updateWaitlistPromotion: mockUpdatePromotion,
}))

vi.mock('../src/repositories/professional-absence.repository', () => ({
  isProfessionalAbsentOnDate: mockIsProfessionalAbsentOnDate,
}))

vi.mock('../src/repositories/waitlist.repository', () => ({
  assignNextWaitlistOffer: mockAssignNext,
  claimWaitlistOfferByCode: mockClaimByCode,
  expireWaitlistOffer: mockExpireOffer,
  finishWaitlistOffer: mockFinish,
  getActiveWaitlistOfferForPromotion: mockGetActive,
  getExpiredWaitlistOffers: mockGetExpired,
  resetWaitlistOfferAfterDeliveryFailure: mockResetDelivery,
  retireWaitlistOfferWithAttempt: mockRetire,
  releaseWaitlistOfferClaim: vi.fn(),
}))

vi.mock('../src/services/notification.service', () => ({
  sendWaitlistOfferSms: mockSendOffer,
}))

import {
  promoteWaitlistAfterCancellation,
  rotateExpiredWaitlistOffers,
} from '../src/services/waitlist-automatic.service'

const TENANT = 'waitlist-automatic-test'
const SOURCE_ID = '507f1f77bcf86cd799439011'
const released = {
  id: SOURCE_ID,
  date: '2026-07-10',
  time: '09:00',
  slotId: 'slot-2026-07-10-0900-professional-a',
  offer: {
    offerId: 'offer-a',
    unitId: 'unit-a',
    specialtyId: 'specialty-a',
    professionalId: 'professional-a',
    serviceId: 'service-a',
  },
}

const promotion = {
  state: 'pending' as const,
  sourceId: SOURCE_ID,
  slotId: released.slotId,
  date: released.date,
  time: released.time,
  offer: released.offer,
  attempts: 0,
}

function candidate(id: string) {
  return {
    id,
    tenantSlug: TENANT,
    paciente: `Paciente ${id}`,
    telefone: '+351900000001',
    status: 'notified' as const,
    createdAt: new Date(),
    offeredSlotId: released.slotId,
    offeredDate: released.date,
    offeredTime: released.time,
    offeredOfferId: 'offer-a',
    unitId: 'unit-a',
    specialtyId: 'specialty-a',
    professionalId: 'professional-a',
    serviceId: 'service-a',
  }
}

beforeEach(() => {
  mockIsSlotBooked.mockReset().mockResolvedValue(false)
  mockIsProfessionalAbsentOnDate.mockReset().mockResolvedValue(false)
  mockClaimPromotion.mockReset().mockResolvedValue(promotion)
  mockCompletePromotion.mockReset().mockResolvedValue(true)
  mockListRecoverable.mockReset().mockResolvedValue([])
  mockUpdatePromotion.mockReset().mockResolvedValue(true)
  mockAssignNext.mockReset()
  mockExpireOffer.mockReset().mockResolvedValue(true)
  mockGetExpired.mockReset().mockResolvedValue([])
  mockResetDelivery.mockReset().mockResolvedValue(true)
  mockSendOffer.mockReset().mockResolvedValue(true)
  mockFinish.mockReset().mockResolvedValue(true)
  mockRetire.mockReset().mockResolvedValue(true)
  mockGetActive.mockReset().mockResolvedValue(null)
  mockClaimByCode.mockReset()
})

describe('waitlist automatic offers', () => {
  it('não promove quando o slot já está ocupado', async () => {
    mockIsSlotBooked.mockResolvedValue(true)

    await expect(promoteWaitlistAfterCancellation(TENANT, released)).resolves.toBeNull()
    expect(mockAssignNext).not.toHaveBeenCalled()
  })

  it('não promove enquanto a ausência do profissional mantém a vaga indisponível', async () => {
    mockIsProfessionalAbsentOnDate.mockResolvedValue(true)

    await expect(promoteWaitlistAfterCancellation(TENANT, released)).resolves.toBeNull()
    expect(mockAssignNext).not.toHaveBeenCalled()
  })

  it('roda para o paciente seguinte após falha do SMS e revalida o slot', async () => {
    mockAssignNext.mockResolvedValueOnce(candidate('first')).mockResolvedValueOnce(candidate('second'))
    mockSendOffer.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    const result = await promoteWaitlistAfterCancellation(TENANT, released)

    expect(result?.id).toBe('second')
    expect(mockResetDelivery).toHaveBeenCalledTimes(1)
    expect(mockAssignNext).toHaveBeenCalledTimes(2)
    expect(mockAssignNext.mock.calls[0]?.[0].promotionSourceId).toBe(SOURCE_ID)
    expect(mockResetDelivery).toHaveBeenCalledWith(
      TENANT,
      'first',
      expect.any(String),
      SOURCE_ID,
      'sms_failed',
    )
    expect(mockIsSlotBooked).toHaveBeenCalledTimes(5)
  })

  it('ao expirar oferta não rota se o slot já estiver ocupado', async () => {
    const expired = {
      ...candidate('expired'),
      status: 'notified' as const,
      promotionSourceId: SOURCE_ID,
    }
    mockGetExpired.mockResolvedValue([expired])
    mockIsSlotBooked.mockResolvedValue(true)

    await expect(rotateExpiredWaitlistOffers()).resolves.toBe(0)
    expect(mockExpireOffer).toHaveBeenCalledWith(TENANT, 'expired', expect.any(Date), SOURCE_ID)
    expect(mockAssignNext).not.toHaveBeenCalled()
  })

  it('roda oferta expirada para o próximo paciente, excluindo o anterior', async () => {
    mockGetExpired.mockResolvedValue([{ ...candidate('expired'), promotionSourceId: SOURCE_ID }])
    mockAssignNext.mockResolvedValue(candidate('next'))

    await expect(rotateExpiredWaitlistOffers()).resolves.toBe(1)
    expect(mockExpireOffer).toHaveBeenCalledWith(TENANT, 'expired', expect.any(Date), SOURCE_ID)
    expect(mockAssignNext.mock.calls[0]?.[0].promotionSourceId).toBe(SOURCE_ID)
    expect(mockSendOffer).toHaveBeenCalledTimes(1)
  })

  it('após recusa revalida o mesmo slot e exclui o paciente que recusou', async () => {
    mockClaimByCode.mockResolvedValue({
      ...candidate('declined'),
      offerClaimId: 'claim-id',
      promotionSourceId: SOURCE_ID,
    })
    mockAssignNext.mockResolvedValue(candidate('next'))

    const { declineWaitlistOffer } = await import('../src/services/waitlist-automatic.service')
    const result = await declineWaitlistOffer(TENANT, '12345678')

    expect(result).toMatchObject({ declined: true, next: { id: 'next' } })
    expect(mockRetire).toHaveBeenCalledWith({
      tenantSlug: TENANT,
      entryId: 'declined',
      claimId: expect.any(String),
      sourceId: SOURCE_ID,
      reason: 'declined',
    })
    expect(mockIsSlotBooked).toHaveBeenCalled()
    expect(mockAssignNext.mock.calls[0]?.[0].promotionSourceId).toBe(SOURCE_ID)
  })

  it('recupera uma oferta ativa sem enviar SMS duplicado após reinício', async () => {
    mockGetActive.mockResolvedValueOnce({
      ...candidate('already-sent'),
      promotionSourceId: SOURCE_ID,
      offerExpiresAt: new Date(Date.now() + 60_000),
    })

    await expect(promoteWaitlistAfterCancellation(TENANT, released)).resolves.toMatchObject({
      id: 'already-sent',
    })
    expect(mockAssignNext).not.toHaveBeenCalled()
    expect(mockSendOffer).not.toHaveBeenCalled()
    expect(mockUpdatePromotion).toHaveBeenCalledWith(
      TENANT,
      SOURCE_ID,
      expect.any(String),
      'active',
      'already-sent',
      expect.any(Date),
    )
  })

  it('retoma após falha ambígua do SMS sem criar/enviar uma segunda oferta', async () => {
    mockAssignNext.mockResolvedValueOnce(candidate('delivery-uncertain'))
    mockSendOffer.mockRejectedValueOnce(new Error('simulated worker interruption'))

    await expect(promoteWaitlistAfterCancellation(TENANT, released)).resolves.toBeNull()
    expect(mockAssignNext).toHaveBeenCalledTimes(1)

    mockGetActive.mockResolvedValueOnce({
      ...candidate('delivery-uncertain'),
      promotionSourceId: SOURCE_ID,
      offerExpiresAt: new Date(Date.now() + 60_000),
    })
    await promoteWaitlistAfterCancellation(TENANT, released)

    expect(mockAssignNext).toHaveBeenCalledTimes(1)
    expect(mockSendOffer).toHaveBeenCalledTimes(1)
  })

  it('usa o tenant do item durável durante recuperação', async () => {
    mockListRecoverable.mockResolvedValueOnce([
      { tenantSlug: 'other-tenant', promotion: { ...promotion, sourceId: '507f191e810c19729de860ea' } },
    ])
    mockClaimPromotion.mockResolvedValueOnce({
      ...promotion,
      sourceId: '507f191e810c19729de860ea',
    })

    await rotateExpiredWaitlistOffers()

    expect(mockClaimPromotion).toHaveBeenCalledWith(
      'other-tenant',
      '507f191e810c19729de860ea',
      expect.any(String),
      expect.any(Date),
      expect.any(Date),
    )
  })
})
