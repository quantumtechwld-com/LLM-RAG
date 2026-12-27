import { describe, expect, it } from 'vitest'
import { resolvePendingBookingContext } from '../src/routes/chat.route'
import type { OperationalCatalog } from '../src/repositories/operational-catalog.repository'
import type { SessionJourneyState } from '../src/repositories/session.repository'

const baseJourney: SessionJourneyState = {
  currentStage: 'otp_verified',
  patientName: 'Paciente de Teste',
  isPhoneVerified: true,
  startedAt: new Date(),
  lastUpdatedAt: new Date(),
  pendingProfessionalId: 'ricardo-oli',
  resolvedDate: '2026-12-24',
}

const catalog = (twoServices = false): OperationalCatalog => ({
  tenantSlug: 'cmp',
  units: [{ id: 'unidade-central-lisboa', name: 'Unidade Central', active: true }],
  specialties: [{ id: 'esp-cardiologia', name: 'Cardiologia', active: true }],
  professionals: [
    {
      id: 'ricardo-oli',
      name: 'Dr. Ricardo Oli',
      specialtyId: 'esp-cardiologia',
      unitIds: ['unidade-central-lisboa'],
      active: true,
    },
  ],
  services: [
    { id: 'first-consultation', name: 'Primeira Consulta', active: true },
    ...(twoServices ? [{ id: 'follow-up', name: 'Consulta de Retorno', active: true }] : []),
  ],
  offers: [
    {
      id: 'ricardo-first',
      unitId: 'unidade-central-lisboa',
      specialtyId: 'esp-cardiologia',
      professionalId: 'ricardo-oli',
      serviceId: 'first-consultation',
      priceCents: 9000,
      eligibilityRequired: false,
      returnEligibilityRole: 'none',
      active: true,
    },
    ...(twoServices
      ? [
          {
            id: 'ricardo-follow-up',
            unitId: 'unidade-central-lisboa',
            specialtyId: 'esp-cardiologia',
            professionalId: 'ricardo-oli',
            serviceId: 'follow-up',
            priceCents: 0,
            eligibilityRequired: false,
            returnEligibilityRole: 'none' as const,
            active: true,
          },
        ]
      : []),
  ],
  insuranceCoverages: [],
})

describe('pending professional booking context', () => {
  it('resolves the explicit professional independently of catalog-memory mode', () => {
    const result = resolvePendingBookingContext(catalog(), baseJourney)
    expect(result).toEqual({
      kind: 'ready',
      journey: expect.objectContaining({
        resolvedProfessionalId: 'ricardo-oli',
        resolvedSpecialtyId: 'esp-cardiologia',
        resolvedUnitId: 'unidade-central-lisboa',
        resolvedServiceId: 'first-consultation',
      }),
    })
  })

  it('asks for the service instead of silently choosing between first and return consultation', () => {
    const result = resolvePendingBookingContext(catalog(true), baseJourney)
    expect(result).toEqual({
      kind: 'needs-input',
      message: expect.stringContaining('Qual serviço pretende marcar'),
    })
  })

  it('asks for the unit when the explicit professional works at multiple units', () => {
    const baseCatalog = catalog()
    const multiUnitCatalog = {
      ...baseCatalog,
      units: [
        { id: 'unidade-central-lisboa', name: 'Unidade Central', active: true },
        { id: 'unidade-norte', name: 'Unidade Norte', active: true },
      ],
      professionals: [
        {
          ...baseCatalog.professionals[0],
          unitIds: ['unidade-central-lisboa', 'unidade-norte'],
        },
      ],
      offers: baseCatalog.offers.flatMap((offer) => [
        offer,
        { ...offer, id: 'ricardo-first-norte', unitId: 'unidade-norte' },
      ]),
    }

    const result = resolvePendingBookingContext(multiUnitCatalog, baseJourney)
    expect(result).toEqual({
      kind: 'needs-input',
      message: expect.stringContaining('Em que unidade'),
    })
  })

  it('never resolves the pending Ricardo request to another professional', () => {
    const result = resolvePendingBookingContext(catalog(), {
      ...baseJourney,
      pendingProfessionalId: 'ricardo-oli',
    })
    expect(JSON.stringify(result)).not.toContain('Ana')
    expect(JSON.stringify(result)).not.toContain('Carolina')
  })

  it('resolves a previously canonicalized professional when pending intent is already consumed', () => {
    const result = resolvePendingBookingContext(catalog(), {
      ...baseJourney,
      pendingProfessionalId: undefined,
      resolvedProfessionalId: 'ricardo-oli',
      resolvedUnitId: 'unidade-central-lisboa',
    })

    expect(result).toEqual({
      kind: 'ready',
      journey: expect.objectContaining({
        resolvedProfessionalId: 'ricardo-oli',
        resolvedSpecialtyId: 'esp-cardiologia',
        resolvedUnitId: 'unidade-central-lisboa',
        resolvedServiceId: 'first-consultation',
      }),
    })
  })
})
