import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockCreateAppointment = vi.hoisted(() => vi.fn())
const mockGetAppointmentByProposalId = vi.hoisted(() => vi.fn())
const mockIsSlotBooked = vi.hoisted(() => vi.fn())
const mockGetBookedSlotIds = vi.hoisted(() => vi.fn())
const mockCancelAppointment = vi.hoisted(() => vi.fn())
const mockCancelAppointmentByDetails = vi.hoisted(() => vi.fn())
const mockFindAppointmentStatusForCancel = vi.hoisted(() => vi.fn())
const mockFindAppointmentStatusByDetails = vi.hoisted(() => vi.fn())
const mockGetAppointmentsByPatient = vi.hoisted(() => vi.fn())
const mockGetAppointmentsByPhone = vi.hoisted(() => vi.fn())
const mockGetNextInQueue = vi.hoisted(() => vi.fn())
const mockGetNextEligibleInQueue = vi.hoisted(() => vi.fn())
const mockMarkNotified = vi.hoisted(() => vi.fn())
const mockAddToWaitlist = vi.hoisted(() => vi.fn())
const mockFindActiveWaitlistEntriesForOffer = vi.hoisted(() => vi.fn())
const mockGetActiveWaitlistEntriesByPhone = vi.hoisted(() => vi.fn())
const mockCancelWaitlistEntry = vi.hoisted(() => vi.fn())
const mockScorePatient = vi.hoisted(() => vi.fn())
const mockSendReminder = vi.hoisted(() => vi.fn())
const mockSendPaymentLinkSms = vi.hoisted(() => vi.fn())
const mockSendWaitlistNotification = vi.hoisted(() => vi.fn())
const mockPromoteWaitlist = vi.hoisted(() => vi.fn())
const mockClaimWaitlistOffer = vi.hoisted(() => vi.fn())
const mockCloseWaitlistOffer = vi.hoisted(() => vi.fn())
const mockDeclineWaitlistOffer = vi.hoisted(() => vi.fn())
const mockMarkWaitlistOfferBooked = vi.hoisted(() => vi.fn())
const mockReleaseWaitlistOffer = vi.hoisted(() => vi.fn())
const mockSendOtp = vi.hoisted(() => vi.fn())
const mockVerifyOtp = vi.hoisted(() => vi.fn())
const mockIsOtpVerified = vi.hoisted(() => vi.fn())
const mockGetPatientProfile = vi.hoisted(() => vi.fn())
const mockUpsertPatientProfile = vi.hoisted(() => vi.fn())
const mockUpdateSessionJourney = vi.hoisted(() => vi.fn())
const mockGetSessionJourney = vi.hoisted(() => vi.fn())
const mockGetSessionConsent = vi.hoisted(() => vi.fn())
const mockQuoteActiveOfferBySelection = vi.hoisted(() => vi.fn())
const mockConsumeReturnGrantAndCreateAppointment = vi.hoisted(() => vi.fn())
const MockReturnEligibilityError = vi.hoisted(
  () => class ReturnEligibilityError extends Error {
    constructor() {
      super('Nenhum retorno gratuito elegível foi encontrado para esta reserva.')
      this.name = 'ReturnEligibilityError'
    }
  },
)
const mockLoggerInfo = vi.hoisted(() => vi.fn())
const MockAppointmentSlotConflictError = vi.hoisted(
  () => class AppointmentSlotConflictError extends Error {
    constructor(
      public readonly tenantSlug: string,
      public readonly slotId: string,
    ) {
      super(`Active appointment already exists for tenant ${tenantSlug} and slot ${slotId}`)
      this.name = 'AppointmentSlotConflictError'
    }
  },
)

vi.mock('../src/repositories/appointment.repository', () => ({
  AppointmentSlotConflictError: MockAppointmentSlotConflictError,
  createAppointment: mockCreateAppointment,
  getAppointmentByProposalId: mockGetAppointmentByProposalId,
  isSlotBooked: mockIsSlotBooked,
  getBookedSlotIds: mockGetBookedSlotIds,
  cancelAppointment: mockCancelAppointment,
  cancelAppointmentByDetails: mockCancelAppointmentByDetails,
  getAppointmentsByPatient: mockGetAppointmentsByPatient,
  getAppointmentsByPhone: mockGetAppointmentsByPhone,
  findAppointmentStatusForCancel: mockFindAppointmentStatusForCancel,
  findAppointmentStatusByDetails: mockFindAppointmentStatusByDetails,
  updateAppointmentStatus: vi.fn().mockResolvedValue(true),
}))

vi.mock('../src/repositories/waitlist.repository', () => ({
  getNextInQueue: mockGetNextInQueue,
  getNextEligibleInQueue: mockGetNextEligibleInQueue,
  markNotified: mockMarkNotified,
  addToWaitlist: mockAddToWaitlist,
  findActiveWaitlistEntriesForOffer: mockFindActiveWaitlistEntriesForOffer,
  getActiveWaitlistEntriesByPhone: mockGetActiveWaitlistEntriesByPhone,
  cancelWaitlistEntry: mockCancelWaitlistEntry,
}))

vi.mock('../src/repositories/session.repository', () => ({
  updateSessionJourney: mockUpdateSessionJourney,
  getSessionConsent: mockGetSessionConsent,
  getSessionJourney: mockGetSessionJourney,
}))

vi.mock('../src/services/noshow.service', () => ({
  scorePatient: mockScorePatient,
}))

vi.mock('../src/services/notification.service', () => ({
  sendReminder: mockSendReminder,
  sendWaitlistNotification: mockSendWaitlistNotification,
  sendPaymentLinkSms: mockSendPaymentLinkSms,
}))

vi.mock('../src/services/waitlist-automatic.service', () => ({
  promoteWaitlistAfterCancellation: mockPromoteWaitlist,
  claimWaitlistOffer: mockClaimWaitlistOffer,
  closeWaitlistOfferAsUnavailable: mockCloseWaitlistOffer,
  declineWaitlistOffer: mockDeclineWaitlistOffer,
  markWaitlistOfferBooked: mockMarkWaitlistOfferBooked,
  releaseWaitlistOfferForRetry: mockReleaseWaitlistOffer,
}))

const mockCreatePaymentForAppointment = vi.hoisted(() => vi.fn())
const mockCancelPaymentForAppointment = vi.hoisted(() => vi.fn())
vi.mock('../src/services/payment/payment.service', () => ({
  createPaymentForAppointment: mockCreatePaymentForAppointment,
  cancelPaymentForAppointment: mockCancelPaymentForAppointment,
}))

const mockGetVerifiedPhoneForSession = vi.hoisted(() => vi.fn())
const mockEnv = vi.hoisted(() => ({
  OTP_ENABLED: false,
  NOTIFICATIONS_ENABLED: false,
  TWILIO_ACCOUNT_SID: '',
  TWILIO_AUTH_TOKEN: '',
  TWILIO_SMS_FROM: '',
  TWILIO_VERIFY_SERVICE_SID: '',
  MONGODB_URI: 'mongodb://localhost/test',
  OPENAI_API_KEY: 'sk-test',
  NODE_ENV: 'test' as const,
  PORT: 3001,
  JWT_SECRET: 'test-secret',
  ALLOWED_ORIGINS: '',
}))

vi.mock('../src/env', () => ({ env: mockEnv }))

vi.mock('../src/services/otp.service', () => ({
  sendOtp: mockSendOtp,
  verifyOtp: mockVerifyOtp,
  isOtpVerified: mockIsOtpVerified,
  getVerifiedPhoneForSession: mockGetVerifiedPhoneForSession,
  toE164: (telefone: string, countryCode = '351') => {
    const trimmed = telefone.trim()
    if (trimmed.startsWith('+')) return `+${trimmed.slice(1).replace(/\D/g, '')}`
    const digits = trimmed.replace(/\D/g, '')
    if (digits.startsWith(countryCode) && digits.length > countryCode.length + 6) return `+${digits}`
    return `+${countryCode}${digits}`
  },
}))

vi.mock('../src/repositories/patient-profile.repository', () => ({
  getPatientProfile: mockGetPatientProfile,
  upsertPatientProfile: mockUpsertPatientProfile,
}))

vi.mock('../src/services/operational-catalog.service', () => ({
  quoteActiveOfferBySelection: mockQuoteActiveOfferBySelection,
}))

const mockGetOperationalCatalog = vi.hoisted(() => vi.fn())
vi.mock('../src/repositories/operational-catalog.repository', () => ({
  getOperationalCatalog: mockGetOperationalCatalog,
}))

vi.mock('../src/repositories/return-grant.repository', () => ({
  consumeReturnGrantAndCreateAppointment: mockConsumeReturnGrantAndCreateAppointment,
  ReturnEligibilityError: MockReturnEligibilityError,
}))

vi.mock('../src/services/return-grant.service', () => ({
  buildFreeReturnCommercialSnapshot: (snapshot: Record<string, unknown>) => ({
    ...snapshot,
    coveragePercent: 0,
    coverageCents: 0,
    patientCopaymentCents: 0,
  }),
}))

vi.mock('../src/logger', () => ({
  logger: { info: mockLoggerInfo, warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { agendaTool } from '../src/tools/agenda.tool'
import { AppointmentProposalModel } from '../src/models/appointment-proposal.model'
import type { ToolCall } from '../src/../../shared/types'

const TENANT = 'test-tenant'
const SESSION = 'session-abc'
function call(
  fn: string,
  args: Record<string, unknown> = {},
  sessionId?: string,
  tenantConfig?: ToolCall['tenantConfig'],
  channel: ToolCall['channel'] = 'web',
  userTurnText?: string,
): ToolCall {
  const resolvedSessionId =
    sessionId ?? (['reservar_consulta', 'confirmar_proposta_consulta', 'invalidar_proposta_consulta'].includes(fn) ? SESSION : undefined)
  const offerSelection = fn === 'reservar_consulta' || fn === 'entrar_na_fila'
    ? { unitId: 'uc', specialtyId: 'dermatology', professionalId: 'miguel-azevedo', serviceId: 'first-consultation' }
    : fn === 'buscar_disponibilidade'
      ? { professionalId: 'miguel-azevedo' }
      : {}
  return {
    function: fn,
    arguments: { ...offerSelection, ...args },
    tenantSlug: TENANT,
    ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
    actorKey: 'actor-test',
    channel,
    ...(userTurnText !== undefined ? { userTurnText } : {}),
    ...(fn === 'confirmar_proposta_consulta'
      ? {
          userTurnText: typeof args['confirmacao'] === 'string' ? args['confirmacao'] : '',
          pendingProposalIdAtTurnStart: typeof args['propostaId'] === 'string' ? args['propostaId'] : '',
        }
      : {}),
    tenantConfig: tenantConfig ?? ({ timezone: 'Europe/Lisbon' } as ToolCall['tenantConfig']),
  }
}

async function reserveAndConfirm(toolCall: ToolCall): Promise<unknown> {
  const proposal = await agendaTool.handler(toolCall)
  if (!proposal || typeof proposal !== 'object') return proposal
  const proposalId = (proposal as { propostaId?: unknown }).propostaId
  if (typeof proposalId !== 'string') return proposal
  return agendaTool.handler({
    ...toolCall,
    function: 'confirmar_proposta_consulta',
    arguments: { propostaId: proposalId, confirmacao: 'sim' },
    userTurnText: 'sim',
    pendingProposalIdAtTurnStart: proposalId,
  })
}

beforeEach(async () => {
  vi.resetAllMocks()
  await AppointmentProposalModel.deleteMany({ tenantSlug: TENANT }).exec()
  mockGetAppointmentByProposalId.mockResolvedValue(null)
  mockGetSessionConsent.mockResolvedValue(true)
  mockSendReminder.mockResolvedValue(undefined)
  mockSendPaymentLinkSms.mockResolvedValue(undefined)
  mockCreatePaymentForAppointment.mockResolvedValue({
    payment: { expiresAt: new Date(Date.now() + 30 * 60 * 1000) },
    checkoutUrl: 'https://checkout.example.test/session',
    instructions: 'Complete o pagamento',
  })
  mockSendWaitlistNotification.mockResolvedValue(undefined)
  mockPromoteWaitlist.mockResolvedValue(null)
  mockClaimWaitlistOffer.mockResolvedValue({ kind: 'invalid' })
  mockCloseWaitlistOffer.mockResolvedValue(true)
  mockDeclineWaitlistOffer.mockResolvedValue({ declined: false })
  mockMarkWaitlistOfferBooked.mockResolvedValue(true)
  mockReleaseWaitlistOffer.mockResolvedValue(true)
  mockMarkNotified.mockResolvedValue(undefined)
  mockUpsertPatientProfile.mockResolvedValue(undefined)
  mockGetPatientProfile.mockResolvedValue(null)
  mockIsOtpVerified.mockResolvedValue(true) // OTP bypassed in tests by default
  mockGetVerifiedPhoneForSession.mockResolvedValue(null)
  mockGetAppointmentsByPatient.mockResolvedValue([]) // sem consultas existentes por defeito
  mockGetAppointmentsByPhone.mockResolvedValue([]) // sem consultas existentes por defeito
  mockUpdateSessionJourney.mockResolvedValue('updated')
  mockFindActiveWaitlistEntriesForOffer.mockResolvedValue([]) // sem duplicados por defeito
  mockGetActiveWaitlistEntriesByPhone.mockResolvedValue([]) // sem entradas por defeito
  mockGetOperationalCatalog.mockResolvedValue(null) // sem catálogo por defeito — activado por teste quando necessário
  mockGetSessionJourney.mockResolvedValue(null)
  mockLoggerInfo.mockReset()
  mockQuoteActiveOfferBySelection.mockResolvedValue({
    offer: {
      id: 'uc-dermatology-miguel-first',
      unitId: 'uc',
      specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo',
      serviceId: 'first-consultation',
      unitName: 'UC Unidade Centro Lisboa',
      specialtyName: 'Dermatologia',
      professionalName: 'Dr Miguel Azevedo',
      serviceName: 'primeira consulta',
      priceCents: 9500,
      eligibilityRequired: false,
    },
    insurer: null,
    privatePriceCents: 9500,
    coverageCents: 0,
    patientPriceCents: 9500,
  })
  mockEnv.OTP_ENABLED = false // OTP desligado por defeito — activa por teste quando necessário
})

describe('buscar_disponibilidade', () => {
  it('returns available slots for a weekday', async () => {
    // 2026-07-06 = Monday
    mockGetBookedSlotIds.mockResolvedValueOnce([])
    const result = await agendaTool.handler(call('buscar_disponibilidade', { data: '2026-07-06' })) as { horarios: unknown[] }
    expect(result.horarios.length).toBeGreaterThan(0)
  })

  it('returns empty and a message for a Sunday date', async () => {
    // 2026-07-05 = Sunday
    const result = await agendaTool.handler(call('buscar_disponibilidade', { data: '2026-07-05' })) as { horarios: unknown[]; mensagem: string }
    expect(result.horarios).toHaveLength(0)
    expect(result.mensagem).toContain('domingo')
  })

  it('returns Saturday slots (09:00–13:30)', async () => {
    // 2026-07-04 = Saturday
    mockGetBookedSlotIds.mockResolvedValueOnce([])
    const result = await agendaTool.handler(call('buscar_disponibilidade', { data: '2026-07-04' })) as { horarios: { horario: string }[] }
    expect(result.horarios).toHaveLength(10)
    expect(result.horarios[0].horario).toBe('09:00')
    expect(result.horarios[result.horarios.length - 1].horario).toBe('13:30')
  })

  it('reports agenda lotada when all slots are booked', async () => {
    // Mock all 16 slots as booked
    const allSlotIds = Array.from({ length: 16 }, (_, i) => `slot-2026-07-06-${String(i).padStart(2, '0')}-miguel-azevedo`)
    mockGetBookedSlotIds.mockResolvedValueOnce(allSlotIds)
    // First call with wrong IDs — result discarded, only used to consume the mock
    await agendaTool.handler(call('buscar_disponibilidade', { data: '2026-07-06' }))
    const realSlotIds = [
      'slot-2026-07-06-0800-miguel-azevedo','slot-2026-07-06-0830-miguel-azevedo','slot-2026-07-06-0900-miguel-azevedo','slot-2026-07-06-0930-miguel-azevedo',
      'slot-2026-07-06-1000-miguel-azevedo','slot-2026-07-06-1030-miguel-azevedo','slot-2026-07-06-1100-miguel-azevedo','slot-2026-07-06-1130-miguel-azevedo',
      'slot-2026-07-06-1400-miguel-azevedo','slot-2026-07-06-1430-miguel-azevedo','slot-2026-07-06-1500-miguel-azevedo','slot-2026-07-06-1530-miguel-azevedo',
      'slot-2026-07-06-1600-miguel-azevedo','slot-2026-07-06-1630-miguel-azevedo','slot-2026-07-06-1700-miguel-azevedo','slot-2026-07-06-1730-miguel-azevedo',
    ]
    mockGetBookedSlotIds.mockReset()
    mockGetBookedSlotIds.mockResolvedValueOnce(realSlotIds)
    const r2 = await agendaTool.handler(call('buscar_disponibilidade', { data: '2026-07-06' })) as { horarios: unknown[]; mensagem: string }
    expect(r2.horarios).toHaveLength(0)
    expect(r2.mensagem).toContain('lotada')
  })

  it('returns an error when data param is missing', async () => {
    const result = await agendaTool.handler(call('buscar_disponibilidade', {})) as { error: string }
    expect(result.error).toBeTruthy()
  })

  it('returns an error when professionalId param is missing', async () => {
    const result = await agendaTool.handler(call('buscar_disponibilidade', { data: '2026-07-06', professionalId: undefined })) as { error: string }
    expect(result.error).toBeTruthy()
  })

  it('does not consider a slot booked for a different professional', async () => {
    // Dr. Outro tem o slot 09:00 ocupado — não deve afectar a disponibilidade de miguel-azevedo
    mockGetBookedSlotIds.mockResolvedValueOnce(['slot-2026-07-06-0900-outro-profissional'])
    const result = await agendaTool.handler(call('buscar_disponibilidade', { data: '2026-07-06' })) as { horarios: { horario: string }[] }
    expect(result.horarios.some((h) => h.horario === '09:00')).toBe(true)
  })

  it('requires the missing service before listing slots when the professional has multiple services', async () => {
    mockGetSessionJourney.mockResolvedValue({
      currentStage: 'otp_verified',
      pendingProfessionalId: 'miguel-azevedo',
      resolvedProfessionalId: 'miguel-azevedo',
      resolvedUnitId: 'uc',
      startedAt: new Date(),
      lastUpdatedAt: new Date(),
    })
    mockGetOperationalCatalog.mockResolvedValue({
      units: [{ id: 'uc', name: 'Unidade Centro', active: true }],
      professionals: [{ id: 'miguel-azevedo', name: 'Dr Miguel Azevedo', active: true, specialtyId: 'dermatology', unitIds: ['uc'] }],
      offers: [
        { id: 'offer-first', unitId: 'uc', specialtyId: 'dermatology', professionalId: 'miguel-azevedo', serviceId: 'first', priceCents: 1, eligibilityRequired: false, returnEligibilityRole: 'none', active: true },
        { id: 'offer-return', unitId: 'uc', specialtyId: 'dermatology', professionalId: 'miguel-azevedo', serviceId: 'return', priceCents: 1, eligibilityRequired: false, returnEligibilityRole: 'none', active: true },
      ],
    })

    const result = await agendaTool.handler(
      call('buscar_disponibilidade', { data: '2026-07-06' }, SESSION),
    ) as { error: string; mensagem: string; horarios: unknown[] }

    expect(result.error).toBe('MISSING_BOOKING_CONTEXT')
    expect(result.mensagem).toContain('Qual serviço')
    expect(result.horarios).toEqual([])
    expect(mockGetBookedSlotIds).not.toHaveBeenCalled()
  })

  it('requires the missing unit before listing slots when the professional works in multiple units', async () => {
    mockGetSessionJourney.mockResolvedValue({
      currentStage: 'otp_verified',
      pendingProfessionalId: 'miguel-azevedo',
      resolvedProfessionalId: 'miguel-azevedo',
      startedAt: new Date(),
      lastUpdatedAt: new Date(),
    })
    mockGetOperationalCatalog.mockResolvedValue({
      units: [
        { id: 'uc', name: 'Unidade Centro', active: true },
        { id: 'un', name: 'Unidade Norte', active: true },
      ],
      professionals: [{ id: 'miguel-azevedo', name: 'Dr Miguel Azevedo', active: true, specialtyId: 'dermatology', unitIds: ['uc', 'un'] }],
      offers: [
        { id: 'offer-first-uc', unitId: 'uc', specialtyId: 'dermatology', professionalId: 'miguel-azevedo', serviceId: 'first', priceCents: 1, eligibilityRequired: false, returnEligibilityRole: 'none', active: true },
      ],
    })

    const result = await agendaTool.handler(
      call('buscar_disponibilidade', { data: '2026-07-06' }, SESSION),
    ) as { error: string; mensagem: string; horarios: unknown[] }

    expect(result.error).toBe('MISSING_BOOKING_CONTEXT')
    expect(result.mensagem).toContain('Em que unidade')
    expect(result.horarios).toEqual([])
    expect(mockGetBookedSlotIds).not.toHaveBeenCalled()
  })
})

describe('reservar_consulta', () => {
  it('exposes the canonical offer identifiers in its public schema', () => {
    const contract = agendaTool.functions.find((tool) => tool.name === 'reservar_consulta')

    expect(contract?.parameters.required).toEqual(expect.arrayContaining([
      'unitId', 'specialtyId', 'professionalId', 'serviceId',
    ]))
    expect(contract?.parameters.properties).toEqual(expect.objectContaining({
      unitId: expect.any(Object),
      specialtyId: expect.any(Object),
      professionalId: expect.any(Object),
      serviceId: expect.any(Object),
    }))
  })

  it('creates an appointment and triggers a reminder', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: ['Histórico insuficiente — risco base aplicado'] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-123', shortCode: 'appt-123' })

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Ana',
      data: '2026-07-06',
      hora: '09:00',
      telefone: '+351912000000',
    })) as { sucesso: boolean; consultaId: string }

    expect(result.sucesso).toBe(true)
    expect(result.consultaId).toBe('appt-123')
    // sendReminder is fire-and-forget, just check it was called
    await vi.waitFor(() => expect(mockSendReminder).toHaveBeenCalledOnce())
  })

  it('pseudonymizes the patient in agenda logs', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-logged', shortCode: 'appt-logged' })

    await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Paciente Secreto', data: '2026-07-06', hora: '09:00', telefone: '+351912000000',
    }))

    expect(mockLoggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'noshow.scored', paciente: 'redacted' }),
      expect.any(String),
    )
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toContain('Paciente Secreto')
  })

  it('returns aviso_risco when scorePatient returns high risk', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 80, risk: 'high', factors: ['Histórico: 3 faltas'] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-456', shortCode: 'appt-456' })

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Carlos',
      data: '2026-07-07',
      hora: '08:00',
    })) as { sucesso: boolean; aviso_risco: { nivel: string; score: number; fatores: string[] } }

    expect(result.sucesso).toBe(true)
    expect(result.aviso_risco).toBeDefined()
    expect(result.aviso_risco.nivel).toBe('Alto')
    expect(result.aviso_risco.score).toBe(80)
  })

  it('passes noshow fields to createAppointment', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 45, risk: 'medium', factors: ['factor-x'] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-789', shortCode: 'appt-789' })

    await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Diana',
      data: '2026-07-08',
      hora: '10:00',
    }))

    expect(mockCreateAppointment).toHaveBeenCalledWith(
      expect.objectContaining({ noShowScore: 45, noShowRisk: 'medium', noShowFactors: ['factor-x'] }),
    )
  })

  it('identifies existing appointments by phone, not by name — warns about a duplicate even when the name differs from the previous booking', async () => {
    mockGetVerifiedPhoneForSession.mockResolvedValueOnce('+351912000000')
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-999', shortCode: 'appt-999' })
    mockGetAppointmentsByPhone.mockResolvedValueOnce([
      { _id: { toString: () => 'appt-old' }, paciente: 'Eduardo Silva', date: '2026-07-06', time: '09:00', status: 'active' },
    ])

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Edu', // nome diferente do usado na marcação anterior com o mesmo telefone
      data: '2026-07-06',
      hora: '09:00',
      telefone: '+351900000001', // O telefone do argumento do LLM nunca é a identidade do utente.
    })) as { sucesso: boolean; aviso_consulta_existente?: { quantidade: number; instrucao_assistente: string } }

    expect(result.sucesso).toBe(true)
    expect(result.aviso_consulta_existente).toBeDefined()
    expect(result.aviso_consulta_existente?.quantidade).toBe(1)
    expect(mockGetAppointmentsByPhone).toHaveBeenCalledWith('+351912000000', TENANT, expect.any(Object))
    expect(mockGetAppointmentsByPatient).not.toHaveBeenCalled()
  })

  it('ignores a phone number supplied by the LLM when no verified phone is bound to the session', async () => {
    mockGetVerifiedPhoneForSession.mockResolvedValue(null)
    const pending = await agendaTool.handler(call('reservar_consulta', {
      paciente: 'Telefone não verificado',
      telefone: '+351912000000',
      data: '2026-07-06',
      hora: '09:00',
    })) as { propostaId: string }

    expect(pending.propostaId).toEqual(expect.any(String))
    const storedProposal = await AppointmentProposalModel.findOne({
      tenantSlug: TENANT,
      proposalId: pending.propostaId,
    }).lean()
    expect(storedProposal?.telefone).toBeUndefined()
    expect(mockGetVerifiedPhoneForSession).toHaveBeenCalledWith(TENANT, SESSION)
  })

  it('skips the duplicate-appointment check when no phone is provided (e.g. OTP disabled without telefone) — never identifies by name', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-1000', shortCode: 'appt-1000' })

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Sem Telefone',
      data: '2026-07-09',
      hora: '11:00',
    })) as { sucesso: boolean; aviso_consulta_existente?: unknown }

    expect(result.sucesso).toBe(true)
    expect(result.aviso_consulta_existente).toBeUndefined()
    expect(mockGetAppointmentsByPatient).not.toHaveBeenCalled()
    expect(mockGetAppointmentsByPhone).not.toHaveBeenCalled()
  })

  it('rejects a canonical combination without an active catalog offer', async () => {
    mockQuoteActiveOfferBySelection.mockResolvedValueOnce(null)

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Combinação Inválida',
      data: '2026-07-08',
      hora: '10:00',
      unitId: 'un',
    })) as { error: string }

    expect(result.error).toContain('oferta ativa')
    expect(mockCreateAppointment).not.toHaveBeenCalled()
  })

  it('blocks appointment creation and reminders when eligibility is required', async () => {
    mockQuoteActiveOfferBySelection.mockResolvedValueOnce({
      offer: {
        id: 'eligible-only', unitId: 'uc', specialtyId: 'dermatology',
        professionalId: 'miguel-azevedo', serviceId: 'first-consultation',
        unitName: 'UC Unidade Centro Lisboa', specialtyName: 'Dermatologia',
        professionalName: 'Dr Miguel Azevedo', serviceName: 'primeira consulta',
        priceCents: 9500, eligibilityRequired: true,
      },
      insurer: null, privatePriceCents: 9500, coverageCents: 0, patientPriceCents: 9500,
    })

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Elegibilidade', data: '2026-07-08', hora: '10:00',
    })) as { error: string }

    expect(result.error).toBe('ELIGIBILITY_REQUIRED')
    expect(mockCreateAppointment).not.toHaveBeenCalled()
    expect(mockSendReminder).not.toHaveBeenCalled()
  })

  it('consumes an eligible return grant and sends the reminder only after reservation', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockConsumeReturnGrantAndCreateAppointment.mockResolvedValueOnce({ id: 'free-return-1', shortCode: 'free-return-1' })
    mockGetVerifiedPhoneForSession.mockResolvedValue('+351912000000')
    mockQuoteActiveOfferBySelection.mockResolvedValue({
      offer: {
        id: 'eligible-return', unitId: 'uc', specialtyId: 'dermatology', professionalId: 'miguel-azevedo',
        serviceId: 'follow-up', unitName: 'UC Unidade Centro Lisboa', specialtyName: 'Dermatologia',
        professionalName: 'Dr Miguel Azevedo', serviceName: 'retorno', priceCents: 0,
        eligibilityRequired: true, returnEligibilityRole: 'eligible_return',
      },
      insurer: null, privatePriceCents: 0, coverageCents: 0, patientPriceCents: 0,
    })

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Retorno Elegível', data: '2026-07-08', hora: '10:00', telefone: '+351912000000', serviceId: 'follow-up',
    })) as { sucesso: boolean; consultaId: string }

    expect(result).toMatchObject({ sucesso: true, consultaId: 'free-return-1' })
    expect(mockCreateAppointment).not.toHaveBeenCalled()
    expect(mockConsumeReturnGrantAndCreateAppointment).toHaveBeenCalledWith(expect.objectContaining({
      normalizedPhone: '351912000000', professionalId: 'miguel-azevedo', specialtyId: 'dermatology',
      appointment: expect.objectContaining({ commercialSnapshot: expect.objectContaining({ patientCopaymentCents: 0 }) }),
    }))
    await vi.waitFor(() => expect(mockSendReminder).toHaveBeenCalledOnce())
  })

  it('does not create a consultation or reminder when the return grant is refused', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockConsumeReturnGrantAndCreateAppointment.mockRejectedValueOnce(new MockReturnEligibilityError())
    mockGetVerifiedPhoneForSession.mockResolvedValue('+351912000000')
    mockQuoteActiveOfferBySelection.mockResolvedValue({
      offer: {
        id: 'eligible-return', unitId: 'uc', specialtyId: 'dermatology', professionalId: 'miguel-azevedo',
        serviceId: 'follow-up', unitName: 'UC Unidade Centro Lisboa', specialtyName: 'Dermatologia',
        professionalName: 'Dr Miguel Azevedo', serviceName: 'retorno', priceCents: 0,
        eligibilityRequired: true, returnEligibilityRole: 'eligible_return',
      },
      insurer: null, privatePriceCents: 0, coverageCents: 0, patientPriceCents: 0,
    })

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Retorno Recusado', data: '2026-07-08', hora: '10:00', telefone: '+351912000000', serviceId: 'follow-up',
    })) as { error: string }
    expect(result.error).toBe('ELIGIBILITY_REQUIRED')
    expect(mockCreateAppointment).not.toHaveBeenCalled()
    expect(mockSendReminder).not.toHaveBeenCalled()
  })

  it('persists the insurance quote snapshot from the active offer', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-insurance', shortCode: 'appt-insurance' })
    mockQuoteActiveOfferBySelection.mockResolvedValue({
      offer: {
        id: 'uc-dermatology-miguel-first', unitId: 'uc', specialtyId: 'dermatology',
        professionalId: 'miguel-azevedo', serviceId: 'first-consultation',
        unitName: 'UC Unidade Centro Lisboa', specialtyName: 'Dermatologia',
        professionalName: 'Dr Miguel Azevedo', serviceName: 'primeira consulta',
        priceCents: 9500, eligibilityRequired: false,
      },
      insurer: { insurerId: 'vida-plena-premium', insurerName: 'VidaPlena Premium', coveragePercent: 70 },
      privatePriceCents: 9500, coverageCents: 6650, patientPriceCents: 2850,
    })

    await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Seguro Parceiro', data: '2026-07-08', hora: '10:00', insurerId: 'vida-plena-premium',
    }))

    expect(mockCreateAppointment).toHaveBeenCalledWith(expect.objectContaining({
      offerId: 'uc-dermatology-miguel-first',
      commercialSnapshot: expect.objectContaining({
        privatePriceCents: 9500, coveragePercent: 70, coverageCents: 6650,
        patientCopaymentCents: 2850, currency: 'EUR', regime: 'partner_insurance',
      }),
    }))
  })

  it('stores the configured BRL currency in the booking commercial snapshot while payment is disabled', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-brl', shortCode: 'appt-brl' })
    mockQuoteActiveOfferBySelection.mockResolvedValueOnce({
      offer: {
        id: 'uc-dermatology-miguel-first',
        unitId: 'uc',
        specialtyId: 'dermatology',
        professionalId: 'miguel-azevedo',
        serviceId: 'first-consultation',
        unitName: 'Unidade Centro',
        specialtyName: 'Dermatologia',
        professionalName: 'Dr Miguel Azevedo',
        serviceName: 'primeira consulta',
        priceCents: 9500,
        eligibilityRequired: false,
        returnEligibilityRole: 'none',
        active: true,
      },
      insurer: null,
      privatePriceCents: 9500,
      coverageCents: 0,
      patientPriceCents: 9500,
    })

    await reserveAndConfirm(
      call(
        'reservar_consulta',
        { paciente: 'Paciente BRL', data: '2026-07-08', hora: '10:00' },
        undefined,
        {
          slug: TENANT,
          timezone: 'Europe/Lisbon',
          persona: { name: 'Bot', systemPrompt: 'test' },
          llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
          rag: { topK: 5, namespace: TENANT },
          ui: { logo: '', primaryColor: '#000000', displayName: 'Bot', locale: 'pt-BR' },
          payment: { enabled: false, provider: 'stripe', currency: 'BRL' },
        },
      ),
    )

    expect(mockCreateAppointment).toHaveBeenCalledWith(
      expect.objectContaining({
        commercialSnapshot: expect.objectContaining({
          privatePriceCents: 9500,
          patientCopaymentCents: 9500,
          currency: 'BRL',
        }),
      }),
    )
  })

  it('returns an error when the slot is already booked', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(true)
    const result = await agendaTool.handler(call('reservar_consulta', {
      paciente: 'Pedro',
      data: '2026-07-06',
      hora: '09:00',
    })) as { error: string }
    expect(result.error).toContain('reservado')
  })

  it('returns the same functional booking error when the slot conflicts during create', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockRejectedValueOnce(
      new MockAppointmentSlotConflictError(TENANT, 'slot-2026-07-06-0900'),
    )

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Pedro',
      data: '2026-07-06',
      hora: '09:00',
    })) as { error: string }

    expect(result).toMatchObject({
      error: 'SLOT_UNAVAILABLE',
      mensagem: 'Horário 09:00 em 2026-07-06 já está reservado.',
    })
  })

  it('returns an error for a non-existent time slot', async () => {
    const result = await agendaTool.handler(call('reservar_consulta', {
      paciente: 'Pedro',
      data: '2026-07-06',
      hora: '13:00', // not a valid slot time
    })) as { error: string }
    expect(result.error).toContain('não existe')
  })

  it('returns an error when required params are missing', async () => {
    const result = await agendaTool.handler(call('reservar_consulta', { paciente: 'Ana' })) as { error: string }
    expect(result.error).toBeTruthy()
  })

  it('uses the catalog unit display name when persisting the appointment', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-unit-01', shortCode: 'appt-unit-01' })

    await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Margarida',
      data: '2026-07-08',
      hora: '09:00',
      unidade: 'Unidade Central',
    }))

    expect(mockCreateAppointment).toHaveBeenCalledWith(
      expect.objectContaining({ unidade: 'UC Unidade Centro Lisboa' }),
    )
  })

  it('persists the catalog unit display name when no legacy unidade is supplied', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-no-unit', shortCode: 'appt-no-unit' })

    await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Bernardo',
      data: '2026-07-08',
      hora: '09:30',
    }))

    const callArg = mockCreateAppointment.mock.calls[0]?.[0] as Record<string, unknown>
    expect(callArg).toBeDefined()
    expect(callArg['unidade']).toBe('UC Unidade Centro Lisboa')
  })

  it('mensagem returned includes the consultaId prominently', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-id-visible', shortCode: 'appt-id-visible' })

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Leonor',
      data: '2026-07-09',
      hora: '10:00',
      unidade: 'Unidade Norte',
    })) as { consultaId: string; mensagem: string }

    expect(result.consultaId).toBe('appt-id-visible')
    expect(result.mensagem).toContain('appt-id-visible')
    expect(result.mensagem).toContain('UC Unidade Centro Lisboa')
  })

  it('returns structured "detalhes" alongside "mensagem" so the final text can be localized (BUG-FIX 2026-07-24)', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-id-detalhes', shortCode: 'appt-id-detalhes' })

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Leonor',
      data: '2026-07-09',
      hora: '10:00',
      unidade: 'Unidade Norte',
    })) as { detalhes: { consultaId: string; paciente: string; data: string; hora: string; unidade?: string } }

    expect(result.detalhes).toEqual({
      consultaId: 'appt-id-detalhes',
      paciente: 'Leonor',
      data: '2026-07-09',
      hora: '10:00',
      unidade: 'UC Unidade Centro Lisboa',
      especialidade: 'Dermatologia',
    })
  })

  it('uses the canonical catalog unit in confirmation details when no legacy unit was provided', async () => {
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-id-sem-unidade', shortCode: 'appt-id-sem-unidade' })

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Bernardo',
      data: '2026-07-09',
      hora: '11:00',
    })) as { detalhes: { unidade?: string } }

    expect(result.detalhes.unidade).toBe('UC Unidade Centro Lisboa')
  })

  it('persists appointment journey state after a successful booking', async () => {
    mockEnv.OTP_ENABLED = true
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockIsOtpVerified.mockResolvedValue(true)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-journey-1', shortCode: 'appt-journey-1' })

    mockGetVerifiedPhoneForSession.mockResolvedValue('+351912345678')
    await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Helena',
      data: '2026-07-10',
      hora: '09:00',
      telefone: '+351912345678',
      especialidade: 'cardiologia',
    }, SESSION))

    expect(mockUpdateSessionJourney).toHaveBeenCalledWith(
      SESSION,
      TENANT,
      undefined,
      expect.objectContaining({
        currentStage: 'appointment_reserved',
        normalizedPhone: '351912345678',
        isPhoneVerified: true,
        specialty: 'Dermatologia',
        appointmentReservedAt: expect.any(Date),
      }),
    )
  })

  it('uses the persisted verified phone from the session when telefone is omitted', async () => {
    mockEnv.OTP_ENABLED = true
    mockGetVerifiedPhoneForSession.mockResolvedValue('+351912345678')
    mockIsOtpVerified.mockResolvedValueOnce(true)
    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 12, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValueOnce({ id: 'appt-session-phone', shortCode: 'appt-session-phone' })

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Ines',
      data: '2026-07-11',
      hora: '10:30',
    }, SESSION)) as { sucesso: boolean; consultaId: string }

    expect(result.sucesso).toBe(true)
    expect(mockGetVerifiedPhoneForSession).toHaveBeenCalledWith(TENANT, SESSION)
    expect(mockCreateAppointment).toHaveBeenCalledWith(
      expect.objectContaining({ telefone: '+351912345678' }),
    )
  })

  it('blocks consultar_minhas_consultas when OTP is enabled and verification is not persisted', async () => {
    mockEnv.OTP_ENABLED = true
    mockIsOtpVerified.mockResolvedValueOnce(false)

    const result = await agendaTool.handler(call('consultar_minhas_consultas', {
      paciente: 'Ana',
      telefone: '+351912000000',
    }, SESSION)) as { error: string; mensagem: string }

    expect(result.error).toBe('OTP_REQUIRED')
    expect(result.mensagem).toContain('enviar_otp')
  })
})

describe('cancelar_consulta', () => {
  it('cancels the appointment and returns success', async () => {
    mockFindAppointmentStatusForCancel.mockResolvedValueOnce({ id: 'appt-abc', status: 'active' })
    mockCancelAppointment.mockResolvedValueOnce({ paciente: 'Maria', date: '2026-07-06', time: '09:00', originalStatus: 'active' })
    mockGetNextInQueue.mockResolvedValueOnce(null)

    const result = await agendaTool.handler(call('cancelar_consulta', { consultaId: 'appt-abc' })) as { sucesso: boolean }
    expect(result.sucesso).toBe(true)
  })

  describe('aceitar_vaga_lista_espera', () => {
    const code = '48291507'
    const offered = {
      id: '000000000000000000000099',
      claimId: 'claim-acceptance',
      tenantSlug: TENANT,
      paciente: 'Ana Costa',
      telefone: '+351912000001',
      status: 'notified' as const,
      createdAt: new Date(),
      offeredSlotId: 'slot-2026-07-13-0900-miguel-azevedo',
      offeredDate: '2026-07-13',
      offeredTime: '09:00',
      offeredOfferId: 'uc-dermatology-miguel-first',
      unitId: 'uc',
      specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo',
      serviceId: 'first-consultation',
    }

    function acceptanceCall(userTurnText: string, tenantConfig?: ToolCall['tenantConfig']): ToolCall {
      return {
        ...call('aceitar_vaga_lista_espera', { codigo: code }),
        userTurnText,
        ...(tenantConfig ? { tenantConfig } : {}),
      }
    }

    it('não aceita quando o texto literal não contém a instrução ACEITAR', async () => {
      const result = await agendaTool.handler(
        acceptanceCall(`O meu código é ${code}`),
      ) as { error: string }

      expect(result.error).toBe('CODIGO_NAO_CONFIRMADO')
      expect(mockClaimWaitlistOffer).not.toHaveBeenCalled()
    })

    it.each([
      [`Não ACEITAR ${code}`, 'negação'],
      [`ACEITAR ${code}, mas afinal NÃO`, 'contradição'],
      [`Por favor ACEITAR ${code}`, 'texto extra'],
    ])('rejeita comando não literal (%s: %s)', async (userTurnText) => {
      const result = await agendaTool.handler(
        acceptanceCall(userTurnText),
      ) as { error: string }

      expect(result.error).toBe('CODIGO_NAO_CONFIRMADO')
      expect(mockClaimWaitlistOffer).not.toHaveBeenCalled()
    })

    it('responde claramente e não roda quando o slot já está ocupado', async () => {
      mockClaimWaitlistOffer.mockResolvedValueOnce({ kind: 'claimed', offer: offered })
      mockIsSlotBooked.mockResolvedValueOnce(true)

      const result = await agendaTool.handler(
        acceptanceCall(`ACEITAR ${code}`),
      ) as { error: string; mensagem: string }

      expect(result.error).toBe('VAGA_JA_INDISPONIVEL')
      expect(result.mensagem).toContain('já não está disponível')
      expect(mockCloseWaitlistOffer).toHaveBeenCalledWith(
        TENANT,
        offered.id,
        offered.claimId,
        undefined,
      )
      expect(mockCreateAppointment).not.toHaveBeenCalled()
      expect(mockPromoteWaitlist).not.toHaveBeenCalled()
    })

    it.each([
      [`Não RECUSAR 48291507`, 'negação'],
      [`RECUSAR 48291507, afinal ACEITAR`, 'contradição'],
      [`Por favor RECUSAR 48291507`, 'texto extra'],
    ])('não trata recusa não literal como comando (%s: %s)', async (userTurnText) => {
      const result = await agendaTool.handler({
        ...call('recusar_vaga_lista_espera', { codigo: '48291507' }),
        userTurnText,
      }) as { error: string }

      expect(result.error).toBe('CODIGO_NAO_CONFIRMADO')
      expect(mockDeclineWaitlistOffer).not.toHaveBeenCalled()
    })

    it('cria consulta confirmada sem forçar cobrança quando pagamento não é obrigatório', async () => {
      mockClaimWaitlistOffer.mockResolvedValueOnce({ kind: 'claimed', offer: offered })
      mockIsSlotBooked.mockResolvedValue(false)
      mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
      mockCreateAppointment.mockResolvedValueOnce({ id: 'appointment-internal', shortCode: 'APT42' })
      const config = {
        payment: { enabled: true, mandatory: false, provider: 'stripe', currency: 'EUR' },
      } as unknown as ToolCall['tenantConfig']

      const result = await agendaTool.handler(
        acceptanceCall(`ACEITAR ${code}`, config),
      ) as { sucesso: boolean; status: string }

      expect(result).toMatchObject({ sucesso: true, status: 'active' })
      expect(mockCreateAppointment).toHaveBeenCalledWith(
        expect.not.objectContaining({ initialStatus: 'pending_payment' }),
      )
      expect(mockCreatePaymentForAppointment).not.toHaveBeenCalled()
      expect(mockMarkWaitlistOfferBooked).toHaveBeenCalledWith(
        TENANT,
        offered.id,
        offered.claimId,
        undefined,
      )
    })

    it('inicia checkout normal quando pagamento é enabled e mandatory', async () => {
      mockClaimWaitlistOffer.mockResolvedValueOnce({ kind: 'claimed', offer: offered })
      mockIsSlotBooked.mockResolvedValue(false)
      mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
      mockCreateAppointment.mockResolvedValueOnce({ id: 'appointment-internal', shortCode: 'APT43' })
      const config = {
        payment: {
          enabled: true,
          mandatory: true,
          provider: 'stripe',
          currency: 'EUR',
          expiryMinutes: 30,
        },
      } as unknown as ToolCall['tenantConfig']

      const result = await agendaTool.handler(
        acceptanceCall(`ACEITAR ${code}`, config),
      ) as { sucesso: boolean; status: string; checkoutUrl?: string }

      expect(result).toMatchObject({ sucesso: true, status: 'pending_payment' })
      expect(mockCreateAppointment).toHaveBeenCalledWith(
        expect.objectContaining({ initialStatus: 'pending_payment' }),
      )
      expect(mockCreatePaymentForAppointment).toHaveBeenCalledWith(
        expect.objectContaining({ appointmentId: 'appointment-internal' }),
      )
      expect(mockSendPaymentLinkSms).toHaveBeenCalledOnce()
    })
  })

  it('notifies the next waitlist patient on cancellation', async () => {
    mockFindAppointmentStatusForCancel.mockResolvedValueOnce({ id: 'appt-abc', status: 'active' })
    const cancelled = {
      id: 'appt-abc',
      slotId: 'slot-2026-07-06-0900-professional-a',
      paciente: 'Maria',
      date: '2026-07-06',
      time: '09:00',
      originalStatus: 'active' as const,
      offer: {
        offerId: 'offer-a',
        unitId: 'unit-a',
        specialtyId: 'specialty-a',
        professionalId: 'professional-a',
        serviceId: 'service-a',
      },
    }
    mockCancelAppointment.mockResolvedValueOnce(cancelled)
    mockPromoteWaitlist.mockResolvedValueOnce({ id: 'wl-1', paciente: 'Fila' })

    await agendaTool.handler(call('cancelar_consulta', { consultaId: 'appt-abc' }))

    expect(mockPromoteWaitlist).toHaveBeenCalledWith(TENANT, cancelled)
  })

  it('uses the eligible waitlist selection when cancelling a canonical appointment', async () => {
    const offer = {
      offerId: 'uc-dermatology-miguel-first', unitId: 'uc', specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo', serviceId: 'first-consultation',
    }
    mockFindAppointmentStatusForCancel.mockResolvedValueOnce({ id: 'appt-canonical', status: 'active' })
    const cancelled = {
      id: 'appt-canonical',
      slotId: 'slot-2026-07-06-0900-miguel-azevedo',
      paciente: 'Maria',
      date: '2026-07-06',
      time: '09:00',
      offer,
      originalStatus: 'active' as const,
    }
    mockCancelAppointment.mockResolvedValueOnce(cancelled)

    await agendaTool.handler(call('cancelar_consulta', { consultaId: 'appt-canonical' }))

    expect(mockPromoteWaitlist).toHaveBeenCalledWith(TENANT, cancelled)
  })

  it('uses the canonical offer when cancelling by patient, date and time', async () => {
    const offer = {
      offerId: 'uc-dermatology-miguel-first', unitId: 'uc', specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo', serviceId: 'first-consultation',
    }
    mockFindAppointmentStatusByDetails.mockResolvedValueOnce({ id: 'appt-details', status: 'active' })
    const cancelled = {
      id: 'appt-details',
      slotId: 'slot-2026-07-06-0900-miguel-azevedo',
      paciente: 'Maria',
      date: '2026-07-06',
      time: '09:00',
      offer,
      originalStatus: 'active' as const,
    }
    mockCancelAppointmentByDetails.mockResolvedValueOnce(cancelled)

    await agendaTool.handler(call('cancelar_consulta', {
      paciente: 'Maria', data: '2026-07-06', hora: '09:00',
    }))

    expect(mockPromoteWaitlist).toHaveBeenCalledWith(TENANT, cancelled)
  })

  it('returns an error when the appointment is not found', async () => {
    mockFindAppointmentStatusForCancel.mockResolvedValueOnce(null)
    const result = await agendaTool.handler(call('cancelar_consulta', { consultaId: 'missing' })) as { error: string }
    expect(result.error).toContain('não encontrada')
  })

  it('returns an error when consultaId param is missing', async () => {
    const result = await agendaTool.handler(call('cancelar_consulta', {})) as { error: string }
    expect(result.error).toBeTruthy()
  })
})

describe('avaliar_risco_no_show', () => {
  it('returns the risk assessment from scorePatient', async () => {
    mockScorePatient.mockResolvedValueOnce({ score: 75, risk: 'high', factors: ['factor1'] })
    const result = await agendaTool.handler(call('avaliar_risco_no_show', {
      paciente: 'Carlos',
      data: '2026-07-06',
      hora: '08:00',
    })) as { paciente: string; score: number; risco: string; fatores: string[] }
    expect(result.score).toBe(75)
    expect(result.risco).toBe('Alto')
    expect(result.paciente).toBe('Carlos')
  })

  it('returns an error when required params are missing', async () => {
    const result = await agendaTool.handler(call('avaliar_risco_no_show', { paciente: 'X' })) as { error: string }
    expect(result.error).toBeTruthy()
  })
})

describe('entrar_na_fila', () => {
  it('exposes the canonical offer identifiers in its public schema', () => {
    const contract = agendaTool.functions.find((tool) => tool.name === 'entrar_na_fila')

    expect(contract?.parameters.required).toEqual(expect.arrayContaining([
      'unitId', 'specialtyId', 'professionalId', 'serviceId',
    ]))
    expect(contract?.parameters.properties).toEqual(expect.objectContaining({
      unitId: expect.any(Object),
      specialtyId: expect.any(Object),
      professionalId: expect.any(Object),
      serviceId: expect.any(Object),
    }))
  })

  it('adds the patient to the waitlist and returns the queue ID', async () => {
    mockEnv.OTP_ENABLED = true
    mockAddToWaitlist.mockResolvedValueOnce('wl-99')
    const result = await agendaTool.handler(call('entrar_na_fila', {
      paciente: 'Luisa',
      telefone: '+351900000001',
    }, SESSION)) as { sucesso: boolean; filaId: string }
    expect(result.sucesso).toBe(true)
    expect(result.filaId).toBe('wl-99')
  })

  it('returns OTP_REQUIRED and does not persist when the phone is not verified', async () => {
    mockEnv.OTP_ENABLED = true
    mockIsOtpVerified.mockResolvedValueOnce(false)

    const result = await agendaTool.handler(call('entrar_na_fila', {
      paciente: 'Luisa',
      telefone: '+351900000001',
    }, SESSION)) as { error: string }

    expect(result.error).toBe('OTP_REQUIRED')
    expect(mockAddToWaitlist).not.toHaveBeenCalled()
  })

  it('blocks a phone different from the one verified for the session', async () => {
    mockEnv.OTP_ENABLED = true
    mockIsOtpVerified.mockResolvedValueOnce(false)

    const result = await agendaTool.handler(call('entrar_na_fila', {
      paciente: 'Luisa',
      telefone: '+351900000001',
    }, SESSION)) as { error: string }

    expect(result.error).toBe('OTP_REQUIRED')
    expect(mockIsOtpVerified).toHaveBeenCalledWith(TENANT, SESSION, '+351900000001', '351')
    expect(mockAddToWaitlist).not.toHaveBeenCalled()
  })

  it('returns an error when required params are missing', async () => {
    const result = await agendaTool.handler(call('entrar_na_fila', { paciente: 'X' })) as { error: string }
    expect(result.error).toBeTruthy()
  })

  it('SEC-001: returns generic OTP_REQUIRED — never the catalog error — for an unverified caller, regardless of combination validity', async () => {
    mockEnv.OTP_ENABLED = true
    mockIsOtpVerified.mockResolvedValueOnce(false)
    // Even though the combination is invalid, an unverified caller must never learn that —
    // the OTP gate must short-circuit before the catalog is ever queried.
    mockQuoteActiveOfferBySelection.mockResolvedValueOnce(null)

    const result = await agendaTool.handler(call('entrar_na_fila', {
      paciente: 'Luisa',
      telefone: '+351900000001',
    }, SESSION)) as { error: string }

    expect(result.error).toBe('OTP_REQUIRED')
    expect(mockQuoteActiveOfferBySelection).not.toHaveBeenCalled()
    expect(mockAddToWaitlist).not.toHaveBeenCalled()
  })

  it('rejects a combination without an active catalog offer after OTP verification (residual validation)', async () => {
    mockEnv.OTP_ENABLED = true
    // isOtpVerified defaults to true in beforeEach — identity already verified for this session.
    mockQuoteActiveOfferBySelection.mockResolvedValueOnce(null)

    const result = await agendaTool.handler(call('entrar_na_fila', {
      paciente: 'Luisa',
      telefone: '+351900000001',
    }, SESSION)) as { error: string }

    expect(result.error).toContain('oferta ativa')
    expect(mockIsOtpVerified).toHaveBeenCalled()
    expect(mockAddToWaitlist).not.toHaveBeenCalled()
  })

  it('does not duplicate an existing active waitlist entry for the same phone and offer', async () => {
    mockEnv.OTP_ENABLED = true
    mockFindActiveWaitlistEntriesForOffer.mockResolvedValueOnce([
      { id: 'wl-existing', paciente: 'Luisa', telefone: '+351900000001', status: 'waiting', createdAt: new Date('2026-07-01T00:00:00Z') },
    ])

    const result = await agendaTool.handler(call('entrar_na_fila', {
      paciente: 'Luisa',
      telefone: '+351900000001',
    }, SESSION)) as { sucesso: boolean; filaId: string; jaNaFila: boolean }

    expect(result).toMatchObject({ sucesso: true, filaId: 'wl-existing', jaNaFila: true })
    expect(mockAddToWaitlist).not.toHaveBeenCalled()
    expect(mockFindActiveWaitlistEntriesForOffer).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ unitId: 'uc', specialtyId: 'dermatology', professionalId: 'miguel-azevedo', serviceId: 'first-consultation' }),
      '+351900000001',
    )
  })
})

describe('consultar_minha_fila', () => {
  it('returns an error when required params are missing', async () => {
    const result = await agendaTool.handler(call('consultar_minha_fila', { paciente: 'Luisa' })) as { error: string }
    expect(result.error).toBeTruthy()
    expect(mockGetActiveWaitlistEntriesByPhone).not.toHaveBeenCalled()
  })

  it('returns OTP_REQUIRED and does not query the waitlist when the phone is not verified', async () => {
    mockEnv.OTP_ENABLED = true
    mockIsOtpVerified.mockResolvedValueOnce(false)

    const result = await agendaTool.handler(call('consultar_minha_fila', {
      paciente: 'Ricardo Leandro',
      telefone: '912091197',
    }, SESSION)) as { error: string }

    expect(result.error).toBe('OTP_REQUIRED')
    expect(mockGetActiveWaitlistEntriesByPhone).not.toHaveBeenCalled()
  })

  it('reports naFila:false when there are no active entries for the resolved phone', async () => {
    mockGetActiveWaitlistEntriesByPhone.mockResolvedValueOnce([])

    const result = await agendaTool.handler(call('consultar_minha_fila', {
      paciente: 'Luisa',
      telefone: '+351900000001',
    }, SESSION)) as { naFila: boolean }

    expect(result.naFila).toBe(false)
  })

  it('reports the active entries with filaId when found', async () => {
    mockGetActiveWaitlistEntriesByPhone.mockResolvedValueOnce([
      { id: 'wl-1', paciente: 'Luisa', telefone: '+351900000001', status: 'waiting', createdAt: new Date('2026-07-01T00:00:00Z'), specialtyId: 'dermatology' },
    ])

    const result = await agendaTool.handler(call('consultar_minha_fila', {
      paciente: 'Luisa',
      telefone: '+351900000001',
    }, SESSION)) as { naFila: boolean; entradas: Array<{ filaId: string }> }

    expect(result.naFila).toBe(true)
    expect(result.entradas).toEqual([expect.objectContaining({ filaId: 'wl-1' })])
  })

  // REGRESSION — incident report: an OTP-verified user (real chat transcript, phone
  // "912091197", no country code) received "não há entradas ativas" even though they
  // were genuinely registered. Root cause: the raw, non-canonicalized phone argument was
  // used to query the waitlist instead of the OTP-gate-resolved E.164 phone, so a bare
  // local number ("512091197" normalized to "912091197") never matched an entry stored
  // as "+351912091197" (e.g. created earlier via entrar_na_fila with the full number).
  it('BUG-FIX: queries the waitlist using the canonical E.164 phone, not the raw bare-digits argument', async () => {
    mockEnv.OTP_ENABLED = false // bypass mode still must canonicalize before querying

    await agendaTool.handler(call('consultar_minha_fila', {
      paciente: 'Ricardo Leandro',
      telefone: '912091197', // bare local number, no country code — as typed by the user
    }, SESSION))

    expect(mockGetActiveWaitlistEntriesByPhone).toHaveBeenCalledWith(TENANT, '+351912091197')
  })
})

describe('calcular_data', () => {
  it('amanhã returns tomorrow date', async () => {
    const result = await agendaTool.handler(call('calcular_data', { referencia: 'amanhã' })) as { data: string; dia_semana: string }
    const tomorrow = new Date()
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
    expect(result.data).toBe(tomorrow.toISOString().slice(0, 10))
    expect(result.dia_semana).toBeTruthy()
  })

  it('quarta-feira returns next Wednesday (never today)', async () => {
    const result = await agendaTool.handler(call('calcular_data', { referencia: 'quarta-feira' })) as { data: string; dia_semana: string; dia_semana_numero: number }
    expect(result.dia_semana_numero).toBe(3) // 3 = Wednesday
    expect(result.dia_semana).toBe('quarta-feira')
    // Must be a future date (not today)
    const today = new Date().toISOString().slice(0, 10)
    expect(result.data > today).toBe(true)
  })

  it('sábado returns next Saturday', async () => {
    const result = await agendaTool.handler(call('calcular_data', { referencia: 'sábado' })) as { data: string; dia_semana_numero: number }
    expect(result.dia_semana_numero).toBe(6) // 6 = Saturday
  })

  it('segunda returns next Monday', async () => {
    const result = await agendaTool.handler(call('calcular_data', { referencia: 'segunda' })) as { data: string; dia_semana_numero: number }
    expect(result.dia_semana_numero).toBe(1) // 1 = Monday
  })

  it('YYYY-MM-DD pass-through returns the same date', async () => {
    const result = await agendaTool.handler(call('calcular_data', { referencia: '2026-12-25' })) as { data: string }
    expect(result.data).toBe('2026-12-25')
  })

  it('returns error when referencia is missing', async () => {
    const result = await agendaTool.handler(call('calcular_data', {})) as { error: string }
    expect(result.error).toBeTruthy()
  })

  it('próxima semana returns the date 7 days from today', async () => {
    const result = await agendaTool.handler(call('calcular_data', { referencia: 'próxima semana' })) as { data: string }
    const expected = new Date()
    expected.setUTCDate(expected.getUTCDate() + 7)
    expect(result.data).toBe(expected.toISOString().slice(0, 10))
  })

  it('proxima semana (no accent) also resolves to +7 days', async () => {
    const result = await agendaTool.handler(call('calcular_data', { referencia: 'proxima semana' })) as { data: string }
    const expected = new Date()
    expected.setUTCDate(expected.getUTCDate() + 7)
    expect(result.data).toBe(expected.toISOString().slice(0, 10))
  })
})

const CATALOG_FIXTURE = {
  tenantSlug: TENANT,
  units: [
    { id: 'uc', name: 'UC Unidade Centro', active: true },
    { id: 'un', name: 'UN Unidade Norte', active: true },
  ],
  specialties: [
    { id: 'dermatology', name: 'Dermatologia', active: true },
    { id: 'psychology', name: 'Psicologia', active: true },
  ],
  professionals: [
    { id: 'miguel-azevedo', name: 'Dr Miguel Azevedo', specialtyId: 'dermatology', unitIds: ['uc'], active: true },
    { id: 'sofia-matos', name: 'Dra Sofia Matos', specialtyId: 'dermatology', unitIds: ['uc'], active: true },
  ],
  services: [
    { id: 'first-consultation', name: 'primeira consulta', active: true },
  ],
  offers: [
    {
      id: 'uc-dermatology-miguel-first', unitId: 'uc', specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo', serviceId: 'first-consultation', priceCents: 9500,
      eligibilityRequired: false, returnEligibilityRole: 'none', active: true,
    },
    {
      id: 'uc-dermatology-sofia-first', unitId: 'uc', specialtyId: 'dermatology',
      professionalId: 'sofia-matos', serviceId: 'first-consultation', priceCents: 8000,
      eligibilityRequired: false, returnEligibilityRole: 'none', active: true,
    },
  ],
  insuranceCoverages: [],
}

describe('listar_opcoes_agenda', () => {
  it('returns catalogoDisponivel:false when the tenant has no catalog configured', async () => {
    mockGetOperationalCatalog.mockResolvedValueOnce(null)

    const result = await agendaTool.handler(call('listar_opcoes_agenda', {})) as { catalogoDisponivel: boolean; mensagem: string }

    expect(result.catalogoDisponivel).toBe(false)
    expect(result.mensagem).toBeTruthy()
  })

  it('returns only unidades and especialidades when called without filters (no full-dump)', async () => {
    mockGetOperationalCatalog.mockResolvedValueOnce(CATALOG_FIXTURE)

    const result = await agendaTool.handler(call('listar_opcoes_agenda', {})) as {
      catalogoDisponivel: boolean
      unidades: unknown[]
      especialidades: unknown[]
      profissionais?: unknown[]
      servicos?: unknown[]
      ofertas?: unknown[]
    }

    expect(result.catalogoDisponivel).toBe(true)
    expect(result.unidades).toHaveLength(2)
    expect(result.especialidades).toHaveLength(2)
    expect(result.profissionais).toBeUndefined()
    expect(result.servicos).toBeUndefined()
    expect(result.ofertas).toBeUndefined()
  })

  it('returns ambiguous:true with candidates when a filter matches more than one active entity', async () => {
    mockGetOperationalCatalog.mockResolvedValueOnce(CATALOG_FIXTURE)

    const result = await agendaTool.handler(call('listar_opcoes_agenda', { unidade: 'unidade' })) as {
      ambiguous: boolean
      candidatosAmbiguos: { tipo: string; opcoes: unknown[] }[]
    }

    expect(result.ambiguous).toBe(true)
    expect(result.candidatosAmbiguos[0]?.tipo).toBe('unidade')
    expect(result.candidatosAmbiguos[0]?.opcoes).toHaveLength(2)
  })

  it('returns profissionais, servicos and ofertas with canonical IDs once unidade+especialidade resolve unambiguously', async () => {
    mockGetOperationalCatalog.mockResolvedValueOnce(CATALOG_FIXTURE)

    const result = await agendaTool.handler(call('listar_opcoes_agenda', {
      unidade: 'uc', especialidade: 'dermatology',
    })) as {
      catalogoDisponivel: boolean
      profissionais: { id: string; name: string }[]
      servicos: { id: string; name: string }[]
      ofertas: { unitId: string; specialtyId: string; professionalId: string; serviceId: string }[]
    }

    expect(result.catalogoDisponivel).toBe(true)
    expect(result.profissionais).toHaveLength(2)
    expect(result.servicos).toHaveLength(1)
    expect(result.ofertas).toHaveLength(2)
    expect(result.ofertas[0]).toMatchObject({
      unitId: 'uc', specialtyId: 'dermatology', professionalId: 'miguel-azevedo', serviceId: 'first-consultation',
    })
  })

  it.each([
    ['cardiologista', 'cardiology', 'Cardiologia'],
    ['dermatologista', 'dermatology', 'Dermatologia'],
    ['pediatra', 'pediatrics', 'Pediatria'],
  ])('resolves the specialty alias %s to the canonical %s', async (alias, specialtyId, specialtyName) => {
    const hasSpecialty = CATALOG_FIXTURE.specialties.some((specialty) => specialty.id === specialtyId)
    const hasProfessional = CATALOG_FIXTURE.professionals.some(
      (professional) => professional.specialtyId === specialtyId,
    )
    const hasOffer = CATALOG_FIXTURE.offers.some((offer) => offer.specialtyId === specialtyId)
    const aliasCatalog = {
      ...CATALOG_FIXTURE,
      specialties: hasSpecialty
        ? CATALOG_FIXTURE.specialties
        : [...CATALOG_FIXTURE.specialties, { id: specialtyId, name: specialtyName, active: true }],
      professionals: [
        ...CATALOG_FIXTURE.professionals,
        ...(hasProfessional
          ? []
          : [{ id: `${specialtyId}-doctor`, name: 'Dr Alias Teste', specialtyId, unitIds: ['uc'], active: true }]),
      ],
      offers: [
        ...CATALOG_FIXTURE.offers,
        ...(hasOffer
          ? []
          : [{
              id: `uc-${specialtyId}-first`, unitId: 'uc', specialtyId,
              professionalId: `${specialtyId}-doctor`, serviceId: 'first-consultation', priceCents: 9000,
              eligibilityRequired: false, returnEligibilityRole: 'none', active: true,
            }]),
      ],
    }
    mockGetOperationalCatalog.mockResolvedValueOnce(aliasCatalog)

    const result = await agendaTool.handler(call('listar_opcoes_agenda', {
      unidade: 'uc', especialidade: alias,
    })) as { ofertas: { specialtyId: string }[] }

    expect(result.ofertas.some((offer) => offer.specialtyId === specialtyId)).toBe(true)
  })

  it('instructs asking the patient AND falling back to the first professional when no preference exists, when more than one active professional matches', async () => {
    mockGetOperationalCatalog.mockResolvedValueOnce(CATALOG_FIXTURE)

    const result = await agendaTool.handler(call('listar_opcoes_agenda', {
      unidade: 'uc', especialidade: 'dermatology',
    })) as { mensagem: string }

    expect(result.mensagem).toContain('apresenta os nomes')
    expect(result.mensagem).toContain('não tiver preferência')
    expect(result.mensagem).toContain('escolhe automaticamente o primeiro profissional')
  })

  it('does not include the multi-professional fallback note when the profissional filter resolves to exactly one', async () => {
    mockGetOperationalCatalog.mockResolvedValueOnce(CATALOG_FIXTURE)

    const result = await agendaTool.handler(call('listar_opcoes_agenda', {
      unidade: 'uc', especialidade: 'dermatology', profissional: 'sofia',
    })) as { mensagem: string; profissionais: unknown[] }

    expect(result.profissionais).toHaveLength(1)
    expect(result.mensagem).not.toContain('escolhe automaticamente o primeiro profissional')
  })

  it('excludes from servicos a service active in the global catalog but without any active offer for the resolved unidade+especialidade', async () => {
    const catalogWithUnrelatedService = {
      ...CATALOG_FIXTURE,
      services: [
        ...CATALOG_FIXTURE.services,
        { id: 'unrelated-service', name: 'serviço sem oferta', active: true },
      ],
    }
    mockGetOperationalCatalog.mockResolvedValueOnce(catalogWithUnrelatedService)

    const result = await agendaTool.handler(call('listar_opcoes_agenda', {
      unidade: 'uc', especialidade: 'dermatology',
    })) as { servicos: { id: string; name: string }[] }

    expect(result.servicos).toHaveLength(1)
    expect(result.servicos.map((s) => s.id)).not.toContain('unrelated-service')
    // Not removed from the global catalog — only filtered out of this response.
    expect(catalogWithUnrelatedService.services.some((s) => s.id === 'unrelated-service')).toBe(true)
  })

  it('rejects non-string filter values via Zod validation', async () => {
    const result = await agendaTool.handler(call('listar_opcoes_agenda', { unidade: 123 })) as { error: string }
    expect(result.error).toBeTruthy()
  })

  it('returns explicit valid options when a catalog filter has no match', async () => {
    mockGetOperationalCatalog.mockResolvedValueOnce(CATALOG_FIXTURE)

    const result = await agendaTool.handler(call('listar_opcoes_agenda', {
      unidade: '不存在', especialidade: 'cardiologista',
    })) as { unidades: { id: string }[]; especialidades: { id: string }[]; mensagem: string }

    expect(result.unidades.map((unit) => unit.id)).toEqual(['uc', 'un'])
    expect(result.especialidades.map((specialty) => specialty.id)).toEqual(['dermatology', 'psychology'])
    expect(result.mensagem).toContain('Nenhuma unidade ativa corresponde')
  })
})

describe('unknown function', () => {
  it('returns an error for an unknown function name', async () => {
    const result = await agendaTool.handler(call('funcao_inexistente')) as { error: string }
    expect(result.error).toContain('Função desconhecida')
  })
})

describe('enviar_otp', () => {
  it('delegates to otp.service.sendOtp and returns result', async () => {
    mockSendOtp.mockResolvedValueOnce({ sucesso: true, mensagem: 'Código enviado', canal: 'bypass' })
    const result = await agendaTool.handler(call('enviar_otp', { telefone: '+351919919919' })) as { sucesso: boolean; canal: string }
    expect(result.sucesso).toBe(true)
    expect(mockSendOtp).toHaveBeenCalledWith('+351919919919', '351')
  })

  it('returns an error when telefone param is missing', async () => {
    const result = await agendaTool.handler(call('enviar_otp', {})) as { error: string }
    expect(result.error).toBeTruthy()
  })

  it('ANTI-LOOP: returns already_verified without sending SMS when session is already verified (OTP_ENABLED=true)', async () => {
    // This test validates the core anti-loop fix:
    // When the LLM calls enviar_otp and verificar_otp in the same tool_calls array,
    // enviar_otp detects the session is verified and returns without sending SMS.
    mockEnv.OTP_ENABLED = true
    mockIsOtpVerified.mockReturnValueOnce(true) // session already verified

    const result = await agendaTool.handler(
      call('enviar_otp', { telefone: '+351912091197' }, SESSION),
    ) as { sucesso: boolean; already_verified: boolean; mensagem: string }

    // Must NOT send a new SMS
    expect(mockSendOtp).not.toHaveBeenCalled()
    // Must return already_verified flag
    expect(result.sucesso).toBe(true)
    expect(result.already_verified).toBe(true)
    // Message guides LLM to proceed with booking
    expect(result.mensagem).toMatch(/reservar_consulta/i)
  })

  it('passes tenant phoneCountryCode to sendOtp when configured', async () => {
    mockSendOtp.mockResolvedValueOnce({ sucesso: true, mensagem: 'OK', canal: 'bypass' })

    const callWithUKCountryCode = {
      function: 'enviar_otp',
      arguments: { telefone: '07911123456' },
      tenantSlug: 'test',
      tenantConfig: { phoneCountryCode: '44' } as unknown as import('../../shared/types').TenantConfig,
      sessionId: 'sess-uk-test',
    }

    await agendaTool.handler(callWithUKCountryCode)
    expect(mockSendOtp).toHaveBeenCalledWith('07911123456', '44')
  })

  it('falls back to 351 when tenant has no phoneCountryCode', async () => {
    mockSendOtp.mockResolvedValueOnce({ sucesso: true, mensagem: 'OK', canal: 'bypass' })

    const callWithoutCountryCode = {
      function: 'enviar_otp',
      arguments: { telefone: '912091197' },
      tenantSlug: 'test',
      tenantConfig: {} as import('../../shared/types').TenantConfig,
      sessionId: 'sess-pt-fallback',
    }

    await agendaTool.handler(callWithoutCountryCode)
    expect(mockSendOtp).toHaveBeenCalledWith('912091197', '351')
  })

  it('persists otp pending state when sending otp', async () => {
    mockSendOtp.mockResolvedValueOnce({ sucesso: true, mensagem: 'ok', canal: 'sms' })

    await agendaTool.handler(call('enviar_otp', { telefone: '+351 912 000 000' }, SESSION))

    expect(mockUpdateSessionJourney).toHaveBeenCalledWith(
      SESSION,
      TENANT,
      undefined,
      expect.objectContaining({
        currentStage: 'otp_pending',
        normalizedPhone: '351912000000',
        isPhoneVerified: false,
        otpSentAt: expect.any(Date),
      }),
    )
  })

  it('persists the supplied patient name as pending before OTP validation', async () => {
    mockSendOtp.mockResolvedValueOnce({ sucesso: true, mensagem: 'ok', canal: 'sms' })

    await agendaTool.handler({
      ...call('enviar_otp', { telefone: '+351 912 000 000' }, SESSION),
      userTurnText: 'Ricardo Leandro +351 912 000 000',
    })

    expect(mockUpdateSessionJourney).toHaveBeenCalledWith(
      SESSION,
      TENANT,
      undefined,
      expect.objectContaining({ pendingPatientName: 'Ricardo Leandro' }),
    )
  })

  it('does not resend a still-valid OTP unless the patient explicitly asks', async () => {
    mockEnv.OTP_ENABLED = true
    mockGetSessionJourney.mockResolvedValue({
      currentStage: 'otp_pending',
      normalizedPhone: '351912000000',
      otpSentAt: new Date(Date.now() - 60_000),
      startedAt: new Date(),
      lastUpdatedAt: new Date(),
    })
    mockSendOtp.mockResolvedValue({ sucesso: true, mensagem: 'enviado', canal: 'sms' })

    const result = await agendaTool.handler(
      call('enviar_otp', { telefone: '+351912000000' }, SESSION),
    ) as { code?: string; mensagem?: string }

    expect(result.code).toBe('OTP_ALREADY_SENT')
    expect(result.mensagem).toContain('Já enviámos')
    expect(mockSendOtp).not.toHaveBeenCalled()

    mockIsOtpVerified.mockResolvedValue(false)
    const resend = await agendaTool.handler({
      ...call('enviar_otp', { telefone: '+351912000000' }, SESSION),
      userTurnText: 'pode reenviar o código',
    }) as { sucesso: boolean }
    expect(resend.sucesso).toBe(true)
    expect(mockSendOtp).toHaveBeenCalledTimes(1)
  })

  it('accepts an explicit resend request in English', async () => {
    mockEnv.OTP_ENABLED = true
    mockIsOtpVerified.mockResolvedValue(false)
    mockGetSessionJourney.mockResolvedValue({
      currentStage: 'otp_pending',
      normalizedPhone: '351912000000',
      otpSentAt: new Date(Date.now() - 60_000),
      startedAt: new Date(),
      lastUpdatedAt: new Date(),
    })
    mockSendOtp.mockResolvedValueOnce({ sucesso: true, mensagem: 'sent', canal: 'sms' })

    const result = await agendaTool.handler({
      ...call('enviar_otp', { telefone: '+351912000000' }, SESSION),
      userTurnText: 'I need a new code, please',
    }) as { sucesso: boolean }

    expect(result.sucesso).toBe(true)
    expect(mockSendOtp).toHaveBeenCalledWith('+351912000000', '351')
  })

  it.each([
    'sim desejo reenvie',
    'pode reenvia o código, por favor',
    'por favor, mandar de novo o SMS',
    'envie novamente o código para mim',
    'I need another code, please',
  ])('accepts a natural resend request: %s', async (userTurnText) => {
    mockEnv.OTP_ENABLED = true
    mockIsOtpVerified.mockResolvedValue(false)
    mockGetSessionJourney.mockResolvedValue({
      currentStage: 'otp_pending',
      normalizedPhone: '351912000000',
      otpSentAt: new Date(Date.now() - 60_000),
      startedAt: new Date(),
      lastUpdatedAt: new Date(),
    })
    mockSendOtp.mockResolvedValueOnce({ sucesso: true, mensagem: 'enviado', canal: 'sms' })

    const result = await agendaTool.handler({
      ...call('enviar_otp', { telefone: '+351912000000' }, SESSION),
      userTurnText,
    }) as { sucesso: boolean }

    expect(result.sucesso).toBe(true)
    expect(mockSendOtp).toHaveBeenCalledWith('+351912000000', '351')
  })

  it('allows a new phone explicitly supplied while the OTP is pending', async () => {
    mockEnv.OTP_ENABLED = true
    mockIsOtpVerified.mockResolvedValue(false)
    mockGetSessionJourney.mockResolvedValue({
      currentStage: 'otp_pending',
      normalizedPhone: '351912000000',
      otpSentAt: new Date(Date.now() - 60_000),
      startedAt: new Date(),
      lastUpdatedAt: new Date(),
    })
    mockSendOtp.mockResolvedValueOnce({ sucesso: true, mensagem: 'sent', canal: 'sms' })

    const result = await agendaTool.handler({
      ...call('enviar_otp', { telefone: '+351913000000' }, SESSION),
      userTurnText: 'Use this new number +351 913 000 000',
    }) as { sucesso: boolean }

    expect(result.sucesso).toBe(true)
    expect(mockUpdateSessionJourney).toHaveBeenCalledWith(
      SESSION,
      TENANT,
      undefined,
      expect.objectContaining({ normalizedPhone: '351913000000', currentStage: 'otp_pending' }),
    )
    expect(mockSendOtp).toHaveBeenCalledWith('+351913000000', '351')
  })
})

describe('verificar_otp', () => {
  it('delegates to otp.service.verifyOtp and returns valido:true', async () => {
    mockVerifyOtp.mockResolvedValueOnce({ valido: true })
    const result = await agendaTool.handler(
      call('verificar_otp', { telefone: '+351919919919', codigo: '123456' }, SESSION),
    ) as { valido: boolean }
    expect(result.valido).toBe(true)
    expect(mockVerifyOtp).toHaveBeenCalledWith('+351919919919', '123456', TENANT, SESSION, '351')
  })

  it('returns valido:false when code is wrong', async () => {
    mockVerifyOtp.mockResolvedValueOnce({ valido: false, motivo: 'Código inválido ou expirado.' })
    const result = await agendaTool.handler(
      call('verificar_otp', { telefone: '+351919919919', codigo: '000000' }, SESSION),
    ) as { valido: boolean; motivo: string }
    expect(result.valido).toBe(false)
    expect(result.motivo).toBeTruthy()
  })

  it('returns an error when required params are missing', async () => {
    const result = await agendaTool.handler(call('verificar_otp', { telefone: '+351919919919' })) as { error: string }
    expect(result.error).toBeTruthy()
  })

  it('persists otp verified state after successful verification', async () => {
    mockVerifyOtp.mockResolvedValueOnce({ valido: true })

    const result = await agendaTool.handler(
      call('verificar_otp', { telefone: '+351919919919', codigo: '123456' }, SESSION),
    ) as { valido: boolean }

    expect(result.valido).toBe(true)
    expect(mockUpdateSessionJourney).toHaveBeenCalledWith(
      SESSION,
      TENANT,
      undefined,
      expect.objectContaining({
        currentStage: 'otp_verified',
        normalizedPhone: '351919919919',
        isPhoneVerified: true,
        otpVerifiedAt: expect.any(Date),
      }),
    )
  })

  it('promotes the pending patient name only after successful OTP validation', async () => {
    mockVerifyOtp.mockResolvedValueOnce({ valido: true })
    mockGetSessionJourney.mockResolvedValueOnce({
      currentStage: 'otp_pending',
      pendingPatientName: 'Ricardo Leandro',
      startedAt: new Date(),
      lastUpdatedAt: new Date(),
    })
    mockGetPatientProfile.mockResolvedValueOnce(null)

    await agendaTool.handler(
      call('verificar_otp', { telefone: '+351919919919', codigo: '123456' }, SESSION),
    )

    expect(mockUpdateSessionJourney).toHaveBeenCalledWith(
      SESSION,
      TENANT,
      undefined,
      expect.objectContaining({ patientName: 'Ricardo Leandro', pendingPatientName: null }),
    )
  })

  it('does not promote a name that conflicts with the existing phone profile', async () => {
    mockVerifyOtp.mockResolvedValueOnce({ valido: true })
    mockGetSessionJourney.mockResolvedValueOnce({
      currentStage: 'otp_pending',
      pendingPatientName: 'Ricardo Leandro',
      startedAt: new Date(),
      lastUpdatedAt: new Date(),
    })
    mockGetPatientProfile.mockResolvedValueOnce({ nome: 'Ricardo Oliveira', totalConsultas: 1 })

    const result = await agendaTool.handler(
      call('verificar_otp', { telefone: '+351919919919', codigo: '123456' }, SESSION),
    ) as { valido: boolean; nomeConflito?: boolean; mensagem?: string }

    expect(result).toMatchObject({ valido: true, nomeConflito: true })
    expect(result.mensagem).toContain('associado a outro nome')
    expect(mockUpdateSessionJourney).not.toHaveBeenCalledWith(
      SESSION,
      TENANT,
      undefined,
      expect.objectContaining({ patientName: 'Ricardo Leandro' }),
    )
  })

  it('lets the patient answer the name conflict and reaches a proposal without changing the profile', async () => {
    mockVerifyOtp.mockResolvedValueOnce({ valido: true })
    mockGetSessionJourney.mockResolvedValueOnce({
      currentStage: 'otp_pending',
      pendingPatientName: 'Ricardo Leandro',
      startedAt: new Date(),
      lastUpdatedAt: new Date(),
    })
    mockGetPatientProfile.mockResolvedValue({ nome: 'Ricardo Oliveira', totalConsultas: 1 })
    const conflict = await agendaTool.handler(
      call('verificar_otp', { telefone: '+351919919919', codigo: '123456' }, SESSION),
    ) as { nomeConflito?: boolean; mensagem?: string }

    expect(conflict.nomeConflito).toBe(true)
    expect(conflict.mensagem).toContain('associado a outro nome')

    mockIsSlotBooked.mockResolvedValueOnce(false)
    mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
    const proposal = await agendaTool.handler(
      call('reservar_consulta', {
        paciente: 'Ricardo Oliveira',
        data: '2027-01-11',
        hora: '09:00',
        telefone: '+351919919919',
      }, SESSION),
    ) as { sucesso?: boolean; propostaId?: string }

    expect(proposal.sucesso).toBe(true)
    expect(proposal.propostaId).toEqual(expect.any(String))
    expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(1)
    expect(mockUpsertPatientProfile).not.toHaveBeenCalled()
  })
})

describe('consultar_minhas_consultas', () => {
  it('returns OTP_REQUIRED when OTP not verified', async () => {
    mockIsOtpVerified.mockReturnValueOnce(false)
    const result = await agendaTool.handler(
      call('consultar_minhas_consultas', { paciente: 'Luiz', telefone: '+351919919919' }, SESSION),
    ) as { error: string }
    expect(result.error).toBe('OTP_REQUIRED')
  })

  it('returns novo_paciente:true when no appointments found', async () => {
    mockIsOtpVerified.mockReturnValueOnce(true)
    mockGetAppointmentsByPhone.mockResolvedValueOnce([])
    mockGetPatientProfile.mockResolvedValueOnce(null)
    const result = await agendaTool.handler(
      call('consultar_minhas_consultas', { paciente: 'Novo', telefone: '+351919919919' }, SESSION),
    ) as { novo_paciente: boolean; consultas: unknown[] }
    expect(result.novo_paciente).toBe(true)
    expect(result.consultas).toHaveLength(0)
  })

  it('returns consultas when appointments found', async () => {
    mockIsOtpVerified.mockReturnValueOnce(true)
    mockGetAppointmentsByPhone.mockResolvedValueOnce([
      { _id: { toString: () => 'appt-1' }, date: '2026-07-10', time: '09:00', status: 'active' },
    ])
    mockGetPatientProfile.mockResolvedValueOnce(null)
    const result = await agendaTool.handler(
      call('consultar_minhas_consultas', { paciente: 'Luiz', telefone: '+351919919919' }, SESSION),
    ) as { total: number; consultas: { id: string; estado: string }[] }
    expect(result.total).toBe(1)
    expect(result.consultas[0]?.estado).toBe('Agendada')
  })

  it('exige data de nascimento no WhatsApp para consultar marcações existentes', async () => {
    mockGetPatientProfile.mockResolvedValueOnce({
      nome: 'Ricardo Leandro',
      totalConsultas: 1,
      birthDate: '1980-02-01',
    })

    const result = await agendaTool.handler(
      call(
        'consultar_minhas_consultas',
        { paciente: 'Ricardo Leandro', telefone: '+351919919919' },
        SESSION,
        undefined,
        'whatsapp',
      ),
    ) as { error: string }

    expect(result.error).toBe('BIRTH_DATE_REQUIRED')
    expect(mockGetAppointmentsByPhone).not.toHaveBeenCalled()
  })

  it('valida a data de nascimento no servidor e aceita a data normalizada', async () => {
    mockGetPatientProfile.mockResolvedValueOnce({
      nome: 'Ricardo Leandro',
      totalConsultas: 1,
      birthDate: '1980-02-01',
    })
    mockGetAppointmentsByPhone.mockResolvedValueOnce([])

    const result = await agendaTool.handler(
      call(
        'consultar_minhas_consultas',
        { paciente: 'Ricardo Leandro', telefone: '+351919919919', dataNascimento: '01/02/1980' },
        SESSION,
        undefined,
        'whatsapp',
      ),
    ) as { novo_paciente?: boolean }

    expect(result.novo_paciente).toBe(true)
    expect(mockUpdateSessionJourney).toHaveBeenCalledWith(
      SESSION,
      TENANT,
      undefined,
      expect.objectContaining({ birthDate: '1980-02-01', birthDateAttempts: 0 }),
    )
  })

  it('bloqueia após três datas de nascimento incorretas sem consultar marcações', async () => {
    mockGetPatientProfile.mockResolvedValueOnce({
      nome: 'Ricardo Leandro',
      totalConsultas: 1,
      birthDate: '1980-02-01',
    })
    mockGetSessionJourney.mockResolvedValueOnce({ birthDateAttempts: 2 })

    const result = await agendaTool.handler(
      call(
        'consultar_minhas_consultas',
        { paciente: 'Ricardo Leandro', telefone: '+351919919919', dataNascimento: '02/02/1980' },
        SESSION,
        undefined,
        'whatsapp',
      ),
    ) as { error: string }

    expect(result.error).toBe('BIRTH_DATE_BLOCKED')
    expect(mockGetAppointmentsByPhone).not.toHaveBeenCalled()
    expect(mockUpdateSessionJourney).toHaveBeenCalledWith(
      SESSION,
      TENANT,
      undefined,
      { birthDateAttempts: 3 },
    )
  })

  it('includes perfil when patient profile exists', async () => {
    mockIsOtpVerified.mockReturnValueOnce(true)
    mockGetAppointmentsByPhone.mockResolvedValueOnce([])
    mockGetPatientProfile.mockResolvedValueOnce({
      nome: 'Luiz',
      unidadeHabitual: 'Unidade Central — Lisboa',
      especialidadesFrequentes: ['Otorrinolaringologia'],
      totalConsultas: 2,
    })
    const result = await agendaTool.handler(
      call('consultar_minhas_consultas', { paciente: 'Luiz', telefone: '+351919919919' }, SESSION),
    ) as { novo_paciente: boolean; perfil: { unidadeHabitual: string } }
    expect(result.perfil).toBeDefined()
    expect(result.perfil.unidadeHabitual).toBe('Unidade Central — Lisboa')
  })

  it('identifies the patient by phone, not by name — returns full history even when the name differs from previous bookings', async () => {
    mockIsOtpVerified.mockReturnValueOnce(true)
    mockGetAppointmentsByPhone.mockResolvedValueOnce([
      { _id: { toString: () => 'appt-old' }, paciente: 'Luiz Antonio', date: '2026-06-01', time: '09:00', status: 'attended' },
      { _id: { toString: () => 'appt-new' }, paciente: 'Luiz', date: '2026-07-10', time: '10:00', status: 'active' },
    ])
    mockGetPatientProfile.mockResolvedValueOnce(null)
    const result = await agendaTool.handler(
      call('consultar_minhas_consultas', { paciente: 'Luiz', telefone: '+351919919919' }, SESSION),
    ) as { total: number }
    expect(result.total).toBe(2)
    expect(mockGetAppointmentsByPhone).toHaveBeenCalledWith('+351919919919', TENANT, expect.any(Object))
    expect(mockGetAppointmentsByPatient).not.toHaveBeenCalled()
  })

  it('returns an error when required params are missing', async () => {
    const result = await agendaTool.handler(call('consultar_minhas_consultas', { paciente: 'X' })) as { error: string }
    expect(result.error).toBeTruthy()
  })
})

// ─── OTP gate — reservar_consulta ─────────────────────────────────────────────
// These tests simulate OTP_ENABLED=true to validate the booking gate.
// They reproduce the loop scenario and verify the correct fix.

describe('reservar_consulta — OTP gate (OTP_ENABLED=true)', () => {
  const SLOT_DATE = '2026-07-13' // Monday
  const SLOT_TIME = '09:00'
  const PHONE = '+351912091197'

  beforeEach(() => {
    mockEnv.OTP_ENABLED = true
    mockGetVerifiedPhoneForSession.mockResolvedValue(PHONE)
    mockIsSlotBooked.mockResolvedValue(false)
    mockScorePatient.mockResolvedValue({ score: 10, risk: 'low', factors: [] })
    mockCreateAppointment.mockResolvedValue({ id: 'appt-otp-001', shortCode: 'appt-otp-001' })
  })

  it('exige data de nascimento para remarcar no WhatsApp, mas libera após validação', async () => {
    mockGetPatientProfile.mockResolvedValue({ nome: 'Ricardo', totalConsultas: 1, birthDate: '1980-02-01' })
    const baseArgs = {
      paciente: 'Ricardo',
      data: '2027-01-11',
      hora: '09:00',
      telefone: PHONE,
    }
    const missing = await agendaTool.handler(
      call('reservar_consulta', baseArgs, SESSION, undefined, 'whatsapp', 'Quero remarcar a consulta'),
    ) as { error: string }
    expect(missing.error).toBe('BIRTH_DATE_REQUIRED')
    expect(mockQuoteActiveOfferBySelection).not.toHaveBeenCalled()

    const allowed = await agendaTool.handler(
      call(
        'reservar_consulta',
        { ...baseArgs, dataNascimento: '01/02/1980' },
        SESSION,
        undefined,
        'whatsapp',
        'Quero remarcar a consulta',
      ),
    ) as { propostaId?: string }
    expect(allowed.propostaId).toEqual(expect.any(String))
  })

  describe('reservar_consulta — confirmação explícita pelo paciente', () => {
    it('requires server-recorded consent before creating a proposal', async () => {
      mockGetSessionConsent.mockResolvedValueOnce(false)

      const result = await agendaTool.handler(call('reservar_consulta', {
        paciente: 'Paciente Demonstração',
        data: '2027-01-11',
        hora: '09:00',
      })) as { error?: string }

      expect(result.error).toBe('CONSENT_REQUIRED')
      expect(mockCreateAppointment).not.toHaveBeenCalled()
      expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(0)
    })

    it('rejects shared admin actor keys for patient proposals', async () => {
      const result = await agendaTool.handler({
        ...call('reservar_consulta', {
          paciente: 'Paciente Demonstração',
          data: '2027-01-11',
          hora: '09:00',
        }),
        actorKey: 'admin:test-tenant:super_admin',
      }) as { error?: string }

      expect(result.error).toBe('SESSION_BINDING_REQUIRED')
      expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(0)
    })

    it('devolve proposta com resumo canónico, sem criar uma consulta', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2027-01-01T10:00:00.000Z'))
      mockIsSlotBooked.mockResolvedValueOnce(false)
      mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
      mockCreateAppointment.mockResolvedValueOnce({ id: 'legacy-appt', shortCode: 'legacy-appt' })

      try {
        const result = await agendaTool.handler(call('reservar_consulta', {
          paciente: 'Paciente Demonstração',
          data: '2027-01-11',
          hora: '09:00',
          telefone: '+351912000001',
        }, SESSION)) as {
          sucesso: boolean
          propostaId: string
          proposta: {
            resumo: {
              servico: string
              profissional: string
              data: string
              hora: string
            }
            expiresAt: string
          }
        }

        expect(result.propostaId).toEqual(expect.any(String))
        expect(result.proposta.resumo).toEqual({
          unidade: 'UC Unidade Centro Lisboa',
          especialidade: 'Dermatologia',
          servico: 'primeira consulta',
          profissional: 'Dr Miguel Azevedo',
          data: '2027-01-11',
          hora: '09:00',
        })
        expect(Date.parse(result.proposta.expiresAt)).toBe(
          new Date('2027-01-01T10:10:00.000Z').getTime(),
        )
        const proposalResult = result as unknown as { mensagem: string }
        expect(proposalResult.mensagem).toContain('Especialidade: Dermatologia')
        expect(proposalResult.mensagem).toContain('Unidade: UC Unidade Centro Lisboa')
        expect(proposalResult.mensagem).toContain('Confirma?')
        expect(proposalResult.mensagem).toContain('Especialidade: Dermatologia\nServiço: primeira consulta')
        expect(proposalResult.mensagem).not.toContain('\\n')
        expect(proposalResult.mensagem).not.toContain('Pergunta ao paciente')
        expect(mockCreateAppointment).not.toHaveBeenCalled()
        expect(mockConsumeReturnGrantAndCreateAppointment).not.toHaveBeenCalled()
        expect(mockSendReminder).not.toHaveBeenCalled()
        expect(mockUpsertPatientProfile).not.toHaveBeenCalled()
        expect(mockUpdateSessionJourney).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('expõe uma confirmação explícita que recebe o ID da proposta, nunca dados de reserva do modelo', async () => {
      const confirmation = agendaTool.functions.find(
        (tool) => tool.name === 'confirmar_proposta_consulta',
      )

      expect(confirmation).toBeDefined()
      expect(confirmation?.parameters.required).toEqual(
        expect.arrayContaining(['propostaId', 'confirmacao']),
      )
      expect(confirmation?.parameters.properties).toEqual(expect.objectContaining({
        propostaId: expect.any(Object),
        confirmacao: expect.any(Object),
      }))
      expect(confirmation?.parameters.properties).not.toHaveProperty('telefone')
    })

    it('consome uma proposta uma única vez perante confirmações concorrentes', async () => {
      mockIsSlotBooked.mockResolvedValueOnce(false)
      mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
      mockCreateAppointment.mockResolvedValueOnce({ id: 'legacy-appt', shortCode: 'legacy-appt' })

      const pending = await agendaTool.handler(call('reservar_consulta', {
        paciente: 'Paciente Demonstração',
        data: '2027-01-11',
        hora: '09:00',
        telefone: '+351912000001',
      }, SESSION)) as { propostaId?: string }
      mockCreateAppointment.mockReset()

      let createStarted!: () => void
      let releaseCreate!: () => void
      const createStartedPromise = new Promise<void>((resolve) => {
        createStarted = resolve
      })
      const releaseCreatePromise = new Promise<void>((resolve) => {
        releaseCreate = resolve
      })
      mockCreateAppointment.mockImplementationOnce(async () => {
        createStarted()
        await releaseCreatePromise
        return { id: 'legacy-appt', shortCode: 'legacy-appt' }
      })

      const firstConfirmationPromise = agendaTool.handler(call('confirmar_proposta_consulta', {
        propostaId: pending.propostaId,
        confirmacao: 'sim',
      }, SESSION))
      await createStartedPromise

      const secondConfirmation = await agendaTool.handler(call('confirmar_proposta_consulta', {
        propostaId: pending.propostaId,
        confirmacao: 'sim',
      }, SESSION)) as {
        confirmado?: boolean
        code?: string
      }
      releaseCreate()

      const firstConfirmation = await firstConfirmationPromise as {
        confirmado?: boolean
        consultaId?: string
      }

      expect(firstConfirmation.confirmado).toBe(true)
      expect(secondConfirmation).toMatchObject({
        confirmado: false,
        code: 'PROPOSAL_CONFIRMATION_IN_PROGRESS',
      })
      expect(firstConfirmation.consultaId).toBe('legacy-appt')
      expect(mockCreateAppointment).toHaveBeenCalledOnce()
    })

    it('recupera a mesma consulta quando a confirmação é repetida após a conclusão', async () => {
      mockIsSlotBooked.mockResolvedValueOnce(false)
      mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })
      mockCreateAppointment.mockResolvedValueOnce({ id: 'legacy-appt', shortCode: 'legacy-appt' })

      const pending = await agendaTool.handler(call('reservar_consulta', {
        paciente: 'Paciente Demonstração',
        data: '2027-01-11',
        hora: '09:00',
        telefone: '+351912000001',
      }, SESSION)) as { propostaId?: string }
      mockCreateAppointment.mockReset()
      mockCreateAppointment.mockResolvedValueOnce({ id: 'legacy-appt', shortCode: 'legacy-appt' })

      const firstConfirmation = await agendaTool.handler(call('confirmar_proposta_consulta', {
        propostaId: pending.propostaId,
        confirmacao: 'sim',
      }, SESSION)) as { confirmado?: boolean; consultaId?: string }
      const recoveredConfirmation = await agendaTool.handler(call('confirmar_proposta_consulta', {
        propostaId: pending.propostaId,
        confirmacao: 'sim',
      }, SESSION)) as { confirmado?: boolean; consultaId?: string; recovered?: boolean }

      expect(firstConfirmation).toMatchObject({ confirmado: true, consultaId: 'legacy-appt' })
      expect(recoveredConfirmation).toMatchObject({ confirmado: true, consultaId: 'legacy-appt' })
      expect(mockCreateAppointment).toHaveBeenCalledOnce()
    })

    it('mantém pending_payment e só inicia o fluxo de pagamento depois da confirmação vencedora', async () => {
      const tenantConfig: NonNullable<ToolCall['tenantConfig']> = {
        slug: TENANT,
        timezone: 'Europe/Lisbon',
        persona: { name: 'Bot', systemPrompt: 'test' },
        llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
        rag: { topK: 5, namespace: TENANT },
        ui: { logo: '', primaryColor: '#000000', displayName: 'Bot', locale: 'pt-PT' },
        payment: {
          enabled: true,
          mandatory: true,
          provider: 'stripe',
          currency: 'EUR',
        },
      }

      const result = await reserveAndConfirm(call('reservar_consulta', {
        paciente: 'Paciente Demonstração',
        data: '2027-01-11',
        hora: '09:00',
        telefone: '+351900000099',
      }, SESSION, tenantConfig)) as { sucesso?: boolean; confirmado?: boolean; status?: string }

      expect(result).toMatchObject({ sucesso: true, confirmado: true, status: 'pending_payment' })
      expect(mockCreateAppointment).toHaveBeenCalledWith(
        expect.objectContaining({ initialStatus: 'pending_payment' }),
      )
      expect(mockCreatePaymentForAppointment).toHaveBeenCalledOnce()
      expect(mockSendPaymentLinkSms).toHaveBeenCalledOnce()
      expect(mockSendReminder).not.toHaveBeenCalled()
    })

    it('revalida o slot e não reserva alternativa quando fica ocupado entre proposta e confirmação', async () => {
      const pending = await agendaTool.handler(call('reservar_consulta', {
        paciente: 'Paciente Demonstração',
        data: '2027-01-11',
        hora: '09:00',
      }, SESSION)) as { propostaId?: string }
      mockCreateAppointment.mockClear()
      mockIsSlotBooked.mockResolvedValueOnce(true)

      const confirmation = await agendaTool.handler(call('confirmar_proposta_consulta', {
        propostaId: pending.propostaId,
        confirmacao: 'sim',
      }, SESSION)) as { confirmado?: boolean; mensagem?: string }

      expect(confirmation.confirmado).toBe(false)
      expect(confirmation.mensagem).toContain('já está reservado')
      expect(mockCreateAppointment).not.toHaveBeenCalled()
    })

    it('não aceita confirmação quando o turno literal contém ressalva ou mudança', async () => {
      const pending = await agendaTool.handler(call('reservar_consulta', {
        paciente: 'Paciente Demonstração',
        data: '2027-01-11',
        hora: '09:00',
      }, SESSION)) as { propostaId?: string }
      mockCreateAppointment.mockClear()

      const ambiguousCall = {
        ...call('confirmar_proposta_consulta', {
          propostaId: pending.propostaId,
          confirmacao: 'sim',
        }, SESSION),
        userTurnText: 'sim, mas prefiro outra hora',
      }
      const result = await agendaTool.handler(ambiguousCall) as { confirmado?: boolean; code?: string }

      expect(result).toEqual({ confirmado: false, code: 'CONFIRMATION_NOT_EXPLICIT' })
      expect(mockCreateAppointment).not.toHaveBeenCalled()
    })

    it('invalida a seleção anterior antes de criar nova proposta com outra data', async () => {
      const first = await agendaTool.handler(call('reservar_consulta', {
        paciente: 'Paciente Demonstração',
        data: '2027-01-11',
        hora: '09:00',
      }, SESSION)) as { propostaId?: string }
      const second = await agendaTool.handler(call('reservar_consulta', {
        paciente: 'Paciente Demonstração',
        data: '2027-01-12',
        hora: '09:30',
      }, SESSION)) as { propostaId?: string }

      const oldConfirmation = await agendaTool.handler(call('confirmar_proposta_consulta', {
        propostaId: first.propostaId,
        confirmacao: 'sim',
      }, SESSION)) as { confirmado?: boolean }

      expect(second.propostaId).not.toBe(first.propostaId)
      expect(oldConfirmation.confirmado).not.toBe(true)
      expect(mockCreateAppointment).not.toHaveBeenCalled()
    })

    it('rejeita confirmação de outra sessão ou tenant sem revelar nem consumir a proposta', async () => {
      mockIsSlotBooked.mockResolvedValueOnce(false)
      mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })

      const pending = await agendaTool.handler(call('reservar_consulta', {
        paciente: 'Paciente Demonstração',
        data: '2027-01-11',
        hora: '09:00',
        telefone: '+351912000001',
      }, SESSION)) as { propostaId?: string }
      mockCreateAppointment.mockClear()

      const sessionCall = call('confirmar_proposta_consulta', {
        propostaId: pending.propostaId,
        confirmacao: 'sim',
      }, 'another-session')
      const tenantCall = {
        ...call('confirmar_proposta_consulta', {
          propostaId: pending.propostaId,
          confirmacao: 'sim',
        }, SESSION),
        tenantSlug: 'other-tenant',
      }
      const actorCall = {
        ...call('confirmar_proposta_consulta', {
          propostaId: pending.propostaId,
          confirmacao: 'sim',
        }, SESSION),
        actorKey: 'different-actor',
      }

      const results = await Promise.all([
        agendaTool.handler(sessionCall) as Promise<{ code?: string }>,
        agendaTool.handler(tenantCall) as Promise<{ code?: string }>,
        agendaTool.handler(actorCall) as Promise<{ code?: string }>,
      ])

      expect(results).toEqual([
        expect.objectContaining({ confirmado: false, code: 'PROPOSAL_NOT_FOUND', error: 'PROPOSAL_NOT_FOUND' }),
        expect.objectContaining({ confirmado: false, code: 'PROPOSAL_NOT_FOUND', error: 'PROPOSAL_NOT_FOUND' }),
        expect.objectContaining({ confirmado: false, code: 'PROPOSAL_NOT_FOUND', error: 'PROPOSAL_NOT_FOUND' }),
      ])
      expect(mockCreateAppointment).not.toHaveBeenCalled()
    })

    it('não consome uma proposta expirada após dez minutos', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2027-01-01T10:00:00.000Z'))
      mockIsSlotBooked.mockResolvedValueOnce(false)
      mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })

      try {
        const pending = await agendaTool.handler(call('reservar_consulta', {
          paciente: 'Paciente Demonstração',
          data: '2027-01-11',
          hora: '09:00',
          telefone: '+351912000001',
        }, SESSION)) as { propostaId?: string }
        mockCreateAppointment.mockClear()
        vi.setSystemTime(new Date('2027-01-01T10:10:00.000Z'))

        const result = await agendaTool.handler(call('confirmar_proposta_consulta', {
          propostaId: pending.propostaId,
          confirmacao: 'sim',
        }, SESSION)) as { code?: string }

        expect(result).toMatchObject({
          confirmado: false,
          code: 'PROPOSAL_EXPIRED',
          error: 'PROPOSAL_EXPIRED',
        })
        expect(mockCreateAppointment).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it.each(['alterar', 'cancelar'])(
      'invalida a proposta antiga ao pedir %s',
      async (motivo) => {
        mockIsSlotBooked.mockResolvedValueOnce(false)
        mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })

        const pending = await agendaTool.handler(call('reservar_consulta', {
          paciente: 'Paciente Demonstração',
          data: '2027-01-11',
          hora: '09:00',
          telefone: '+351912000001',
        }, SESSION)) as { propostaId?: string }
        mockCreateAppointment.mockClear()

        const invalidation = await agendaTool.handler(call('invalidar_proposta_consulta', {
          propostaId: pending.propostaId,
          motivo,
        }, SESSION)) as { invalidada?: boolean }
        const confirmation = await agendaTool.handler(call('confirmar_proposta_consulta', {
          propostaId: pending.propostaId,
          confirmacao: 'sim',
        }, SESSION)) as { confirmado?: boolean }

        expect(invalidation.invalidada).toBe(true)
        expect(confirmation.confirmado).not.toBe(true)
        expect(mockCreateAppointment).not.toHaveBeenCalled()
      },
    )

    it('usa o telefone verificado do actor da sessão em vez do telefone fornecido pelo modelo', async () => {
      mockEnv.OTP_ENABLED = true
      mockGetVerifiedPhoneForSession.mockResolvedValue('+351912000001')
      mockIsOtpVerified.mockResolvedValueOnce(true)
      mockIsSlotBooked.mockResolvedValueOnce(false)
      mockScorePatient.mockResolvedValueOnce({ score: 10, risk: 'low', factors: [] })

      const result = await agendaTool.handler(call('reservar_consulta', {
        paciente: 'Paciente Demonstração',
        data: '2027-01-11',
        hora: '09:00',
        telefone: '+351900000099',
      }, SESSION))

      const proposalId = (result as { propostaId: string }).propostaId
      expect(mockIsOtpVerified).toHaveBeenCalledWith(
        TENANT,
        SESSION,
        '+351912000001',
        '351',
      )
      const proposal = await AppointmentProposalModel.findOne({ proposalId }).lean().exec()
      expect(proposal?.telefone).toBe('+351912000001')
    })
  })

  it('blocks booking and returns OTP_REQUIRED when telefone is missing and session has no verified phone', async () => {
    mockIsOtpVerified.mockReturnValue(false)
    mockGetVerifiedPhoneForSession.mockReturnValue(null)

    const result = await agendaTool.handler(call('reservar_consulta', {
      paciente: 'Jorge Mafra',
      data: SLOT_DATE,
      hora: SLOT_TIME,
      // telefone omitted intentionally
    }, SESSION)) as { error: string }

    expect(result.error).toBe('OTP_REQUIRED')
    expect(mockCreateAppointment).not.toHaveBeenCalled()
  })

  it('blocks booking and returns OTP_REQUIRED when telefone provided but OTP not verified', async () => {
    mockIsOtpVerified.mockReturnValue(false)

    const result = await agendaTool.handler(call('reservar_consulta', {
      paciente: 'Jorge Mafra',
      data: SLOT_DATE,
      hora: SLOT_TIME,
      telefone: PHONE,
    }, SESSION)) as { error: string }

    expect(result.error).toBe('OTP_REQUIRED')
    expect(mockCreateAppointment).not.toHaveBeenCalled()
  })

  it('OTP_REQUIRED error message instructs to use verificar_otp, NOT enviar_otp', async () => {
    // Validates the anti-loop message — the LLM must not call enviar_otp again
    mockIsOtpVerified.mockReturnValue(false)

    const result = await agendaTool.handler(call('reservar_consulta', {
      paciente: 'Jorge Mafra',
      data: SLOT_DATE,
      hora: SLOT_TIME,
      telefone: PHONE,
    }, SESSION)) as { error: string; mensagem: string }

    expect(result.error).toBe('OTP_REQUIRED')
    // Must mention verificar_otp (confirm code), not send a new one
    expect(result.mensagem).toMatch(/verificar_otp/i)
    // Must NOT mention enviar_otp (would cause the loop)
    expect(result.mensagem).not.toMatch(/enviar_otp/i)
  })

  it('SEC-001: returns generic OTP_REQUIRED — never the catalog error — for an unverified caller, regardless of combination validity', async () => {
    mockIsOtpVerified.mockReturnValue(false)
    // Even though the combination is invalid, an unverified caller must never learn that —
    // the OTP gate must short-circuit before the catalog is ever queried.
    mockQuoteActiveOfferBySelection.mockResolvedValueOnce(null)

    const result = await agendaTool.handler(call('reservar_consulta', {
      paciente: 'Jorge Mafra',
      data: SLOT_DATE,
      hora: SLOT_TIME,
      telefone: PHONE,
    }, SESSION)) as { error: string }

    expect(result.error).toBe('OTP_REQUIRED')
    expect(mockQuoteActiveOfferBySelection).not.toHaveBeenCalled()
    expect(mockCreateAppointment).not.toHaveBeenCalled()
  })

  it('allows booking when telefone is provided and OTP is verified', async () => {
    mockIsOtpVerified.mockReturnValue(true)

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Jorge Mafra',
      data: SLOT_DATE,
      hora: SLOT_TIME,
      telefone: PHONE,
    }, SESSION)) as { sucesso: boolean; consultaId: string }

    expect(result.sucesso).toBe(true)
    expect(result.consultaId).toBe('appt-otp-001')
    expect(mockCreateAppointment).toHaveBeenCalledOnce()
  })

  it('uses session fallback phone when LLM omits telefone but session is verified (anti-loop fix)', async () => {
    // Simulates the verified session after verificar_otp succeeds
    mockGetVerifiedPhoneForSession.mockReturnValue(PHONE) // session has verified phone
    mockIsOtpVerified.mockReturnValue(true)               // and it's marked verified

    const result = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Jorge Mafra',
      data: SLOT_DATE,
      hora: SLOT_TIME,
      // telefone intentionally omitted — LLM forgot to pass it
    }, SESSION)) as { sucesso: boolean; consultaId: string }

    // Booking must succeed — session fallback recovers the phone
    expect(result.sucesso).toBe(true)
    expect(result.consultaId).toBe('appt-otp-001')
    expect(mockCreateAppointment).toHaveBeenCalledOnce()
    // Appointment must use the phone from session
    expect(mockCreateAppointment).toHaveBeenCalledWith(
      expect.objectContaining({ telefone: PHONE }),
    )
  })

  it('anti-loop: verificar_otp success followed by reservar_consulta succeeds in same session', async () => {
    // This test reproduces the exact sequence that caused the SMS loop
    // Step 1: verificar_otp is called and marks the session verified
    mockVerifyOtp.mockResolvedValueOnce({ valido: true })
    const verifyResult = await agendaTool.handler(
      call('verificar_otp', { telefone: PHONE, codigo: '123456' }, SESSION),
    ) as { valido: boolean }
    expect(verifyResult.valido).toBe(true)

    // Step 2: reservar_consulta is called with same sessionId
    // The real OTP service would now have the session marked verified.
    // In tests, we simulate this by having isOtpVerified return true.
    mockIsOtpVerified.mockReturnValue(true)

    const bookResult = await reserveAndConfirm(call('reservar_consulta', {
      paciente: 'Jorge Mafra',
      data: SLOT_DATE,
      hora: SLOT_TIME,
      telefone: PHONE,
    }, SESSION)) as { sucesso: boolean; consultaId: string }

    // Booking must succeed — no OTP_REQUIRED loop
    expect(bookResult.sucesso).toBe(true)
    expect(bookResult.consultaId).toBe('appt-otp-001')
  })

  it('full Ricardo Oli flow: SMS OTP resumes the selected time and creates a proposal', async () => {
    mockEnv.OTP_ENABLED = true
    mockSendOtp.mockResolvedValueOnce({ sucesso: true, mensagem: 'Código enviado', canal: 'sms' })
    mockVerifyOtp.mockResolvedValueOnce({ valido: true })
    mockIsOtpVerified.mockResolvedValueOnce(false).mockResolvedValue(true)

    const sent = await agendaTool.handler(
      call('enviar_otp', { telefone: PHONE }, SESSION),
    ) as { sucesso: boolean }
    expect(sent.sucesso).toBe(true)

    const verified = await agendaTool.handler(
      call('verificar_otp', { telefone: PHONE, codigo: '123456' }, SESSION),
    ) as { valido: boolean }
    expect(verified.valido).toBe(true)

    const proposal = await agendaTool.handler(
      call('reservar_consulta', {
        paciente: 'Paciente Ricardo',
        unitId: 'uc',
        specialtyId: 'cardiology',
        professionalId: 'ricardo-oli',
        serviceId: 'first-consultation',
        data: SLOT_DATE,
        hora: SLOT_TIME,
        telefone: PHONE,
      }, SESSION),
    ) as { sucesso: boolean; propostaId?: string }

    expect(proposal.sucesso).toBe(true)
    expect(proposal.propostaId).toEqual(expect.any(String))
    expect(mockSendOtp).toHaveBeenCalledWith(PHONE, '351')
    expect(mockVerifyOtp).toHaveBeenCalledWith(PHONE, '123456', TENANT, SESSION, '351')
    expect(mockCreateAppointment).not.toHaveBeenCalled()
    expect(await AppointmentProposalModel.countDocuments({ tenantSlug: TENANT })).toBe(1)
  })
})
