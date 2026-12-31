import { logger } from '../logger'
import { Types } from 'mongoose'
import { z } from 'zod'
import type { ToolContract, ToolCall } from '@shared/types'
import {
  AppointmentSlotConflictError,
  createAppointment,
  isSlotBooked,
  getBookedSlotIds,
  cancelAppointment,
  cancelAppointmentByDetails,
  getAppointmentsByPhone,
  findAppointmentStatusForCancel,
  findAppointmentStatusByDetails,
} from '@repositories/appointment.repository'
import {
  consumeReturnGrantAndCreateAppointment,
  ReturnEligibilityError,
} from '@repositories/return-grant.repository'
import { buildFreeReturnCommercialSnapshot } from '@services/return-grant.service'
import {
  addToWaitlist,
  cancelWaitlistEntry,
  findActiveWaitlistEntriesForOffer,
  getActiveWaitlistEntriesByPhone,
} from '@repositories/waitlist.repository'
import {
  getOperationalCatalog,
  type OperationalCatalog,
} from '@repositories/operational-catalog.repository'
import { isProfessionalAbsentOnDate } from '@repositories/professional-absence.repository'
import {
  getSessionConsent,
  getSessionJourney,
  updateSessionJourney,
} from '@repositories/session.repository'
import { scorePatient } from '@services/noshow.service'
import { sendReminder, sendPaymentLinkSms } from '@services/notification.service'
import {
  sendOtp,
  verifyOtp,
  isOtpVerified,
  getVerifiedPhoneForSession,
  toE164,
} from '@services/otp.service'
import { getPatientProfile, upsertPatientProfile } from '@repositories/patient-profile.repository'
import {
  extractPatientNameFromOtpTurn,
  patientNamesMatch,
} from '@services/patient-identity.service'
import {
  extractExplicitCatalogIntent,
  quoteActiveOfferBySelection,
  type OfferQuote,
} from '@services/operational-catalog.service'
import {
  claimWaitlistOffer,
  closeWaitlistOfferAsUnavailable,
  declineWaitlistOffer,
  markWaitlistOfferBooked,
  promoteWaitlistAfterCancellation,
  releaseWaitlistOfferForRetry,
} from '@services/waitlist-automatic.service'
import { matchesCatalogFilter, resolveCatalogCandidates } from '@utils/catalog-text-matcher'
import { env } from '../env'
import { generateSlotsForDate, type Slot } from '@utils/appointment-slots'
import { normalizeAppointmentTime } from '@utils/appointment-time'
import { getTenantToday, localDateTimeToEpoch } from '@utils/tenant-datetime'
import {
  CalendarAvailabilityError,
  assertCalendarSlotAvailable,
  getBusyIntervalsForDate,
  invalidateCalendarAvailabilityCache,
  intervalOverlapsBusy,
} from '@services/google-calendar-availability.service'
import {
  createCalendarEventSynchronously,
  deleteCalendarEventSynchronously,
} from '@services/google-calendar-sync.service'
import { findProfessionalCalendarConnection } from '@repositories/professional-calendar.repository'
import { markCalendarSyncCreated } from '@repositories/professional-calendar.repository'
import {
  confirmProposal,
  createProposal,
  invalidateCurrentProposal,
  invalidateProposal,
  isUnambiguousProposalAffirmation,
} from '@services/appointment-proposal.service'
import type { ProposalScope } from '@repositories/appointment-proposal.repository'
import {
  createPaymentForAppointment,
  cancelPaymentForAppointment,
} from '@services/payment/payment.service'

function redactPatient(paciente: string): string {
  return paciente ? 'redacted' : 'unknown'
}

function normalizePhone(telefone: string): string {
  return telefone.replace(/\D/g, '')
}

function normalizeBirthDate(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match =
    value.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/) ??
    value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null
  const [, a, b, c] = match
  const iso = match[0].includes('/') ? `${c}-${b}-${a}` : `${a}-${b}-${c}`
  const date = new Date(`${iso}T00:00:00Z`)
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso ? null : iso
}

async function ensureWhatsAppBirthDate(
  call: ToolCall,
  telefone: string,
  provided: unknown,
): Promise<Record<string, string> | null> {
  if (call.channel !== 'whatsapp') return null
  const birthDate = normalizeBirthDate(provided)
  const journey = call.sessionId
    ? await getSessionJourney(call.sessionId, call.tenantSlug, call.actorKey)
    : null
  const recentlyVerified = Boolean(
    journey?.birthDateVerifiedAt &&
    journey.birthDateVerifiedAt.getTime() + 30 * 60_000 > Date.now(),
  )
  if (recentlyVerified) return null
  if ((journey?.birthDateAttempts ?? 0) >= 3) {
    return {
      error: 'BIRTH_DATE_BLOCKED',
      mensagem:
        'Não foi possível validar os dados. Contacte a receção através do contacto da clínica.',
    }
  }
  const profile = await getPatientProfile(normalizePhone(telefone), call.tenantSlug)
  if (!birthDate) {
    return {
      error: 'BIRTH_DATE_REQUIRED',
      mensagem:
        'Para proteger as suas marcações, indique a sua data de nascimento no formato DD/MM/AAAA.',
    }
  }
  if (!profile?.birthDate) {
    return {
      error: 'BIRTH_DATE_UNAVAILABLE',
      mensagem:
        'Não foi possível validar a data de nascimento. Contacte a clínica para uma verificação segura.',
    }
  }
  if (profile.birthDate !== birthDate) {
    const attempts = (journey?.birthDateAttempts ?? 0) + 1
    if (call.sessionId) await persistJourneyState(call, { birthDateAttempts: attempts })
    if (attempts >= 3) {
      return {
        error: 'BIRTH_DATE_BLOCKED',
        mensagem:
          'Não foi possível validar os dados. Contacte a receção através do contacto da clínica.',
      }
    }
    return {
      error: 'BIRTH_DATE_INVALID',
      mensagem:
        'Não foi possível validar a data de nascimento. Contacte a clínica para uma verificação segura.',
    }
  }
  if (call.sessionId) {
    await persistJourneyState(call, {
      birthDate,
      birthDateVerifiedAt: new Date(),
      birthDateAttempts: 0,
    })
  }
  return null
}

async function persistJourneyState(
  call: ToolCall,
  input: {
    currentStage?: 'started' | 'otp_pending' | 'otp_verified' | 'appointment_reserved'
    normalizedPhone?: string
    patientName?: string
    pendingPatientName?: string | null
    birthDate?: string | null
    birthDateVerifiedAt?: Date | null
    birthDateAttempts?: number | null
    isPhoneVerified?: boolean
    specialty?: string
    otpSentAt?: Date
    otpVerifiedAt?: Date
    appointmentReservedAt?: Date
    resolvedUnitId?: string | null
    resolvedSpecialtyId?: string | null
    resolvedProfessionalId?: string | null
    resolvedServiceId?: string | null
    pendingProfessionalId?: string | null
    pendingSpecialtyId?: string | null
    pendingUnitId?: string | null
    pendingServiceId?: string | null
    pendingCatalogIntentUpdatedAt?: Date | null
    resolvedDate?: string | null
    resolvedTime?: string | null
    pendingTime?: string | null
    pendingTimeDate?: string | null
    pendingTimeExpiresAt?: Date | null
    pendingTimeAttempts?: number | null
  },
): Promise<void> {
  if (!call.sessionId) return

  const result = await updateSessionJourney(call.sessionId, call.tenantSlug, undefined, input)
  if (result === 'conflict') {
    logger.warn(
      { event: 'session.journey.conflict', sessionId: call.sessionId, tenantSlug: call.tenantSlug },
      'Não foi possível persistir journey por conflito de actorKey',
    )
  }
}

// F-DISAMBIG (2026-07-25): os IDs canónicos resolvidos numa sessão são estado operacional,
// não uma optimização opcional. Sem esta persistência, a disponibilidade podia ser calculada
// com um contexto diferente do catálogo que o paciente acabou de escolher.
function isCatalogDisambiguationMemoryEnabled(call: ToolCall): boolean {
  return Boolean(call.sessionId)
}

async function loadDisambiguationMemory(call: ToolCall): Promise<{
  resolvedUnitId?: string
  resolvedSpecialtyId?: string
  resolvedProfessionalId?: string
  resolvedServiceId?: string
} | null> {
  if (!isCatalogDisambiguationMemoryEnabled(call) || !call.sessionId) return null
  try {
    const journey = await getSessionJourney(call.sessionId, call.tenantSlug)
    if (!journey) return null
    // These are canonical IDs already resolved from the operational catalog. They are
    // intentionally available to every scheduling session, regardless of optional agent flags.
    return {
      ...(journey.resolvedUnitId ? { resolvedUnitId: journey.resolvedUnitId } : {}),
      ...(journey.resolvedSpecialtyId ? { resolvedSpecialtyId: journey.resolvedSpecialtyId } : {}),
      ...(journey.resolvedProfessionalId
        ? { resolvedProfessionalId: journey.resolvedProfessionalId }
        : {}),
      ...(journey.resolvedServiceId ? { resolvedServiceId: journey.resolvedServiceId } : {}),
    }
  } catch (err) {
    logger.warn(
      {
        event: 'session.journey.read_error',
        sessionId: call.sessionId,
        tenantSlug: call.tenantSlug,
        err,
      },
      'Falha ao ler journey da sessão para memória de desambiguação — a prosseguir sem memória',
    )
    return null
  }
}

async function loadPendingCatalogIntent(call: ToolCall): Promise<{
  pendingProfessionalId?: string
  pendingSpecialtyId?: string
  pendingUnitId?: string
  pendingServiceId?: string
} | null> {
  if (!call.sessionId) return null
  try {
    const journey = await getSessionJourney(call.sessionId, call.tenantSlug)
    if (!journey) return null
    return {
      ...(journey.pendingProfessionalId
        ? { pendingProfessionalId: journey.pendingProfessionalId }
        : {}),
      ...(journey.pendingSpecialtyId ? { pendingSpecialtyId: journey.pendingSpecialtyId } : {}),
      ...(journey.pendingUnitId ? { pendingUnitId: journey.pendingUnitId } : {}),
      ...(journey.pendingServiceId ? { pendingServiceId: journey.pendingServiceId } : {}),
    }
  } catch (err) {
    logger.warn(
      { event: 'session.catalog_intent.read_error', tenantSlug: call.tenantSlug, err },
      'Falha ao ler intenção pendente de catálogo — a prosseguir sem override',
    )
    return null
  }
}

/** Persists newly-resolved canonical catalog IDs for future turns. The write is awaited so a
 * following turn cannot observe a half-resolved context or race with session cleanup. Failures
 * remain best-effort and never turn a valid catalog response into a 500. */
async function persistResolvedCatalogSelection(
  call: ToolCall,
  fields: {
    resolvedUnitId?: string | null
    resolvedSpecialtyId?: string | null
    resolvedProfessionalId?: string | null
    resolvedServiceId?: string | null
  },
): Promise<void> {
  if (!isCatalogDisambiguationMemoryEnabled(call)) return
  if (Object.keys(fields).length === 0) return
  try {
    await persistJourneyState(call, fields)
  } catch (err: unknown) {
    logger.warn(
      {
        event: 'session.journey.persist_error',
        sessionId: call.sessionId,
        tenantSlug: call.tenantSlug,
        err,
      },
      'Falha ao persistir IDs de catálogo resolvidos — não bloqueia a resposta actual',
    )
  }
}

export { generateSlotsForDate }
export type { Slot }

interface ReservarConsultaInput {
  tenantSlug: string
  paciente: string
  data: string
  hora: string
  telefone?: string
  unidade?: string
  unitAddress?: string
  especialidade?: string
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
  insurerId?: string
  scheduleOfferId?: string
}

interface ProposalAppointmentBinding {
  proposalId: string
  scope: ProposalScope
}

function getProposalScope(call: ToolCall): ProposalScope | null {
  if (!call.sessionId || !call.actorKey || call.actorKey.startsWith('admin:')) return null
  return {
    tenantSlug: call.tenantSlug,
    sessionId: call.sessionId,
    actorKey: call.actorKey,
    channel: call.channel ?? 'web',
  }
}

type ReservarConsultaOtpResult =
  | { telefone?: string }
  | {
      error: 'OTP_REQUIRED'
      mensagem: string
    }

type NoShowAssessment = Awaited<ReturnType<typeof scorePatient>>

function readRequiredStringArg(args: Record<string, unknown>, key: string): string | null {
  const value = args[key]
  return typeof value === 'string' ? value : null
}

function readOptionalStringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  return typeof value === 'string' ? value : undefined
}

type OfferSelectionArgs = {
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
  insurerId?: string
}

/** Parses and validates the unitId/specialtyId/professionalId/serviceId (+ optional insurerId) group. */
function parseOfferSelectionArgs(
  args: Record<string, unknown>,
): OfferSelectionArgs | { error: string } {
  const unitId = readRequiredStringArg(args, 'unitId')
  const specialtyId = readRequiredStringArg(args, 'specialtyId')
  const professionalId = readRequiredStringArg(args, 'professionalId')
  const serviceId = readRequiredStringArg(args, 'serviceId')

  if (!unitId || !specialtyId || !professionalId || !serviceId) {
    return {
      error:
        'Parâmetros obrigatórios para a oferta: unitId, specialtyId, professionalId, serviceId',
    }
  }

  const insurerId = readOptionalStringArg(args, 'insurerId')

  return {
    unitId,
    specialtyId,
    professionalId,
    serviceId,
    ...(insurerId ? { insurerId } : {}),
  }
}

function parseReservarConsultaInput(
  args: Record<string, unknown>,
  tenantSlug: string,
): ReservarConsultaInput | { error: string } {
  const paciente = readRequiredStringArg(args, 'paciente')
  const data = readRequiredStringArg(args, 'data')
  const hora = readRequiredStringArg(args, 'hora')

  if (!paciente || !data || !hora) {
    return { error: 'Parâmetros obrigatórios: paciente, data, hora' }
  }

  const normalizedTime = normalizeAppointmentTime(hora)
  if (!normalizedTime.ok) return { error: `${normalizedTime.code}: ${normalizedTime.message}` }

  const offerSelection = parseOfferSelectionArgs(args)
  if ('error' in offerSelection) {
    return offerSelection
  }

  const telefone = readOptionalStringArg(args, 'telefone')
  const unidade = readOptionalStringArg(args, 'unidade')
  const especialidade = readOptionalStringArg(args, 'especialidade')
  const scheduleOfferId = readOptionalStringArg(args, 'scheduleOfferId')

  return {
    tenantSlug,
    paciente,
    data,
    hora: normalizedTime.time,
    ...(telefone ? { telefone } : {}),
    ...(unidade ? { unidade } : {}),
    ...(especialidade ? { especialidade } : {}),
    ...(scheduleOfferId ? { scheduleOfferId } : {}),
    ...offerSelection,
  }
}

interface EntrarNaFilaInput {
  paciente: string
  telefone: string
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
  dataPref?: string
  acceptAnyEligibleUnit: boolean
}

/** Parses and validates entrar_na_fila input, reusing the same helpers as parseReservarConsultaInput. */
function parseEntrarNaFilaInput(
  args: Record<string, unknown>,
): EntrarNaFilaInput | { error: string } {
  const paciente = readRequiredStringArg(args, 'paciente')
  const telefone = readRequiredStringArg(args, 'telefone')
  const offerSelection = parseOfferSelectionArgs(args)

  if (!paciente || !telefone || 'error' in offerSelection) {
    return {
      error:
        'Parâmetros obrigatórios: paciente, telefone, unitId, specialtyId, professionalId, serviceId',
    }
  }

  const dataPref = readOptionalStringArg(args, 'dataPref')
  const acceptAnyEligibleUnit = args['acceptAnyEligibleUnit'] === true

  return {
    paciente,
    telefone,
    unitId: offerSelection.unitId,
    specialtyId: offerSelection.specialtyId,
    professionalId: offerSelection.professionalId,
    serviceId: offerSelection.serviceId,
    ...(dataPref ? { dataPref } : {}),
    acceptAnyEligibleUnit,
  }
}

async function ensureOtpGateForReservation(
  call: ToolCall,
  telefone?: string,
  requireSessionPhone = false,
): Promise<ReservarConsultaOtpResult> {
  const countryCode = call.tenantConfig?.phoneCountryCode ?? '351'
  const sessionId = call.sessionId ?? ''
  const canonicalTelefone = telefone ? toE164(telefone, countryCode) : undefined
  if (!env.OTP_ENABLED) {
    if (requireSessionPhone) {
      const sessionPhone = await getVerifiedPhoneForSession(call.tenantSlug, sessionId)
      return sessionPhone ? { telefone: sessionPhone } : {}
    }
    return canonicalTelefone ? { telefone: canonicalTelefone } : {}
  }
  const verifiedPhone =
    requireSessionPhone || !canonicalTelefone
      ? await getVerifiedPhoneForSession(call.tenantSlug, sessionId)
      : canonicalTelefone

  if (!verifiedPhone) {
    logger.info(
      {
        event: 'otp.gate.no_telefone',
        sessionId,
        hasSessionPhone: Boolean(verifiedPhone),
      },
      'reservar_consulta chamado sem telefone',
    )
  }

  if (!verifiedPhone) {
    return {
      error: 'OTP_REQUIRED',
      mensagem:
        'Para marcar uma consulta é necessário verificar a identidade. Peça o número de telefone do utente e use a ferramenta enviar_otp antes de prosseguir.',
    }
  }

  const verified = await isOtpVerified(call.tenantSlug, sessionId, verifiedPhone, countryCode)
  logger.info(
    { event: 'otp.gate.check', tenantSlug: call.tenantSlug, sessionId, verified },
    'Gate OTP check em reservar_consulta',
  )

  if (!verified) {
    return {
      error: 'OTP_REQUIRED',
      mensagem:
        'Verificação de identidade necessária. O utente já deve ter recebido o código SMS — use verificar_otp com o código que o utente forneceu para confirmar a identidade.',
    }
  }

  return { telefone: verifiedPhone }
}

// Exportada (F3) para ser reaproveitada pelo CRUD manual de consultas no Admin —
// mesma validação de conflito de slot (ausência + índice único) usada pelo agente de chat.
export async function ensureReservableSlot(
  tenantSlug: string,
  data: string,
  hora: string,
  professionalId: string,
): Promise<{ slot: Slot } | { error: string }> {
  const slot = generateSlotsForDate(data, professionalId).find(
    (candidate) => candidate.time === hora,
  )
  if (!slot) {
    return { error: `Horário ${hora} em ${data} não existe na agenda.` }
  }

  // F2 — ausência de profissional: bloqueia a reserva sem revelar o motivo ao utilizador,
  // usando a mesma mensagem genérica de horário já ocupado (mesma UX de indisponibilidade).
  const absent = await isProfessionalAbsentOnDate(tenantSlug, professionalId, data)
  if (absent) {
    return { error: `Horário ${hora} em ${data} já está reservado.` }
  }

  const booked = await isSlotBooked(tenantSlug, slot.id)
  if (booked) {
    return { error: `Horário ${hora} em ${data} já está reservado.` }
  }

  return { slot }
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- retorno é um DTO literal aninhado, tipar explicitamente duplicaria a forma sem benefício real
function buildAppointmentReservation(
  input: ReservarConsultaInput,
  slotId: string,
  noShowScore: NoShowAssessment,
  quote: OfferQuote,
  currency: string,
  proposalBinding?: ProposalAppointmentBinding,
) {
  return {
    tenantSlug: input.tenantSlug,
    slotId,
    ...(proposalBinding
      ? {
          proposalId: proposalBinding.proposalId,
          proposalSessionId: proposalBinding.scope.sessionId,
          proposalActorKey: proposalBinding.scope.actorKey,
          proposalChannel: proposalBinding.scope.channel,
        }
      : {}),
    paciente: input.paciente,
    date: input.data,
    time: input.hora,
    ...(input.telefone ? { telefone: input.telefone } : {}),
    unidade: quote.offer.unitName,
    offerId: quote.offer.id,
    unitId: quote.offer.unitId,
    specialtyId: quote.offer.specialtyId,
    professionalId: quote.offer.professionalId,
    serviceId: quote.offer.serviceId,
    offerSnapshot: {
      unitName: quote.offer.unitName,
      specialtyName: quote.offer.specialtyName,
      professionalName: quote.offer.professionalName,
      serviceName: quote.offer.serviceName,
      eligibilityRequired: quote.offer.eligibilityRequired,
      returnEligibilityRole: quote.offer.returnEligibilityRole,
    },
    commercialSnapshot: {
      privatePriceCents: quote.privatePriceCents,
      coveragePercent: quote.insurer?.coveragePercent ?? 0,
      coverageCents: quote.coverageCents,
      patientCopaymentCents: quote.patientPriceCents,
      currency,
      regime: quote.insurer ? ('partner_insurance' as const) : ('private' as const),
      ...(quote.insurer
        ? { insurerId: quote.insurer.insurerId, insurerName: quote.insurer.insurerName }
        : {}),
      effectiveAt: new Date(),
    },
    noShowScore: noShowScore.score,
    noShowRisk: noShowScore.risk,
    noShowFactors: noShowScore.factors,
  }
}

async function persistReservedJourney(
  call: ToolCall,
  telefone: string | undefined,
  especialidade: string | undefined,
): Promise<void> {
  await persistJourneyState(call, {
    currentStage: 'appointment_reserved',
    ...(telefone ? { normalizedPhone: normalizePhone(telefone), isPhoneVerified: true } : {}),
    ...(especialidade ? { specialty: especialidade } : {}),
    appointmentReservedAt: new Date(),
    pendingProfessionalId: null,
    pendingSpecialtyId: null,
    pendingUnitId: null,
    pendingServiceId: null,
    pendingCatalogIntentUpdatedAt: null,
    resolvedDate: null,
    resolvedTime: null,
    pendingTime: null,
    pendingTimeDate: null,
    pendingTimeExpiresAt: null,
    pendingTimeAttempts: null,
  })
}

async function clearPendingCatalogIntent(call: ToolCall): Promise<void> {
  await persistJourneyState(call, {
    pendingProfessionalId: null,
    pendingSpecialtyId: null,
    pendingUnitId: null,
    pendingServiceId: null,
    pendingCatalogIntentUpdatedAt: null,
    resolvedDate: null,
    resolvedTime: null,
    pendingTime: null,
    pendingTimeDate: null,
    pendingTimeExpiresAt: null,
    pendingTimeAttempts: null,
  })
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- retorno é um DTO literal com spreads condicionais, tipar explicitamente duplicaria a forma sem benefício real
function buildReservationResponse(
  input: ReservarConsultaInput,
  consultaId: string,
  existentes: Awaited<ReturnType<typeof getAppointmentsByPhone>>,
  noShowScore: NoShowAssessment,
) {
  const specialtyInfo = input.especialidade ? ` | Especialidade: ${input.especialidade}` : ''
  const unidadeInfo = input.unidade ? ` | Unidade: ${input.unidade}` : ''
  const addressInfo = input.unitAddress ? ` | Morada: ${input.unitAddress}` : ''
  const base = {
    sucesso: true,
    consultaId,
    // NOTA (2026-07-24): `mensagem` é texto 100% destinado ao utilizador final — desde o Fix 5
    // de anti-alucinação (server/src/services/llm.service.ts, resolveBookingAwareFinalText),
    // este campo é devolvido verbatim ao utilizador em caso de sucesso, sem passar pela
    // reformulação do LLM. Nunca incluir aqui instruções dirigidas ao LLM (isso pertence a
    // `instrucao_assistente`, que o LLM lê no JSON da tool mas que nunca é mostrado ao utilizador).
    mensagem: `Consulta confirmada! ID: ${consultaId} | Paciente: ${input.paciente} | Data: ${input.data} | Hora: ${input.hora}${specialtyInfo}${unidadeInfo}${addressInfo}.`,
    // `detalhes` expõe os mesmos dados de `mensagem` de forma estruturada — permite que
    // `llm.service.ts` (resolveBookingAwareFinalText) construa a confirmação no idioma
    // detetado da conversa em vez de forçar sempre o texto em português (2026-07-24: sem isto,
    // o Fix 5 de anti-alucinação fazia o utilizador receber sempre a confirmação em português,
    // mesmo a conversar em inglês, porque deixou de passar pela reformulação/tradução do LLM).
    detalhes: {
      consultaId,
      paciente: input.paciente,
      data: input.data,
      hora: input.hora,
      ...(input.unidade ? { unidade: input.unidade } : {}),
      ...(input.especialidade ? { especialidade: input.especialidade } : {}),
      ...(input.unitAddress ? { morada: input.unitAddress } : {}),
    },
    instrucao_assistente: `Mostra sempre o ID da consulta (${consultaId}) de forma clara ao paciente — ele precisa deste ID para cancelar a marcação mais tarde.`,
    ...(existentes.length > 0
      ? {
          aviso_consulta_existente: {
            // NOTA (2026-07-24): este bloco é inteiramente LLM-facing — desde o Fix 5 de
            // anti-alucinação, o texto final devolvido ao utilizador em caso de sucesso já não passa
            // pela reformulação do LLM (ver `resolveBookingAwareFinalText`/`formatBookingWarnings` em
            // `llm.service.ts`, que constroem o aviso directamente a partir de `quantidade`). Nunca
            // usar aqui uma chave `mensagem` — reservada a texto 100% destinado ao utilizador final.
            quantidade: existentes.length,
            instrucao_assistente: `${input.paciente} já tinha ${existentes.length} consulta(s) agendada(s). Informe o paciente e confirme se pretende esta nova marcacão adicionalmente.`,
            consultas_anteriores: existentes.map((a) => ({
              id: a.shortCode,
              data: a.date,
              hora: a.time,
            })),
          },
        }
      : {}),
  }

  if (noShowScore.risk !== 'high') {
    return base
  }

  return {
    ...base,
    aviso_risco: {
      nivel: 'Alto',
      score: noShowScore.score,
      fatores: noShowScore.factors,
      instrucao:
        'Este paciente tem risco elevado de falta. Informe-o gentilmente da importância de confirmar ou cancelar com antecedência caso não possa comparecer, e lembre o ID da consulta.',
    },
  }
}

async function handleBuscarDisponibilidade(
  args: Record<string, unknown>,
  call: ToolCall,
): Promise<unknown> {
  const tenantSlug = call.tenantSlug
  const data = typeof args['data'] === 'string' ? args['data'] : null
  let professionalId = typeof args['professionalId'] === 'string' ? args['professionalId'] : null
  if (!data) return { error: 'Parâmetro "data" é obrigatório (formato: YYYY-MM-DD)' }

  const pendingIntent = await loadPendingCatalogIntent(call)
  if (pendingIntent?.pendingProfessionalId) {
    const catalog = await getOperationalCatalog(tenantSlug)
    const currentExplicitProfessional =
      call.userTurnText && catalog
        ? extractExplicitCatalogIntent(catalog, call.userTurnText).professionalId
        : undefined
    if (!currentExplicitProfessional) professionalId = pendingIntent.pendingProfessionalId
  }
  if (!professionalId) {
    return {
      error:
        'Parâmetro "professionalId" é obrigatório — chama listar_opcoes_agenda primeiro para obter o ID canónico do profissional.',
    }
  }

  // Do not expose a schedule until the catalog context is complete when a
  // professional has more than one operational unit or service.  The route
  // uses allowIncompleteContext only while preserving a clicked time as
  // pendingTime; normal LLM calls must resolve the missing catalog field first.
  if (!args['allowIncompleteContext'] && call.sessionId) {
    const catalog = await getOperationalCatalog(tenantSlug)
    const journey = await getSessionJourney(call.sessionId, tenantSlug)
    const professional = catalog?.professionals.find(
      (candidate) => candidate.id === professionalId && candidate.active,
    )
    if (catalog && journey && professional) {
      const activeUnits = professional.unitIds.filter((unitId) =>
        catalog.units.some((unit) => unit.id === unitId && unit.active),
      )
      const selectedUnitId = journey.pendingUnitId ?? journey.resolvedUnitId
      if (!selectedUnitId && activeUnits.length > 1) {
        return {
          error: 'MISSING_BOOKING_CONTEXT',
          mensagem: `Em que unidade pretende marcar com ${professional.name}?`,
          horarios: [],
        }
      }
      const serviceId = journey.pendingServiceId ?? journey.resolvedServiceId
      const eligibleOffers = catalog.offers.filter(
        (offer) =>
          offer.active &&
          !offer.eligibilityRequired &&
          offer.professionalId === professional.id &&
          (!selectedUnitId || offer.unitId === selectedUnitId),
      )
      const serviceIds = new Set(eligibleOffers.map((offer) => offer.serviceId))
      if (!serviceId && serviceIds.size > 1) {
        return {
          error: 'MISSING_BOOKING_CONTEXT',
          mensagem: `Qual serviço pretende marcar com ${professional.name}?`,
          horarios: [],
        }
      }
    }
  }

  const allSlots = generateSlotsForDate(data, professionalId)
  if (allSlots.length === 0) {
    return {
      mensagem: `${data} é domingo. Consultas disponíveis de segunda a sábado.`,
      horarios: [],
    }
  }

  // F2 — ausência de profissional: nenhum horário é devolvido nesse dia, com a mesma
  // mensagem/UX de agenda lotada (não se revela o motivo da indisponibilidade).
  const absent = await isProfessionalAbsentOnDate(tenantSlug, professionalId, data)
  if (absent) {
    return { mensagem: `Agenda lotada em ${data}. Tente outra data.`, horarios: [] }
  }

  // O slotId já embute o professionalId (ver generateSlotsForDate), pelo que a comparação
  // abaixo só considera ocupado um horário para O MESMO profissional — a disponibilidade
  // de outros profissionais no mesmo dia/hora nunca é afectada.
  const bookedIds = new Set(await getBookedSlotIds(tenantSlug, data))
  let busy: Awaited<ReturnType<typeof getBusyIntervalsForDate>>
  try {
    busy = await getBusyIntervalsForDate({
      tenantSlug,
      professionalId,
      date: data,
      timezone: call.tenantConfig?.timezone ?? '',
      useCache: args['forceFresh'] !== true,
    })
  } catch (error) {
    if (error instanceof CalendarAvailabilityError) {
      logger.warn(
        {
          event: 'calendar.availability_failed',
          tenantSlug,
          professionalId,
          reasonCode: error.technicalReason ?? error.code,
        },
        'Google Calendar availability failed',
      )
      return {
        mensagem:
          error.code === 'MISSING_FREEBUSY_SCOPE' || error.code === 'CALENDAR_RECONNECTION_REQUIRED'
            ? 'A agenda deste profissional precisa de ser reconectada. Escolha outro profissional ou contacte a clínica.'
            : 'A agenda deste profissional está temporariamente indisponível. Escolha outro profissional ou outra data.',
        horarios: [],
        calendarStatus: error.code,
      }
    }
    throw error
  }

  const available = allSlots.filter((s) => {
    if (bookedIds.has(s.id)) return false
    if (!busy) return true
    const timezone = call.tenantConfig?.timezone
    if (!timezone) return false
    const start = new Date(localDateTimeToEpoch(data, s.time, timezone))
    const end = new Date(start.getTime() + s.duration * 60_000)
    return !intervalOverlapsBusy(start, end, busy)
  })

  if (available.length === 0) {
    return { mensagem: `Agenda lotada em ${data}. Tente outra data.`, horarios: [] }
  }

  return {
    data,
    horarios: available.map((s) => ({ horario: s.time, duracao: `${s.duration} min` })),
  }
}

/**
 * Validates the quoted offer for a reservation: must exist and, when eligibility is required,
 * must already be an approved eligible-return offer. Returns the quote itself when valid.
 */
// Exportada (F3) para ser reaproveitada pelo CRUD manual de consultas no Admin.
export function resolveOfferForReservation(
  quote: OfferQuote | null,
): OfferQuote | { error: string; mensagem?: string } {
  if (!quote) {
    return {
      error:
        'A combinação de unidade, especialidade, profissional e serviço não corresponde a uma oferta ativa.',
    }
  }
  if (quote.offer.eligibilityRequired && quote.offer.returnEligibilityRole !== 'eligible_return') {
    return {
      error: 'ELIGIBILITY_REQUIRED',
      mensagem:
        'Esta oferta exige validação de elegibilidade antes de poder conceder qualquer condição comercial.',
    }
  }
  return quote
}

/** Consumes a free-return grant and creates the appointment. Assumes telefone is already present. */
async function createReturnEligibleReservation(
  call: ToolCall,
  input: ReservarConsultaInput,
  telefone: string,
  quote: OfferQuote,
  reservation: ReturnType<typeof buildAppointmentReservation>,
  proposalBinding?: ProposalAppointmentBinding,
): Promise<{ id: string; shortCode: string }> {
  const returnAt = new Date(`${input.data}T${input.hora}:00.000Z`)
  return consumeReturnGrantAndCreateAppointment({
    tenantSlug: input.tenantSlug,
    normalizedPhone: normalizePhone(telefone),
    professionalId: quote.offer.professionalId,
    specialtyId: quote.offer.specialtyId,
    returnAt,
    actor: call.sessionId ? `session:${call.sessionId}` : 'chat',
    appointment: {
      ...reservation,
      commercialSnapshot: buildFreeReturnCommercialSnapshot(reservation.commercialSnapshot),
    },
    ...(proposalBinding
      ? { proposalId: proposalBinding.proposalId, proposalBinding: proposalBinding.scope }
      : {}),
  })
}

function mapReservationError(
  error: unknown,
  input: ReservarConsultaInput,
): { error: string; mensagem?: string } {
  if (error instanceof AppointmentSlotConflictError) {
    return { error: `Horário ${input.hora} em ${input.data} já está reservado.` }
  }
  if (error instanceof ReturnEligibilityError) {
    return { error: 'ELIGIBILITY_REQUIRED', mensagem: error.message }
  }

  throw error
}

/** Creates the appointment record (normal or free-return), translating repository errors. */
async function createReservationRecord(
  call: ToolCall,
  quote: OfferQuote,
  input: ReservarConsultaInput,
  slotId: string,
  noShowScore: NoShowAssessment,
  proposalBinding?: ProposalAppointmentBinding,
): Promise<
  | {
      consultaId: string
      shortCode: string
      status: 'active' | 'pending_payment'
      paymentAmountCents: number
      paymentRequiredAtBooking: boolean
      unitName: string
      specialtyName: string
      noShowScore: number
      noShowRisk: NoShowAssessment['risk']
      noShowFactors: string[]
    }
  | { error: string; mensagem?: string }
> {
  const isReturnEligible = quote.offer.returnEligibilityRole === 'eligible_return'
  if (isReturnEligible && !input.telefone) {
    return {
      error: 'ELIGIBILITY_REQUIRED',
      mensagem: 'O retorno gratuito exige telefone verificado.',
    }
  }

  const paymentConfig = call.tenantConfig?.payment
  // Eligible return appointments are free by definition, even when the tenant requires
  // payment for ordinary bookings.
  const needsPayment = !isReturnEligible && paymentConfig?.enabled && paymentConfig?.mandatory
  const reservation = buildAppointmentReservation(
    input,
    slotId,
    noShowScore,
    quote,
    call.tenantConfig?.payment?.currency ?? 'EUR',
    proposalBinding,
  )
  const reservationWithPaymentSnapshot = {
    ...reservation,
    paymentRequiredAtBooking: Boolean(needsPayment),
  }
  const calendarConnection = await findProfessionalCalendarConnection(
    input.tenantSlug,
    input.professionalId,
  )
  const calendarEnabled = calendarConnection?.availabilityEnabled === true
  const reservationWithCalendar = calendarEnabled
    ? {
        ...reservationWithPaymentSnapshot,
        calendarSync: {
          status: 'processing' as const,
          ...(call.tenantConfig?.timezone ? { timezone: call.tenantConfig.timezone } : {}),
          attempts: 0,
          lastAttemptAt: new Date(),
          operation: 'upsert' as const,
          eventKind: needsPayment ? ('hold' as const) : ('appointment' as const),
        },
      }
    : reservationWithPaymentSnapshot

  try {
    const created = isReturnEligible
      ? // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- guarded above
        await createReturnEligibleReservation(
          call,
          input,
          input.telefone!,
          quote,
          reservationWithCalendar,
          proposalBinding,
        )
      : await createAppointment({
          ...reservationWithCalendar,
          // create directly as pending_payment when payment is mandatory — no race condition window
          ...(needsPayment ? { initialStatus: 'pending_payment' as const } : {}),
        })
    if (calendarEnabled) {
      let createdEventId: string | undefined
      try {
        const catalog = await getOperationalCatalog(input.tenantSlug)
        const durationMinutes =
          catalog?.services.find((service) => service.id === input.serviceId)?.durationMinutes ?? 30
        const eventId = await createCalendarEventSynchronously({
          appointment: {
            _id: new Types.ObjectId(created.id),
            tenantSlug: input.tenantSlug,
            professionalId: input.professionalId,
            paciente: input.paciente,
            ...(input.telefone ? { telefone: input.telefone } : {}),
            specialtyId: input.specialtyId,
            specialtyName: quote.offer.specialtyName,
            clinicName: quote.offer.unitName,
            serviceId: input.serviceId,
            unitId: input.unitId,
            date: input.data,
            time: input.hora,
            // The Calendar payload is identical for a hold and an active booking;
            // the MongoDB appointment remains pending_payment when required.
            status: 'active',
            calendarSync: { status: 'processing', attempts: 0 },
            calendarEventKind: needsPayment ? 'hold' : 'appointment',
          },
          timezone: call.tenantConfig?.timezone ?? '',
          durationMinutes,
          includePatientDetailsInDescription:
            !needsPayment &&
            call.tenantConfig?.googleCalendar?.includePatientDetailsInDescription === true,
          includeClinicNameInTitle:
            !needsPayment && call.tenantConfig?.googleCalendar?.includeClinicNameInTitle === true,
          includeSpecialtyInTitle:
            !needsPayment && call.tenantConfig?.googleCalendar?.includeSpecialtyInTitle === true,
          includePatientNameInTitle:
            !needsPayment && call.tenantConfig?.googleCalendar?.includePatientNameInTitle === true,
        })
        if (!eventId) throw new Error('Google Calendar event was not created')
        createdEventId = eventId
        await markCalendarSyncCreated(
          input.tenantSlug,
          created.id,
          eventId,
          call.tenantConfig?.timezone ?? '',
        )
        invalidateCalendarAvailabilityCache({
          tenantSlug: input.tenantSlug,
          professionalId: input.professionalId,
          date: input.data,
        })
      } catch (error) {
        if (createdEventId) {
          try {
            await deleteCalendarEventSynchronously({
              tenantSlug: input.tenantSlug,
              professionalId: input.professionalId,
              eventId: createdEventId,
            })
          } catch (cleanupError) {
            logger.error(
              {
                event: 'calendar.sync.rollback_failed',
                tenantSlug: input.tenantSlug,
                professionalId: input.professionalId,
                errorName: cleanupError instanceof Error ? cleanupError.name : 'UnknownError',
              },
              'Calendar event rollback failed; the worker will retry cleanup',
            )
          }
        }
        await cancelAppointment(created.id, input.tenantSlug)
        throw new Error(
          error instanceof CalendarAvailabilityError
            ? error.message
            : 'Não foi possível confirmar o horário no Google Calendar.',
        )
      }
    }
    return {
      consultaId: created.id,
      shortCode: created.shortCode,
      status: needsPayment ? 'pending_payment' : 'active',
      paymentRequiredAtBooking: Boolean(needsPayment),
      paymentAmountCents: isReturnEligible
        ? 0
        : reservation.commercialSnapshot.patientCopaymentCents,
      unitName: quote.offer.unitName,
      specialtyName: quote.offer.specialtyName,
      noShowScore: noShowScore.score,
      noShowRisk: noShowScore.risk,
      noShowFactors: noShowScore.factors,
    }
  } catch (error) {
    return mapReservationError(error, input)
  }
}

/** Idempotent DB effects; notification attempts are guarded by a proposal-level CAS marker. */
async function notifyReservationSideEffects(
  call: ToolCall,
  input: ReservarConsultaInput,
  consultaId: string,
  shortCode: string,
  unitName: string | undefined,
  noShowScore: NoShowAssessment,
): Promise<void> {
  await sendReminder(
    {
      // O SMS é sempre destinado ao paciente — usa o shortCode amigável, nunca o ObjectId interno.
      consultaId: shortCode,
      paciente: input.paciente,
      date: input.data,
      time: input.hora,
      tenantSlug: input.tenantSlug,
      ...(input.telefone ? { telefone: input.telefone } : {}),
    },
    call.tenantConfig?.notifications,
  )
  logger.info(
    {
      event: 'noshow.scored',
      consultaId,
      shortCode,
      paciente: redactPatient(input.paciente),
      score: noShowScore.score,
      risk: noShowScore.risk,
    },
    'No-show risk assessed at booking',
  )

  // Update patient profile (fire-and-forget — never blocks booking)
  if (input.telefone) {
    await upsertPatientProfile({
      telefone: input.telefone,
      tenantSlug: input.tenantSlug,
      nome: input.paciente,
      ...(unitName ? { unidade: unitName } : {}),
    })
  }
}

async function handleReservarConsulta(
  args: Record<string, unknown>,
  call: ToolCall,
): Promise<unknown> {
  const proposalScope = getProposalScope(call)
  if (!proposalScope) {
    return {
      error: 'SESSION_BINDING_REQUIRED',
      mensagem: 'Não foi possível vincular a proposta à sessão actual.',
    }
  }
  if (
    !(await getSessionConsent(
      proposalScope.sessionId,
      proposalScope.tenantSlug,
      proposalScope.actorKey,
    ))
  ) {
    return {
      error: 'CONSENT_REQUIRED',
      mensagem: 'É necessário aceitar o tratamento de dados antes de solicitar uma marcação.',
    }
  }
  const previousProposal = await invalidateCurrentProposal(proposalScope)
  if (previousProposal === 'confirming') {
    return {
      error: 'PROPOSAL_CONFIRMATION_IN_PROGRESS',
      mensagem: 'A confirmação anterior ainda está a ser processada.',
    }
  }

  const parsedInput = parseReservarConsultaInput(args, call.tenantSlug)
  if ('error' in parsedInput) {
    return parsedInput
  }

  // The model's phone argument is never a source of identity. OTP is checked against the
  // verified phone persisted for this exact session.
  const otpGate = await ensureOtpGateForReservation(call, parsedInput.telefone, true)
  if ('error' in otpGate) {
    return otpGate
  }
  const isWhatsAppReschedule =
    call.channel === 'whatsapp' &&
    /\b(?:remarcar|reagendar|alterar|mudar|trocar)\b[\s\S]*\b(?:consulta|marcação|marcacao|horário|horario)\b/i.test(
      call.userTurnText ?? '',
    )
  if (isWhatsAppReschedule) {
    const birthDateGate = await ensureWhatsAppBirthDate(
      call,
      otpGate.telefone ?? '',
      typeof args['dataNascimento'] === 'string' ? args['dataNascimento'] : undefined,
    )
    if (birthDateGate) return birthDateGate
  }

  const { telefone: _untrustedToolPhone, ...proposalFields } = parsedInput
  void _untrustedToolPhone
  const input: ReservarConsultaInput = {
    ...proposalFields,
    ...(otpGate.telefone ? { telefone: otpGate.telefone } : {}),
  }

  // Resilience: the LLM sometimes passes display names instead of canonical IDs.
  // Try to resolve name-based values to canonical IDs before quoting.
  // Only applied when the exact-ID quote fails — avoids touching correct calls.
  const rawQuote = await quoteActiveOfferBySelection(input.tenantSlug, input, input.insurerId)
  let resolvedInput = input
  if (!rawQuote) {
    logger.info(
      {
        event: 'reservar_consulta.quote_miss',
        unitId: input.unitId,
        specialtyId: input.specialtyId,
        professionalId: input.professionalId,
        serviceId: input.serviceId,
      },
      'Exact-ID quote returned null — attempting fuzzy resolution',
    )
    const catalog = await getOperationalCatalog(input.tenantSlug)
    if (catalog) {
      const resolvedUnit = catalog.units.find(
        (u) => u.active && matchesCatalogFilter(input.unitId, u.id, u.name),
      )
      const resolvedSpecialty = catalog.specialties.find(
        (s) => s.active && matchesCatalogFilter(input.specialtyId, s.id, s.name),
      )
      const resolvedProfessional = catalog.professionals.find(
        (p) => p.active && matchesCatalogFilter(input.professionalId, p.id, p.name),
      )
      const resolvedService = catalog.services.find(
        (s) => s.active && matchesCatalogFilter(input.serviceId, s.id, s.name),
      )
      logger.info(
        {
          event: 'reservar_consulta.fuzzy_result',
          resolvedUnit: resolvedUnit?.id,
          resolvedSpecialty: resolvedSpecialty?.id,
          resolvedProfessional: resolvedProfessional?.id,
          resolvedService: resolvedService?.id,
        },
        'Fuzzy resolution result',
      )
      if (resolvedUnit && resolvedSpecialty && resolvedProfessional && resolvedService) {
        resolvedInput = {
          ...input,
          unitId: resolvedUnit.id,
          specialtyId: resolvedSpecialty.id,
          professionalId: resolvedProfessional.id,
          serviceId: resolvedService.id,
        }
        logger.info(
          {
            event: 'reservar_consulta.ids_resolved',
            original: {
              unitId: input.unitId,
              specialtyId: input.specialtyId,
              professionalId: input.professionalId,
              serviceId: input.serviceId,
            },
            resolved: {
              unitId: resolvedUnit.id,
              specialtyId: resolvedSpecialty.id,
              professionalId: resolvedProfessional.id,
              serviceId: resolvedService.id,
            },
          },
          'Resolved display-name IDs to canonical IDs',
        )
      }
    }
  }
  const resolvedQuote =
    rawQuote ??
    // Only retry if fuzzy matching actually changed the IDs — avoids a redundant second call
    // when the IDs were already canonical (which would just return null again).
    (resolvedInput !== input
      ? await quoteActiveOfferBySelection(
          resolvedInput.tenantSlug,
          resolvedInput,
          resolvedInput.insurerId,
        )
      : null)
  const quote = resolveOfferForReservation(resolvedQuote)
  if ('error' in quote) {
    return {
      ...quote,
      dica: 'Chama listar_opcoes_agenda com unidade e especialidade para obter os IDs can\u00f3nicos correctos (unitId, specialtyId, professionalId, serviceId) e tenta novamente.',
    }
  }

  const effectiveInput = resolvedQuote === rawQuote ? input : resolvedInput

  const slotResult = await ensureReservableSlot(
    effectiveInput.tenantSlug,
    effectiveInput.data,
    effectiveInput.hora,
    effectiveInput.professionalId,
  )
  if ('error' in slotResult) {
    return slotResult
  }

  const operationalCatalog = await getOperationalCatalog(effectiveInput.tenantSlug)
  const serviceDurationMinutes =
    operationalCatalog?.services.find((service) => service.id === effectiveInput.serviceId)
      ?.durationMinutes ?? 30

  try {
    await assertCalendarSlotAvailable({
      tenantSlug: effectiveInput.tenantSlug,
      professionalId: effectiveInput.professionalId,
      date: effectiveInput.data,
      time: effectiveInput.hora,
      durationMinutes: serviceDurationMinutes,
      timezone: call.tenantConfig?.timezone ?? '',
    })
  } catch (error) {
    if (error instanceof CalendarAvailabilityError) {
      logger.warn(
        {
          event: 'calendar.slot_validation_failed',
          tenantSlug: effectiveInput.tenantSlug,
          professionalId: effectiveInput.professionalId,
          reasonCode: error.technicalReason ?? error.code,
        },
        'Google Calendar slot validation failed',
      )
      const alternatives =
        error.code === 'SLOT_UNAVAILABLE'
          ? await handleBuscarDisponibilidade(
              { data: effectiveInput.data, professionalId: effectiveInput.professionalId },
              call,
            )
          : undefined
      return {
        error: error.code === 'SLOT_UNAVAILABLE' ? 'SLOT_UNAVAILABLE' : error.code,
        mensagem: error.message,
        ...(alternatives && typeof alternatives === 'object' ? alternatives : {}),
      }
    }
    throw error
  }

  const proposal = await createProposal({
    ...proposalScope,
    paciente: effectiveInput.paciente,
    ...(effectiveInput.telefone ? { telefone: effectiveInput.telefone } : {}),
    unitId: effectiveInput.unitId,
    specialtyId: effectiveInput.specialtyId,
    professionalId: effectiveInput.professionalId,
    serviceId: effectiveInput.serviceId,
    ...(quote.offer.unitAddress ? { unitAddress: quote.offer.unitAddress } : {}),
    ...(effectiveInput.insurerId ? { insurerId: effectiveInput.insurerId } : {}),
    data: effectiveInput.data,
    hora: effectiveInput.hora,
    unidade: quote.offer.unitName,
    ...(effectiveInput.scheduleOfferId ? { scheduleOfferId: effectiveInput.scheduleOfferId } : {}),
  })

  return {
    sucesso: true,
    propostaId: proposal.proposalId,
    proposta: {
      resumo: {
        unidade: quote.offer.unitName,
        ...(quote.offer.unitAddress ? { morada: quote.offer.unitAddress } : {}),
        especialidade: quote.offer.specialtyName,
        servico: quote.offer.serviceName,
        profissional: quote.offer.professionalName,
        data: effectiveInput.data,
        hora: effectiveInput.hora,
      },
      expiresAt: proposal.expiresAt.toISOString(),
    },
    mensagem: [
      'Confirme os dados da proposta:',
      `Especialidade: ${quote.offer.specialtyName}`,
      `Serviço: ${quote.offer.serviceName}`,
      `Profissional: ${quote.offer.professionalName}`,
      `Data: ${effectiveInput.data}`,
      `Hora: ${effectiveInput.hora}`,
      `Unidade: ${quote.offer.unitName}`,
      ...(quote.offer.unitAddress ? [`Morada: ${quote.offer.unitAddress}`] : []),
      'Confirma?',
    ].join('\n'),
    instrucao_assistente:
      'A proposta não é uma consulta marcada. Só confirma se o turno literal mais recente do utilizador for uma afirmação inequívoca; nunca aceites dúvida, negação, ressalva ou mudança como confirmação.',
  }
}

const ConfirmProposalArgsSchema = z.object({
  propostaId: z.string().uuid(),
  confirmacao: z.string().trim().min(1).max(200),
})

const InvalidateProposalArgsSchema = z.object({
  propostaId: z.string().uuid(),
  motivo: z.enum(['alterar', 'cancelar']),
})

class ProposalConfirmationFailure extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ProposalConfirmationFailure'
  }
}

function getErrorCodeFromUnknown(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

async function handleConfirmarPropostaConsulta(
  args: Record<string, unknown>,
  call: ToolCall,
): Promise<unknown> {
  const parsed = ConfirmProposalArgsSchema.safeParse(args)
  const scope = getProposalScope(call)
  if (!parsed.success || !scope) return { code: 'PROPOSAL_NOT_FOUND' }
  if (!(await getSessionConsent(scope.sessionId, scope.tenantSlug, scope.actorKey))) {
    return { confirmado: false, code: 'CONSENT_REQUIRED' }
  }
  const proposalWasPendingAtStart = call.pendingProposalIdAtTurnStart === parsed.data.propostaId
  if (
    !call.explicitProposalConfirmation &&
    (!proposalWasPendingAtStart || !isUnambiguousProposalAffirmation(call.userTurnText))
  ) {
    return { confirmado: false, code: 'CONFIRMATION_NOT_EXPLICIT' }
  }

  let noShowScore: NoShowAssessment | undefined
  let existingAppointments: Awaited<ReturnType<typeof getAppointmentsByPhone>> = []
  let selectedInput: ReservarConsultaInput | undefined
  const proposalBinding = { proposalId: parsed.data.propostaId, scope }

  let confirmation: Awaited<ReturnType<typeof confirmProposal>>
  try {
    confirmation = await confirmProposal({
      scope,
      proposalId: parsed.data.propostaId,
      ...(call.userTurnText !== undefined ? { literalUserTurn: call.userTurnText } : {}),
      ...(call.explicitProposalConfirmation !== undefined
        ? { explicitAction: call.explicitProposalConfirmation }
        : {}),
      callbacks: {
        create: async (proposal) => {
          if (env.OTP_ENABLED) {
            const currentVerifiedPhone = await getVerifiedPhoneForSession(
              proposal.tenantSlug,
              proposal.sessionId,
            )
            if (
              !proposal.telefone ||
              currentVerifiedPhone !== proposal.telefone ||
              !(await isOtpVerified(
                proposal.tenantSlug,
                proposal.sessionId,
                proposal.telefone,
                call.tenantConfig?.phoneCountryCode ?? '351',
              ))
            ) {
              throw new Error(
                'A verificação de identidade expirou. Verifique novamente o telefone.',
              )
            }
          }
          const quoteResult = resolveOfferForReservation(
            await quoteActiveOfferBySelection(
              proposal.tenantSlug,
              {
                unitId: proposal.unitId,
                specialtyId: proposal.specialtyId,
                professionalId: proposal.professionalId,
                serviceId: proposal.serviceId,
              },
              proposal.insurerId,
            ),
          )
          if ('error' in quoteResult) {
            throw new ProposalConfirmationFailure(
              quoteResult.error,
              quoteResult.mensagem ?? quoteResult.error,
            )
          }
          const slotResult = await ensureReservableSlot(
            proposal.tenantSlug,
            proposal.data,
            proposal.hora,
            proposal.professionalId,
          )
          if ('error' in slotResult) {
            throw new ProposalConfirmationFailure('SLOT_UNAVAILABLE', slotResult.error)
          }
          const operationalCatalog = await getOperationalCatalog(proposal.tenantSlug)
          const serviceDurationMinutes =
            operationalCatalog?.services.find((service) => service.id === proposal.serviceId)
              ?.durationMinutes ?? 30
          try {
            await assertCalendarSlotAvailable({
              tenantSlug: proposal.tenantSlug,
              professionalId: proposal.professionalId,
              date: proposal.data,
              time: proposal.hora,
              durationMinutes: serviceDurationMinutes,
              timezone: call.tenantConfig?.timezone ?? '',
            })
          } catch (error) {
            if (error instanceof CalendarAvailabilityError) {
              const alternatives =
                error.code === 'SLOT_UNAVAILABLE'
                  ? await handleBuscarDisponibilidade(
                      { data: proposal.data, professionalId: proposal.professionalId },
                      call,
                    )
                  : undefined
              throw new ProposalConfirmationFailure(
                error.code === 'SLOT_UNAVAILABLE' ? 'SLOT_UNAVAILABLE' : error.code,
                error.message,
                alternatives && typeof alternatives === 'object'
                  ? (alternatives as Record<string, unknown>)
                  : undefined,
              )
            }
            throw error
          }

          const input: ReservarConsultaInput = {
            tenantSlug: proposal.tenantSlug,
            paciente: proposal.paciente,
            data: proposal.data,
            hora: proposal.hora,
            ...(proposal.telefone ? { telefone: proposal.telefone } : {}),
            ...(quoteResult.offer.unitName ? { unidade: quoteResult.offer.unitName } : {}),
            ...(quoteResult.offer.unitAddress
              ? { unitAddress: quoteResult.offer.unitAddress }
              : {}),
            especialidade: quoteResult.offer.specialtyName,
            unitId: proposal.unitId,
            specialtyId: proposal.specialtyId,
            professionalId: proposal.professionalId,
            serviceId: proposal.serviceId,
            ...(proposal.insurerId ? { insurerId: proposal.insurerId } : {}),
          }
          selectedInput = input
          const today = new Date().toISOString().slice(0, 10)
          existingAppointments = input.telefone
            ? await getAppointmentsByPhone(input.telefone, input.tenantSlug, { dateFrom: today })
            : []
          noShowScore = await scorePatient(input.paciente, input.tenantSlug, {
            date: input.data,
            time: input.hora,
          })
          const result = await createReservationRecord(
            call,
            quoteResult,
            input,
            slotResult.slot.id,
            noShowScore,
            proposalBinding,
          )
          if ('error' in result) {
            const slotUnavailable =
              result.error.startsWith('Horário ') && result.error.includes('já está reservado')
            throw new ProposalConfirmationFailure(
              slotUnavailable ? 'SLOT_UNAVAILABLE' : result.error,
              result.mensagem ?? result.error,
            )
          }
          return {
            id: result.consultaId,
            shortCode: result.shortCode,
            status: result.status,
            paymentAmountCents: result.paymentAmountCents,
            paymentRequiredAtBooking: result.paymentRequiredAtBooking,
            unitName: result.unitName,
            specialtyName: result.specialtyName,
            noShowScore: result.noShowScore,
            noShowRisk: result.noShowRisk,
            noShowFactors: result.noShowFactors,
          }
        },
        afterConfirmed: async (proposal, appointment, claimEffect) => {
          const input: ReservarConsultaInput = {
            tenantSlug: proposal.tenantSlug,
            paciente: proposal.paciente,
            data: proposal.data,
            hora: proposal.hora,
            ...(proposal.telefone ? { telefone: proposal.telefone } : {}),
            ...(appointment.unitName ? { unidade: appointment.unitName } : {}),
            ...(appointment.specialtyName ? { especialidade: appointment.specialtyName } : {}),
            unitId: proposal.unitId,
            specialtyId: proposal.specialtyId,
            professionalId: proposal.professionalId,
            serviceId: proposal.serviceId,
            ...(proposal.insurerId ? { insurerId: proposal.insurerId } : {}),
          }
          const paymentConfig = call.tenantConfig?.payment
          if (appointment.status === 'pending_payment') {
            if (!paymentConfig?.enabled || appointment.paymentAmountCents === undefined) {
              const error = new Error('Mandatory payment configuration unavailable') as Error & {
                code: string
              }
              error.code = 'PAYMENT_UNAVAILABLE'
              throw error
            }
            let paymentResult: Awaited<ReturnType<typeof createPaymentForAppointment>>
            try {
              paymentResult = await createPaymentForAppointment({
                tenantSlug: proposal.tenantSlug,
                appointmentId: appointment.id,
                proposalId: proposal.proposalId,
                paymentConfig,
                amountCents: appointment.paymentAmountCents,
                ...(proposal.telefone ? { customerPhone: proposal.telefone } : {}),
              })
            } catch (error) {
              logger.error(
                {
                  event: 'payment.create_failed',
                  tenantSlug: proposal.tenantSlug,
                  proposalId: proposal.proposalId,
                  errorName: error instanceof Error ? error.name : 'UnknownError',
                },
                'Payment setup failed; proposal will not be marked confirmed',
              )
              if (getErrorCodeFromUnknown(error) === 'PAYMENT_UNAVAILABLE') throw error
              const failure = new Error('Payment could not be created') as Error & { code: string }
              failure.code = 'PAYMENT_UNAVAILABLE'
              throw failure
            }

            const checkoutUrl = paymentResult.checkoutUrl
              ? `${env.APP_BASE_URL || ''}/payments/${proposal.tenantSlug}/checkout/${appointment.shortCode}`
              : undefined
            const expiryMinutes = Math.max(
              1,
              Math.ceil(
                ((paymentResult.payment.expiresAt?.getTime() ?? Date.now()) -
                  (paymentResult.payment.createdAt?.getTime() ?? Date.now())) /
                  60_000,
              ),
            )
            if (proposal.telefone && checkoutUrl && (await claimEffect('paymentSms'))) {
              try {
                await sendPaymentLinkSms({
                  paciente: proposal.paciente,
                  telefone: proposal.telefone,
                  checkoutUrl,
                  expiresInMinutes: expiryMinutes,
                  date: proposal.data,
                  time: proposal.hora,
                  tenantSlug: proposal.tenantSlug,
                })
              } catch (error) {
                // Payment persistence and checkout creation succeeded; notification failure must
                // not cancel the appointment or invalidate a still-usable checkout.
                logger.warn(
                  {
                    event: 'payment.link_sms_failed',
                    tenantSlug: proposal.tenantSlug,
                    proposalId: proposal.proposalId,
                    errorName: error instanceof Error ? error.name : 'UnknownError',
                  },
                  'Payment checkout is ready, but SMS notification failed',
                )
              }
            }
            return {
              ...(checkoutUrl ? { checkoutUrl } : {}),
              instructions: paymentResult.instructions ?? '',
              expiryMinutes,
            }
          }

          const assessment: NoShowAssessment = {
            score: appointment.noShowScore ?? 0,
            risk: appointment.noShowRisk ?? 'low',
            factors: appointment.noShowFactors ?? [],
          }
          await persistReservedJourney(call, proposal.telefone, appointment.specialtyName)
          if (await claimEffect('reminder')) {
            await notifyReservationSideEffects(
              call,
              input,
              appointment.id,
              appointment.shortCode,
              appointment.unitName,
              assessment,
            )
          } else if (proposal.telefone) {
            await upsertPatientProfile({
              telefone: proposal.telefone,
              tenantSlug: proposal.tenantSlug,
              nome: proposal.paciente,
              ...(appointment.unitName ? { unidade: appointment.unitName } : {}),
            })
          }
          return undefined
        },
      },
    })
  } catch (error) {
    logger.warn(
      {
        event: 'appointment-proposal.confirmation_failed',
        tenantSlug: call.tenantSlug,
        proposalId: parsed.data.propostaId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      },
      'Proposal confirmation failed; proposal remains unavailable until retry or expiry',
    )
    return {
      confirmado: false,
      error:
        error instanceof ProposalConfirmationFailure ? error.code : 'PROPOSAL_CONFIRMATION_FAILED',
      mensagem:
        error instanceof ProposalConfirmationFailure
          ? error.message
          : 'A confirmação não pôde ser concluída.',
      ...(error instanceof ProposalConfirmationFailure && error.details ? error.details : {}),
    }
  }

  if (!confirmation.confirmado) {
    return {
      ...confirmation,
      confirmado: false,
      error: confirmation.code,
      mensagem:
        confirmation.code === 'PAYMENT_UNAVAILABLE'
          ? 'Não foi possível iniciar o pagamento. O horário foi libertado. Tente novamente com uma nova proposta.'
          : (confirmation.mensagem ??
            (confirmation.code === 'SLOT_UNAVAILABLE'
              ? 'O horário já não está disponível. Escolha outro horário.'
              : confirmation.code === 'PROPOSAL_CONFIRMATION_IN_PROGRESS'
                ? 'A confirmação ainda está a ser processada.'
                : 'A confirmação não pôde ser concluída.')),
    }
  }
  if (confirmation.status === 'pending_payment') {
    return {
      sucesso: true,
      confirmado: true,
      consultaId: confirmation.shortCode,
      status: 'pending_payment',
      ...(confirmation.checkoutUrl ? { checkoutUrl: confirmation.checkoutUrl } : {}),
      ...(confirmation.instructions ? { instructions: confirmation.instructions } : {}),
      ...(confirmation.expiryMinutes !== undefined
        ? { expiryMinutes: confirmation.expiryMinutes }
        : {}),
      mensagem: 'Pré-marcação criada. O horário está reservado enquanto aguarda pagamento.',
      ...(confirmation.checkoutUrl || confirmation.instructions
        ? {
            pagamento: {
              ...(confirmation.checkoutUrl ? { checkoutUrl: confirmation.checkoutUrl } : {}),
              ...(confirmation.instructions ? { instrucoes: confirmation.instructions } : {}),
              ...(confirmation.expiryMinutes !== undefined
                ? { expira_em_minutos: confirmation.expiryMinutes }
                : {}),
            },
          }
        : {}),
    }
  }
  if (selectedInput && noShowScore && !confirmation.recovered) {
    return {
      ...buildReservationResponse(
        selectedInput,
        confirmation.shortCode,
        existingAppointments,
        noShowScore,
      ),
      confirmado: true,
    }
  }
  return {
    sucesso: true,
    confirmado: true,
    consultaId: confirmation.shortCode,
    mensagem: `Consulta confirmada. Código: ${confirmation.shortCode}.`,
  }
}

export async function confirmProposalAtTransportBoundary(
  call: ToolCall,
  proposalId: string,
  explicitAction = false,
): Promise<unknown> {
  return handleConfirmarPropostaConsulta(
    {
      propostaId: proposalId,
      confirmacao: call.userTurnText ?? (explicitAction ? 'structured-action' : ''),
    },
    {
      ...call,
      explicitProposalConfirmation: explicitAction,
      ...(!explicitAction ? { pendingProposalIdAtTurnStart: proposalId } : {}),
    },
  )
}

async function handleInvalidarPropostaConsulta(
  args: Record<string, unknown>,
  call: ToolCall,
): Promise<unknown> {
  const parsed = InvalidateProposalArgsSchema.safeParse(args)
  const scope = getProposalScope(call)
  if (!parsed.success || !scope) return { invalidada: false }
  if (!(await getSessionConsent(scope.sessionId, scope.tenantSlug, scope.actorKey))) {
    return { invalidada: false }
  }
  const result = await invalidateProposal(scope, parsed.data.propostaId)
  if (result) await clearPendingCatalogIntent(call)
  return { invalidada: result }
}

const AcceptWaitlistOfferArgsSchema = z.object({
  codigo: z.string().regex(/^\d{8}$/),
})

function normalizeWaitlistCommand(turn: string | undefined): string {
  return (turn ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase()
}

async function handleRecusarVagaListaEspera(
  args: Record<string, unknown>,
  call: ToolCall,
): Promise<unknown> {
  const parsed = AcceptWaitlistOfferArgsSchema.safeParse(args)
  if (!parsed.success) {
    return { recusada: false, error: 'CODIGO_INVALIDO' }
  }
  if (normalizeWaitlistCommand(call.userTurnText) !== `RECUSAR ${parsed.data.codigo}`) {
    return {
      recusada: false,
      error: 'CODIGO_NAO_CONFIRMADO',
      mensagem:
        'Para recusar, escreva RECUSAR seguido do código exato de 8 dígitos recebido por SMS.',
    }
  }
  const result = await declineWaitlistOffer(call.tenantSlug, parsed.data.codigo)
  if (!result.declined) {
    return {
      recusada: false,
      error: 'OFERTA_INVALIDA_OU_EXPIRADA',
      mensagem: 'Este código é inválido, já foi utilizado ou expirou.',
    }
  }
  await clearPendingCatalogIntent(call)
  return {
    recusada: true,
    proximaOfertaEnviada: result.next !== null,
    mensagem: result.next
      ? 'Obrigado. A oferta foi recusada e enviada ao próximo paciente elegível.'
      : 'Obrigado. A oferta foi recusada; não há outro paciente elegível para esta vaga.',
  }
}

async function handleAceitarVagaListaEspera(
  args: Record<string, unknown>,
  call: ToolCall,
): Promise<unknown> {
  const parsed = AcceptWaitlistOfferArgsSchema.safeParse(args)
  if (!parsed.success) {
    return {
      sucesso: false,
      error: 'CODIGO_INVALIDO',
      mensagem: 'Indique o código de 8 dígitos recebido por SMS.',
    }
  }
  if (normalizeWaitlistCommand(call.userTurnText) !== `ACEITAR ${parsed.data.codigo}`) {
    return {
      sucesso: false,
      error: 'CODIGO_NAO_CONFIRMADO',
      mensagem: 'Para aceitar, escreva ACEITAR seguido do código exato recebido por SMS.',
    }
  }

  const claimResult = await claimWaitlistOffer(call.tenantSlug, parsed.data.codigo)
  if (claimResult.kind === 'invalid') {
    return {
      sucesso: false,
      error: 'OFERTA_INVALIDA_OU_EXPIRADA',
      mensagem:
        'Este código é inválido, já foi utilizado ou expirou. Peça uma nova vaga disponível.',
    }
  }
  const offer = claimResult.offer
  const claimId = offer.claimId
  const selection = {
    offerId: offer.offeredOfferId,
    unitId: offer.unitId ?? '',
    specialtyId: offer.specialtyId ?? '',
    professionalId: offer.professionalId ?? '',
    serviceId: offer.serviceId ?? '',
  }
  if (Object.values(selection).some((value) => !value)) {
    await closeWaitlistOfferAsUnavailable(
      call.tenantSlug,
      offer.id,
      claimId,
      offer.promotionSourceId,
    )
    return {
      sucesso: false,
      error: 'OFERTA_INDISPONIVEL',
      mensagem: 'Não foi possível validar esta vaga. Contacte a clínica.',
    }
  }

  const slot = await ensureReservableSlot(
    call.tenantSlug,
    offer.offeredDate,
    offer.offeredTime,
    selection.professionalId,
  )
  if ('error' in slot) {
    await closeWaitlistOfferAsUnavailable(
      call.tenantSlug,
      offer.id,
      claimId,
      offer.promotionSourceId,
    )
    return {
      sucesso: false,
      error: 'VAGA_JA_INDISPONIVEL',
      mensagem: `Esta vaga de ${offer.offeredDate} às ${offer.offeredTime} já não está disponível. Não foi criada uma consulta. Posso ajudar a procurar outro horário.`,
    }
  }

  const quoted = resolveOfferForReservation(
    await quoteActiveOfferBySelection(call.tenantSlug, selection),
  )
  if ('error' in quoted || quoted.offer.id !== offer.offeredOfferId) {
    await closeWaitlistOfferAsUnavailable(
      call.tenantSlug,
      offer.id,
      claimId,
      offer.promotionSourceId,
    )
    return {
      sucesso: false,
      error: 'OFERTA_INDISPONIVEL',
      mensagem: 'A oferta já não está ativa. Contacte a clínica.',
    }
  }

  const input: ReservarConsultaInput = {
    tenantSlug: call.tenantSlug,
    paciente: offer.paciente,
    telefone: offer.telefone,
    data: offer.offeredDate,
    hora: offer.offeredTime,
    unidade: quoted.offer.unitName,
    especialidade: quoted.offer.specialtyName,
    unitId: selection.unitId,
    specialtyId: selection.specialtyId,
    professionalId: selection.professionalId,
    serviceId: selection.serviceId,
  }
  const assessment = await scorePatient(input.paciente, call.tenantSlug, {
    date: input.data,
    time: input.hora,
  })
  const reservation = await createReservationRecord(call, quoted, input, slot.slot.id, assessment)
  if ('error' in reservation) {
    const occupied =
      reservation.error.startsWith('Horário ') && reservation.error.includes('já está reservado')
    if (occupied) {
      await closeWaitlistOfferAsUnavailable(
        call.tenantSlug,
        offer.id,
        claimId,
        offer.promotionSourceId,
      )
      return {
        sucesso: false,
        error: 'VAGA_JA_INDISPONIVEL',
        mensagem: `Esta vaga de ${offer.offeredDate} às ${offer.offeredTime} foi ocupada por outra pessoa durante a confirmação. Não foi criada uma consulta e esta vaga não será oferecida novamente.`,
      }
    }
    await releaseWaitlistOfferForRetry(call.tenantSlug, offer.id, claimId)
    return { sucesso: false, error: reservation.error, mensagem: reservation.mensagem }
  }

  await markWaitlistOfferBooked(call.tenantSlug, offer.id, claimId, offer.promotionSourceId)
  if (reservation.status === 'pending_payment') {
    const paymentConfig = call.tenantConfig?.payment
    if (!paymentConfig?.enabled || !paymentConfig.mandatory) {
      logger.error(
        { event: 'waitlist.payment_configuration_inconsistent', tenantSlug: call.tenantSlug },
        'Pré-marcação de waitlist sem configuração de pagamento obrigatório',
      )
      return {
        sucesso: true,
        status: 'pending_payment',
        consultaId: reservation.shortCode,
      }
    }
    try {
      const payment = await createPaymentForAppointment({
        tenantSlug: call.tenantSlug,
        appointmentId: reservation.consultaId,
        paymentConfig,
        amountCents: reservation.paymentAmountCents,
        customerPhone: offer.telefone,
      })
      const checkoutUrl = payment.checkoutUrl
        ? `${env.APP_BASE_URL || ''}/payments/${call.tenantSlug}/checkout/${reservation.shortCode}`
        : undefined
      if (checkoutUrl) {
        await sendPaymentLinkSms({
          paciente: offer.paciente,
          telefone: offer.telefone,
          checkoutUrl,
          expiresInMinutes: paymentConfig.expiryMinutes ?? 30,
          date: offer.offeredDate,
          time: offer.offeredTime,
          tenantSlug: call.tenantSlug,
        })
      }
      return {
        sucesso: true,
        confirmado: false,
        status: 'pending_payment',
        consultaId: reservation.shortCode,
        ...(checkoutUrl ? { checkoutUrl } : {}),
        mensagem:
          'A vaga foi aceite e está reservada enquanto aguarda pagamento. Use o link enviado por SMS para concluir.',
      }
    } catch (error) {
      logger.error(
        {
          event: 'waitlist.payment_setup_failed',
          tenantSlug: call.tenantSlug,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'Checkout da oferta aceite não pôde ser iniciado',
      )
      return {
        sucesso: true,
        status: 'pending_payment',
        consultaId: reservation.shortCode,
        mensagem:
          'A vaga foi aceite, mas o checkout não ficou disponível. O horário será libertado automaticamente se o pagamento não for concluído.',
      }
    }
  }

  try {
    await notifyReservationSideEffects(
      call,
      input,
      reservation.consultaId,
      reservation.shortCode,
      reservation.unitName,
      assessment,
    )
  } catch (error) {
    logger.warn(
      {
        event: 'waitlist.booking_notification_failed',
        tenantSlug: call.tenantSlug,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      },
      'Consulta criada; notificação de confirmação falhou',
    )
  }
  return {
    sucesso: true,
    confirmado: true,
    status: 'active',
    consultaId: reservation.shortCode,
    mensagem: `Vaga aceite. Consulta confirmada para ${offer.offeredDate} às ${offer.offeredTime}. Código da consulta: ${reservation.shortCode}.`,
  }
}

async function handleCancelarConsulta(
  args: Record<string, unknown>,
  call: ToolCall,
): Promise<unknown> {
  const tenantSlug = call.tenantSlug
  const consultaId = typeof args['consultaId'] === 'string' ? args['consultaId'] : null
  const paciente = typeof args['paciente'] === 'string' ? args['paciente'] : null
  const data = typeof args['data'] === 'string' ? args['data'] : null
  const hora = typeof args['hora'] === 'string' ? args['hora'] : null
  const telefoneArg = typeof args['telefone'] === 'string' ? args['telefone'] : undefined
  const birthDateArg =
    typeof args['dataNascimento'] === 'string' ? args['dataNascimento'] : undefined

  if (!consultaId && !(paciente && data && hora)) {
    return { error: 'Forneça consultaId OU (paciente + data + hora) para cancelar' }
  }

  // SEC-AUD-001: mesmo gate OTP que reservar_consulta — telefone verificado aplicado como filtro atómico.
  const otpGate = await ensureOtpGateForReservation(call, telefoneArg)
  if ('error' in otpGate) return otpGate
  const birthDateGate = await ensureWhatsAppBirthDate(call, otpGate.telefone ?? '', birthDateArg)
  if (birthDateGate) return birthDateGate

  // STEP 1: lookup status BEFORE any write — avoids cancel-then-revert anti-pattern
  let preStatus: { id: string; status: string } | null = null
  if (consultaId) {
    preStatus = await findAppointmentStatusForCancel(consultaId, tenantSlug, otpGate.telefone)
  } else if (paciente && data && hora) {
    preStatus = await findAppointmentStatusByDetails(
      paciente,
      data,
      hora,
      tenantSlug,
      otpGate.telefone,
    )
  }

  if (!preStatus) return { error: 'Consulta não encontrada ou já cancelada.' }

  // STEP 2: decision tree based on status + tenant payment config
  const tenantHasPayment = call.tenantConfig?.payment?.enabled
  if (preStatus.status === 'active' && tenantHasPayment) {
    return {
      error: 'PAYMENT_CONFIRMED',
      mensagem:
        'Esta consulta já tem pagamento confirmado. Para cancelar, contacte diretamente a clínica ou o serviço de apoio ao cliente.',
      instrucao_assistente:
        'Informa o paciente que a consulta foi paga e só pode ser cancelada pelo administrativo. Fornece o contacto da clínica se disponível.',
    }
  }
  if (!['active', 'pending_payment'].includes(preStatus.status)) {
    return { error: 'Consulta não encontrada ou já cancelada.' }
  }

  // STEP 3: atomic cancel
  let cancelled: {
    id: string
    paciente: string
    date: string
    time: string
    originalStatus: 'active' | 'pending_payment'
    offer?: {
      offerId: string
      unitId: string
      specialtyId: string
      professionalId: string
      serviceId: string
    }
  } | null = null

  if (consultaId) {
    cancelled = await cancelAppointment(consultaId, tenantSlug, otpGate.telefone)
  } else if (paciente && data && hora) {
    const res = await cancelAppointmentByDetails(paciente, data, hora, tenantSlug, otpGate.telefone)
    if (res) cancelled = res
  }

  // Race condition guard: appointment changed between lookup and cancel
  if (!cancelled) return { error: 'Consulta não encontrada ou já cancelada.' }

  const wasPendingPayment = cancelled.originalStatus === 'pending_payment'

  // Notify next patient in waitlist for this date
  const next = await promoteWaitlistAfterCancellation(tenantSlug, cancelled)
  const waitlistNote = next ? ' Uma pessoa da lista de espera recebeu uma oferta por SMS.' : ''

  if (wasPendingPayment) {
    // GAP-07: use preStatus.id (MongoDB _id) since Payment stores appointmentId as ObjectId
    cancelPaymentForAppointment(tenantSlug, preStatus.id).catch((err: unknown) =>
      logger.error({ err }, 'Failed to cancel payment record on appointment cancel'),
    )
    await clearPendingCatalogIntent(call)
    return {
      sucesso: true,
      mensagem: `Marcação de ${cancelled.paciente} em ${cancelled.date} às ${cancelled.time} cancelada. O pagamento não foi processado e o horário foi libertado sem encargos.${waitlistNote}`,
    }
  }

  await clearPendingCatalogIntent(call)
  return {
    sucesso: true,
    mensagem: `Consulta de ${cancelled.paciente} em ${cancelled.date} às ${cancelled.time} foi cancelada. O horário está disponível novamente.${waitlistNote}`,
  }
}

async function handleAvaliarRisco(
  args: Record<string, unknown>,
  tenantSlug: string,
): Promise<unknown> {
  const paciente = typeof args['paciente'] === 'string' ? args['paciente'] : null
  const data = typeof args['data'] === 'string' ? args['data'] : null
  const hora = typeof args['hora'] === 'string' ? args['hora'] : null

  if (!paciente || !data || !hora) {
    return { error: 'Parâmetros obrigatórios: paciente, data, hora' }
  }

  const result = await scorePatient(paciente, tenantSlug, { date: data, time: hora })
  const RISK_LABEL: Record<string, string> = { low: 'Baixo', medium: 'Médio', high: 'Alto' }
  const riskLabel = RISK_LABEL[result.risk] ?? 'Desconhecido'

  return {
    paciente,
    score: result.score,
    risco: riskLabel,
    fatores: result.factors,
  }
}

async function handleEnviarOtp(args: Record<string, unknown>, call: ToolCall): Promise<unknown> {
  const telefone = typeof args['telefone'] === 'string' ? args['telefone'] : null
  if (!telefone) return { error: 'Parâmetro obrigatório: telefone' }
  const countryCode = call.tenantConfig?.phoneCountryCode ?? '351'
  const pendingPatientName = extractPatientNameFromOtpTurn(call.userTurnText)

  // Do not let an LLM retry silently invalidate a code already sent. A resend is
  // allowed only when the patient explicitly asks for a new code.
  if (env.OTP_ENABLED && call.sessionId) {
    const journey = await getSessionJourney(call.sessionId, call.tenantSlug, call.actorKey)
    const resendText = (call.userTurnText ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    const resendRequested =
      /\b(?:reenv\w*|resend\w*|again)\b|\b(?:novo|nova|outro|outra)\s+(?:codigo|sms|numero|telefone)\b|\b(?:new|another)\s+(?:code|number|phone)\b|\b(?:mand\w*|envi\w*|send)\s+(?:me\s+)?(?:um\s+)?(?:novo\s+)?(?:codigo|sms|numero|telefone|code|number|phone)\b|\b(?:mand\w*|envi\w*|send)\s+(?:de\s+novo|novamente|again)\b/i.test(
        resendText,
      )
    const explicitResend = resendRequested && !/\bnao\s+(?:me\s+)?reenv\w*/i.test(resendText)
    const otpStillValid = Boolean(
      journey?.currentStage === 'otp_pending' &&
      journey.otpSentAt &&
      journey.otpSentAt.getTime() + 10 * 60 * 1000 > Date.now(),
    )
    const requestedPhone = normalizePhone(toE164(telefone, countryCode))
    const pendingPhone = journey?.normalizedPhone
    const phoneMentionedInTurn = /\+?\d(?:[\s().-]*\d){8,}/.test(call.userTurnText ?? '')
    const changedPendingPhone = Boolean(
      pendingPhone && requestedPhone !== pendingPhone && phoneMentionedInTurn,
    )
    if (otpStillValid && !explicitResend && !changedPendingPhone) {
      return {
        sucesso: false,
        code: 'OTP_ALREADY_SENT',
        mensagem:
          'Já enviámos um código de verificação. Introduza esse código para continuar ou peça explicitamente um novo código.',
        canal: 'bypass',
      }
    }
  }

  // ANTI-LOOP: if this phone is already verified in this session, do NOT send a new OTP.
  // This prevents the LLM from re-sending OTP in the same tool_calls array as verificar_otp.
  if (
    env.OTP_ENABLED &&
    (await isOtpVerified(call.tenantSlug, call.sessionId ?? '', telefone, countryCode))
  ) {
    logger.info(
      { event: 'otp.already_verified', tenantSlug: call.tenantSlug, sessionId: call.sessionId },
      'enviar_otp bloqueado — sessão já verificada',
    )
    return {
      sucesso: true,
      already_verified: true,
      mensagem:
        'Identidade já verificada nesta sessão. Prossiga com a marcação da consulta usando reservar_consulta.',
      canal: 'bypass',
    }
  }

  await persistJourneyState(call, {
    currentStage: 'otp_pending',
    normalizedPhone: normalizePhone(telefone),
    isPhoneVerified: false,
    otpSentAt: new Date(),
    ...(pendingPatientName ? { pendingPatientName } : {}),
  })

  return sendOtp(telefone, countryCode)
}

async function handleVerificarOtp(args: Record<string, unknown>, call: ToolCall): Promise<unknown> {
  const telefone = typeof args['telefone'] === 'string' ? args['telefone'] : null
  const codigo = typeof args['codigo'] === 'string' ? args['codigo'] : null
  if (!telefone || !codigo) return { error: 'Parâmetros obrigatórios: telefone, codigo' }
  const result = await verifyOtp(
    telefone,
    codigo,
    call.tenantSlug,
    call.sessionId,
    call.tenantConfig?.phoneCountryCode ?? '351',
  )

  const journey = call.sessionId
    ? await getSessionJourney(call.sessionId, call.tenantSlug, call.actorKey)
    : null
  const pendingPatientName = journey?.pendingPatientName
  let nameConflict = false
  if (result.valido && pendingPatientName) {
    const existingProfile = await getPatientProfile(normalizePhone(telefone), call.tenantSlug)
    nameConflict = Boolean(
      existingProfile?.nome && !patientNamesMatch(existingProfile.nome, pendingPatientName),
    )
  }

  await persistJourneyState(call, {
    currentStage: result.valido ? 'otp_verified' : 'otp_pending',
    normalizedPhone: normalizePhone(telefone),
    isPhoneVerified: result.valido,
    ...(result.valido ? { otpVerifiedAt: new Date() } : {}),
    ...(result.valido && pendingPatientName && !nameConflict
      ? { patientName: pendingPatientName, pendingPatientName: null }
      : {}),
  })

  return nameConflict
    ? {
        ...result,
        nomeConflito: true,
        mensagem:
          'O número já está associado a outro nome. Confirme o nome completo que pretende usar para esta marcação.',
      }
    : result
}

async function handleConsultarMinhasConsultas(
  args: Record<string, unknown>,
  call: ToolCall,
): Promise<unknown> {
  const tenantSlug = call.tenantSlug
  const paciente = typeof args['paciente'] === 'string' ? args['paciente'] : null
  const telefone = typeof args['telefone'] === 'string' ? args['telefone'] : null
  const birthDateArg =
    typeof args['dataNascimento'] === 'string' ? args['dataNascimento'] : undefined

  if (!paciente || !telefone) {
    return { error: 'Parâmetros obrigatórios: paciente e telefone' }
  }
  const countryCode = call.tenantConfig?.phoneCountryCode ?? '351'
  // BUG-FIX (waitlist lookup false-negative — same class): canonicalize before the OTP check
  // and before the profile lookup, so a bare local number in this turn still matches a
  // session/profile verified or created earlier with the full E.164 number.
  const canonicalTelefone = toE164(telefone, countryCode)

  // Gate: OTP must be verified for this phone in this session
  if (
    !(await isOtpVerified(call.tenantSlug, call.sessionId ?? '', canonicalTelefone, countryCode))
  ) {
    return {
      error: 'OTP_REQUIRED',
      mensagem:
        'Verificação de identidade necessária. Use a ferramenta enviar_otp com o número de telefone do utente antes de prosseguir.',
    }
  }

  const birthDateGate = await ensureWhatsAppBirthDate(call, canonicalTelefone, birthDateArg)
  if (birthDateGate) return birthDateGate

  await persistJourneyState(call, { patientName: paciente })

  // Últimos 30 dias + futuro
  const dateFrom = new Date()
  dateFrom.setDate(dateFrom.getDate() - 30)
  const dateFromStr = dateFrom.toISOString().slice(0, 10)

  // Identifica o histórico pelo telefone verificado (canonicalTelefone, E.164), não pelo nome —
  // ver justificação em getAppointmentsByPhone. `telefone` já é obrigatório e passa pelo gate OTP
  // acima, pelo que está sempre disponível e canonicalizado neste ponto.
  const consultas = await getAppointmentsByPhone(canonicalTelefone, tenantSlug, {
    dateFrom: dateFromStr,
  })

  // Load cross-session profile (best-effort)
  const perfil = await getPatientProfile(canonicalTelefone, tenantSlug).catch((err: unknown) => {
    logger.error({ err }, 'Failed to load patient profile')
    return null
  })

  const STATUS_PT: Record<string, string> = {
    active: 'Agendada',
    attended: 'Atendida',
    no_show: 'Falta',
    cancelled: 'Cancelada',
  }

  if (consultas.length === 0) {
    return {
      paciente,
      novo_paciente: true,
      mensagem: `Não encontrei marcações recentes para ${paciente}.`,
      consultas: [],
      ...(perfil ? { perfil } : {}),
    }
  }

  return {
    paciente,
    total: consultas.length,
    consultas: consultas.map((c) => ({
      id: c.shortCode,
      data: c.date,
      hora: c.time,
      estado: STATUS_PT[c.status] ?? c.status,
    })),
    ...(perfil ? { perfil } : {}),
  }
}

// ─── Internal helpers ────────────────────────────────────────────────────────

/** Pure date calculator — no LLM arithmetic needed */
export function calcularDataFn(
  referencia: string,
  timezone?: string,
): {
  data: string
  dia_semana: string
  dia_semana_numero: number
} {
  const DIAS_PT: Record<string, number> = {
    domingo: 0,
    segunda: 1,
    'segunda-feira': 1,
    terca: 2,
    terça: 2,
    'terça-feira': 2,
    quarta: 3,
    'quarta-feira': 3,
    quinta: 4,
    'quinta-feira': 4,
    sexta: 5,
    'sexta-feira': 5,
    sabado: 6,
    sábado: 6,
  }
  const NAMES_PT = [
    'domingo',
    'segunda-feira',
    'terça-feira',
    'quarta-feira',
    'quinta-feira',
    'sexta-feira',
    'sábado',
  ]

  const today = timezone ? new Date(`${getTenantToday(timezone)}T12:00:00Z`) : new Date()
  today.setUTCHours(12, 0, 0, 0) // avoid DST issues

  let target: Date

  const ref = referencia.toLowerCase().trim()

  if (ref === 'hoje') {
    target = new Date(today)
  } else if (ref === 'amanhã' || ref === 'amanha') {
    target = new Date(today)
    target.setUTCDate(target.getUTCDate() + 1)
  } else if (ref === 'depois de amanhã' || ref === 'depois de amanha') {
    target = new Date(today)
    target.setUTCDate(target.getUTCDate() + 2)
  } else if (
    ref === 'próxima semana' ||
    ref === 'proxima semana' ||
    ref === 'semana que vem' ||
    ref === 'semana seguinte'
  ) {
    // "próxima semana" — mesmo dia da semana, 7 dias à frente (padrão consistente com os
    // demais deslocamentos relativos acima, que também partem de "hoje").
    target = new Date(today)
    target.setUTCDate(target.getUTCDate() + 7)
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(ref)) {
    // Already a YYYY-MM-DD string — pass through
    target = new Date(`${ref}T12:00:00Z`)
  } else {
    // Day-number references: "dia 20", "20", "20/07", "20 de julho", etc.
    // Resolve to the nearest future occurrence of that day in the current or next month.
    const dayNumMatch =
      ref.match(/^dia\s+(\d{1,2})$/) ?? // "dia 20"
      ref.match(/^(\d{1,2})$/) ?? // "20"
      ref.match(/^(\d{1,2})[/-](\d{1,2})$/) ?? // "20/07" or "20-07"
      ref.match(/^(\d{1,2})\s+de\s+\w+/) // "20 de julho" (day extracted)

    if (dayNumMatch) {
      const dayNum = parseInt(dayNumMatch[1] ?? '0', 10)
      if (dayNum >= 1 && dayNum <= 31) {
        // Try current month first, then next month
        const candidate = new Date(today)
        candidate.setUTCDate(dayNum)
        if (candidate <= today) {
          // Day already passed this month → next month
          candidate.setUTCMonth(candidate.getUTCMonth() + 1)
          candidate.setUTCDate(dayNum)
        }
        target = candidate
      } else {
        // Invalid day number — fall through to unknown
        target = new Date(today)
        target.setUTCDate(target.getUTCDate() + 1)
        return {
          data: target.toISOString().slice(0, 10),
          dia_semana: 'desconhecido',
          dia_semana_numero: target.getUTCDay(),
        }
      }
    } else {
      // Day-of-week name → find next occurrence starting from tomorrow
      const targetDow = DIAS_PT[ref]
      if (targetDow === undefined) {
        const data = new Date(today)
        data.setUTCDate(data.getUTCDate() + 1)
        return {
          data: data.toISOString().slice(0, 10),
          dia_semana: 'desconhecido',
          dia_semana_numero: data.getUTCDay(),
        }
      }
      target = new Date(today)
      // Start from tomorrow, find next matching weekday
      target.setUTCDate(target.getUTCDate() + 1)
      while (target.getUTCDay() !== targetDow) {
        target.setUTCDate(target.getUTCDate() + 1)
      }
    }
  }

  const dow = target.getUTCDay()
  return {
    data: target.toISOString().slice(0, 10),
    dia_semana: NAMES_PT[dow] ?? 'desconhecido',
    dia_semana_numero: dow,
  }
}

async function handleCalcularData(args: Record<string, unknown>, call: ToolCall): Promise<unknown> {
  const ref = typeof args['referencia'] === 'string' ? args['referencia'] : null
  if (!ref)
    return {
      error: 'Parâmetro obrigatório: referencia (ex: "quarta-feira", "amanhã", "2026-07-16")',
    }
  const result = calcularDataFn(ref, call.tenantConfig?.timezone)
  if (call.sessionId && !('error' in result) && typeof result.data === 'string') {
    await persistJourneyState(call, { resolvedDate: result.data })
  }
  return result
}

async function handleConsultarMinhaFila(
  args: Record<string, unknown>,
  call: ToolCall,
): Promise<unknown> {
  const paciente = typeof args['paciente'] === 'string' ? args['paciente'] : null
  const telefone = typeof args['telefone'] === 'string' ? args['telefone'] : null

  if (!paciente || !telefone) {
    return { error: 'Parâmetros obrigatórios: paciente e telefone' }
  }

  const otpGate = await ensureOtpGateForReservation(call, telefone)
  if ('error' in otpGate) {
    return otpGate
  }

  // BUG-FIX (waitlist lookup false-negative): use the OTP-gate-resolved canonical phone,
  // not the raw `telefone` argument. If the user types the phone differently across turns
  // (e.g. "912091197" now vs. "+351912091197" when they joined the waitlist), the raw values
  // normalize to different digit strings and the query silently returns zero results even
  // though the identity was just verified.
  const entries = await getActiveWaitlistEntriesByPhone(
    call.tenantSlug,
    otpGate.telefone ?? telefone,
  )

  if (entries.length === 0) {
    return {
      naFila: false,
      mensagem: `${paciente} não tem entradas ativas na lista de espera.`,
    }
  }

  return {
    naFila: true,
    entradas: entries.map((e) => ({
      filaId: e.id,
      dataEntrada: e.createdAt.toISOString().slice(0, 10),
      ...(e.specialtyId ? { especialidade: e.specialtyId } : {}),
      ...(e.unitId ? { unidade: e.unitId } : {}),
      ...(e.dataPref ? { preferencia: e.dataPref } : {}),
      ...(e.humanFollowUpRequired ? { humanFollowUpRequired: true } : {}),
    })),
    mensagem: `${paciente} tem ${entries.length} entrada(s) ativa(s) na lista de espera. Mostra as entradas ao utente e usa o filaId correspondente para cancelar com cancelar_fila.`,
  }
}

async function handleCancelarFila(args: Record<string, unknown>, call: ToolCall): Promise<unknown> {
  const filaId = typeof args['filaId'] === 'string' ? args['filaId'].trim() : null
  if (!filaId) {
    return {
      error:
        'Parâmetro obrigatório: filaId (ID da entrada na lista de espera devolvido por entrar_na_fila)',
    }
  }
  const telefoneArg = typeof args['telefone'] === 'string' ? args['telefone'] : undefined

  // SEC-AUD-002: cancelar_fila afecta o registo de outro paciente — exige a mesma
  // verificação de identidade (OTP) que entrar_na_fila/consultar_minha_fila. Mesmo racional
  // de filtro atómico por telefone que SEC-AUD-001 em handleCancelarConsulta.
  const otpGate = await ensureOtpGateForReservation(call, telefoneArg)
  if ('error' in otpGate) {
    return otpGate
  }

  const cancelled = await cancelWaitlistEntry(call.tenantSlug, filaId, otpGate.telefone)
  if (!cancelled) {
    return {
      sucesso: false,
      mensagem:
        'Não foi possível remover da lista de espera. O ID pode ser inválido, a entrada já foi cancelada anteriormente, ou não pertence ao telefone verificado.',
    }
  }
  return {
    sucesso: true,
    mensagem: 'Removido da lista de espera com sucesso.',
  }
}

async function handleEntrarNaFila(args: Record<string, unknown>, call: ToolCall): Promise<unknown> {
  const tenantSlug = call.tenantSlug

  const parsedInput = parseEntrarNaFilaInput(args)
  if ('error' in parsedInput) {
    return parsedInput
  }
  const {
    paciente,
    telefone,
    unitId,
    specialtyId,
    professionalId,
    serviceId,
    dataPref,
    acceptAnyEligibleUnit,
  } = parsedInput

  // SEC-001: OTP gate MUST run before any catalog validation — see rationale in
  // handleReservarConsulta above (avoids a pre-authentication oracle for offer enumeration).
  const otpGate = await ensureOtpGateForReservation(call, telefone)
  if ('error' in otpGate) {
    return otpGate
  }
  // BUG-FIX (waitlist lookup false-negative): persist and check duplicates using the
  // OTP-gate-resolved canonical phone (E.164), not the raw LLM-provided argument — otherwise
  // a later consultar_minha_fila/entrar_na_fila call with a differently-formatted phone
  // (e.g. missing country code) will never match this entry.
  const canonicalTelefone = otpGate.telefone ?? telefone

  // CR-002: unlike handleReservarConsulta (which gates on quote.offer.eligibilityRequired via
  // resolveOfferForReservation before writing), entering the waitlist only checks that the offer
  // exists. Joining the queue is merely a record of interest — it does not consume nor guarantee
  // the free-return commercial condition; that eligibility gate is (re)applied only at actual
  // booking time, in handleReservarConsulta/resolveOfferForReservation.
  const offer = await quoteActiveOfferBySelection(tenantSlug, {
    unitId,
    specialtyId,
    professionalId,
    serviceId,
  })
  if (!offer) return { error: 'A combinação selecionada não corresponde a uma oferta ativa.' }

  // Bug fix: deduplicate — the same phone should not accumulate multiple active waitlist
  // entries for the exact same offer. Inform the patient of the existing entry instead.
  // SEC-002: the phone filter is applied directly in the repository query (normalizedPhone),
  // so the entry returned already matches this telefone — no in-memory filtering needed.
  const offerSelection = { offerId: offer.offer.id, unitId, specialtyId, professionalId, serviceId }
  const existingEntries = await findActiveWaitlistEntriesForOffer(
    tenantSlug,
    offerSelection,
    canonicalTelefone,
  )
  const duplicate = existingEntries[0]
  if (duplicate) {
    return {
      sucesso: true,
      filaId: duplicate.id,
      jaNaFila: true,
      mensagem: `${paciente} já está na lista de espera para esta oferta desde ${duplicate.createdAt.toISOString().slice(0, 10)}. Assim que surgir vaga, será avisado por SMS — não é necessário entrar na fila novamente.`,
    }
  }

  const id = await addToWaitlist({
    tenantSlug,
    paciente,
    telefone: canonicalTelefone,
    ...(dataPref ? { dataPref } : {}),
    offer: offerSelection,
    acceptAnyEligibleUnit,
  })

  const prefNote = dataPref ? ` Preferência: ${dataPref}.` : ''
  return {
    sucesso: true,
    filaId: id,
    mensagem: `${paciente} adicionado à lista de espera.${prefNote} Será avisado por SMS quando surgir uma vaga.`,
  }
}

// ─── listar_opcoes_agenda ────────────────────────────────────────────────────

/** Cap on the number of offers returned per call — protects the LLM token budget. */
const LISTAR_OPCOES_OFFERS_CAP = 20

const listarOpcoesAgendaSchema = z.object({
  unidade: z.string().trim().min(1).optional(),
  especialidade: z.string().trim().min(1).optional(),
  profissional: z.string().trim().min(1).optional(),
  servico: z.string().trim().min(1).optional(),
})

interface CatalogOptionRef {
  id: string
  name: string
  address?: string
}

interface AmbiguousCandidate {
  tipo: 'unidade' | 'especialidade' | 'profissional' | 'servico'
  opcoes: CatalogOptionRef[]
}

function toCatalogOptionRef(item: {
  id: string
  name: string
  address?: string
}): CatalogOptionRef {
  return { id: item.id, name: item.name, ...(item.address ? { address: item.address } : {}) }
}

/** Resolves an optional free-text filter against a list of active catalog entities.
 *
 * Prioritizes an EXACT match (id or name literally equal to `filter`, after normalization)
 * over merely partial/substring matches. This is what makes cases like "Psiquiatria" vs.
 * "Pedopsiquiatria" (one name contained inside the other) resolve deterministically instead of
 * being permanently ambiguous: `matchesCatalogFilter` alone reports both as candidates for
 * either filter text, but only one of them can ever be an EXACT match — that one wins and the
 * merely-partial one is discarded. Only falls back to the full (non-exact) match set when no
 * candidate is an exact match, preserving the previous behaviour for genuinely partial filters
 * (e.g. "norte" matching "Unidade Norte", or "Unidade" ambiguously matching two units).
 */
function resolveCatalogFilter<T extends { id: string; name: string; active: boolean }>(
  items: T[],
  filter: string | undefined,
): { matches: T[]; ambiguous: boolean } {
  const resolved = resolveCatalogCandidates(items, filter)
  return { matches: resolved.matches, ambiguous: resolved.ambiguous }
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- retorno é um DTO literal, tipar explicitamente duplicaria a forma sem benefício real
function buildAmbiguousCatalogResponse(candidatosAmbiguos: AmbiguousCandidate[]) {
  return {
    catalogoDisponivel: true,
    ambiguous: true,
    candidatosAmbiguos,
    mensagem:
      'Encontrei mais de uma correspondência para o texto fornecido. Pergunte ao utente qual das opções listadas em candidatosAmbiguos é a pretendida antes de prosseguir — nunca escolhas sozinho.',
  }
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- DTO curto de conflito
function buildProfessionalConflictResponse(
  professional: { id: string; name: string },
  realSpecialty: { id: string; name: string },
  requestedSpecialty: { id: string; name: string },
) {
  return {
    catalogoDisponivel: true,
    conflict: 'professional_specialty_mismatch',
    profissional: toCatalogOptionRef(professional),
    especialidadeReal: toCatalogOptionRef(realSpecialty),
    especialidadeSolicitada: toCatalogOptionRef(requestedSpecialty),
    mensagem: `${professional.name} atende ${realSpecialty.name}, não ${requestedSpecialty.name}. Pergunte ao utente se deseja marcar ${realSpecialty.name} com ${professional.name} ou prefere outro profissional de ${requestedSpecialty.name}. Não troque o profissional silenciosamente.`,
  }
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- DTO curto de unidade
function buildProfessionalUnitResponse(
  professional: { id: string; name: string },
  units: CatalogOptionRef[],
) {
  return {
    catalogoDisponivel: true,
    ambiguous: true,
    candidatosAmbiguos: [{ tipo: 'unidade' as const, opcoes: units }],
    profissional: toCatalogOptionRef(professional),
    mensagem: `${professional.name} atende em mais de uma unidade. Pergunte ao utente qual unidade pretende antes de consultar horários.`,
  }
}

interface AmbiguousCandidateEntry {
  tipo: AmbiguousCandidate['tipo']
  filter: string | undefined
  resolution: { matches: CatalogOptionRef[]; ambiguous: boolean }
}

/** Collects ambiguous-match candidates for the entries whose filter produced >1 match. */
function buildAmbiguousCandidates(entries: AmbiguousCandidateEntry[]): AmbiguousCandidate[] {
  return entries
    .filter((entry) => Boolean(entry.filter) && entry.resolution.ambiguous)
    .map((entry) => ({
      tipo: entry.tipo,
      opcoes: entry.resolution.matches.map(toCatalogOptionRef),
    }))
}

/** Builds the top-level (unidades/especialidades only) response when the progressive
 * disclosure gate hasn't been satisfied yet (unidade/especialidade not both resolved).
 * When a specialty has already been resolved, only the units that have active professionals
 * for that specialty are returned — avoids presenting units with no coverage. */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- retorno é um DTO literal, tipar explicitamente duplicaria a forma sem benefício real
function buildUnresolvedCatalogResponse(
  catalog: OperationalCatalog,
  unidade: string | undefined,
  especialidade: string | undefined,
  unitResolution: { matches: unknown[] },
  specialtyResolution: { matches: unknown[] },
  specialtyResolved: CatalogOptionRef | undefined,
) {
  const notFoundNotes: string[] = []
  if (unidade && unitResolution.matches.length === 0)
    notFoundNotes.push(`Nenhuma unidade ativa corresponde a "${unidade}".`)
  if (especialidade && specialtyResolution.matches.length === 0)
    notFoundNotes.push(`Nenhuma especialidade ativa corresponde a "${especialidade}".`)

  // When a specialty is known, only return units where it has active professionals.
  // This prevents presenting units with no coverage (e.g. Neurologia only in Porto/Setúbal)
  // so the LLM never offers Lisboa or Cascais as booking options for that specialty.
  const filteredUnits = specialtyResolved
    ? catalog.units.filter(
        (u) =>
          u.active &&
          catalog.professionals.some(
            (p) => p.active && p.specialtyId === specialtyResolved.id && p.unitIds.includes(u.id),
          ),
      )
    : catalog.units.filter((u) => u.active)

  const mensagemSuffix = specialtyResolved
    ? `Unidades com ${specialtyResolved.name} disponível apresentadas. Indique a unidade desejada para obter profissionais e IDs canónicos.`
    : 'Indique unidade e especialidade (parâmetros unidade e especialidade) para obter profissionais, serviços e os IDs canónicos necessários para reservar_consulta/entrar_na_fila.'

  return {
    catalogoDisponivel: true,
    unidades: filteredUnits.map(toCatalogOptionRef),
    especialidades: catalog.specialties.filter((s) => s.active).map(toCatalogOptionRef),
    mensagem: [...notFoundNotes, mensagemSuffix].join(' '),
  }
}

/** Resolves the profissional/servico filters, scoped to the already-resolved unidade/especialidade. */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- retorno é um DTO literal, tipar explicitamente duplicaria a forma sem benefício real
function resolveProfessionalAndServiceFilters(
  catalog: OperationalCatalog,
  unitResolved: CatalogOptionRef,
  specialtyResolved: CatalogOptionRef,
  profissional: string | undefined,
  servico: string | undefined,
) {
  const professionalResolution = resolveCatalogFilter(
    catalog.professionals.filter(
      (p) => p.specialtyId === specialtyResolved.id && p.unitIds.includes(unitResolved.id),
    ),
    profissional,
  )

  // ICatalogService has no direct unit/specialty relation — that relation only exists on
  // offers. Scope the service catalog to the serviceIds that appear in at least one active
  // offer for this unidade+especialidade, instead of returning the tenant's global service catalog.
  const offeredServiceIds = new Set(
    catalog.offers
      .filter(
        (offer) =>
          offer.active &&
          offer.unitId === unitResolved.id &&
          offer.specialtyId === specialtyResolved.id,
      )
      .map((offer) => offer.serviceId),
  )
  const serviceResolution = resolveCatalogFilter(
    catalog.services.filter((s) => offeredServiceIds.has(s.id)),
    servico,
  )
  return { professionalResolution, serviceResolution }
}

/** Builds the final list of active offers matching the fully-resolved selection. */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- retorno é um DTO literal mapeado, tipar explicitamente duplicaria a forma sem benefício real
function buildOfertasForSelection(
  catalog: OperationalCatalog,
  unitResolved: CatalogOptionRef,
  specialtyResolved: CatalogOptionRef,
  professionalResolved: CatalogOptionRef | undefined,
  serviceResolved: CatalogOptionRef | undefined,
) {
  const professionalsById = new Map(catalog.professionals.map((p) => [p.id, p]))
  const servicesById = new Map(catalog.services.map((s) => [s.id, s]))

  return catalog.offers
    .filter(
      (offer) =>
        offer.active &&
        offer.unitId === unitResolved.id &&
        offer.specialtyId === specialtyResolved.id &&
        (!professionalResolved || offer.professionalId === professionalResolved.id) &&
        (!serviceResolved || offer.serviceId === serviceResolved.id),
    )
    .slice(0, LISTAR_OPCOES_OFFERS_CAP)
    .map((offer) => ({
      unitId: offer.unitId,
      specialtyId: offer.specialtyId,
      professionalId: offer.professionalId,
      serviceId: offer.serviceId,
      unitName: unitResolved.name,
      ...(unitResolved.address ? { unitAddress: unitResolved.address } : {}),
      specialtyName: specialtyResolved.name,
      professionalName: professionalsById.get(offer.professionalId)?.name ?? offer.professionalId,
      serviceName: servicesById.get(offer.serviceId)?.name ?? offer.serviceId,
      priceCents: offer.priceCents,
    }))
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- retorno é um DTO literal, tipar explicitamente duplicaria a forma sem benefício real
function buildOfertasResponse(
  unitResolved: CatalogOptionRef,
  specialtyResolved: CatalogOptionRef,
  professionalResolution: { matches: CatalogOptionRef[] },
  serviceResolution: { matches: CatalogOptionRef[] },
  ofertas: ReturnType<typeof buildOfertasForSelection>,
) {
  // Multiple active professionals for this unidade+especialidade, and the caller didn't
  // narrow to one via the `profissional` filter: this is NOT an error/ambiguous case (the
  // catalog itself legitimately has >1 professional here) — but the LLM must not silently
  // pick one on its own without telling the patient. At the same time, patients frequently
  // have no idea which professional to pick (they don't know any of the names), so the
  // instruction must also cover that case explicitly — otherwise the flow stalls waiting for
  // an informed choice the patient cannot make.
  const multiploProfissionalNota =
    professionalResolution.matches.length > 1
      ? ' Há mais do que um profissional disponível para esta especialidade nesta unidade — apresenta os nomes em "profissionais" ao utente e pergunta qual prefere. Se o utente não tiver preferência, não conhecer nenhum dos profissionais, ou disser algo como "qualquer um"/"tanto faz"/"não sei": escolhe automaticamente o primeiro profissional da lista "profissionais" e prossegue — nunca bloqueies o fluxo à espera de uma escolha informada que o utente não tem como fazer.'
      : ''

  return {
    catalogoDisponivel: true,
    unidades: [toCatalogOptionRef(unitResolved)],
    especialidades: [toCatalogOptionRef(specialtyResolved)],
    profissionais: professionalResolution.matches.map(toCatalogOptionRef),
    servicos: serviceResolution.matches.map(toCatalogOptionRef),
    ofertas,
    mensagem:
      (ofertas.length === 0
        ? 'Nenhuma oferta ativa corresponde a esta combinação de unidade, especialidade, profissional e serviço.'
        : 'Use SEMPRE os IDs (unitId, specialtyId, professionalId, serviceId) de uma destas ofertas em reservar_consulta ou entrar_na_fila — nunca invente ou reutilize IDs de outra conversa.') +
      multiploProfissionalNota,
  }
}

type DisambiguationMemory = {
  resolvedUnitId?: string
  resolvedSpecialtyId?: string
  resolvedProfessionalId?: string
  resolvedServiceId?: string
} | null

/** Applies session-memory reuse for unidade/especialidade: only when the caller omitted the
 * corresponding filter text in THIS call — never re-runs fuzzy text matching, so a stale name
 * collision (e.g. "Psiquiatria" also matching "Pedopsiquiatria") can never be reproduced by the
 * memory shortcut. Auto-invalidates silently if the stored ID is no longer active. */
function applyTopLevelMemory(
  catalog: OperationalCatalog,
  memory: DisambiguationMemory,
  unidade: string | undefined,
  especialidade: string | undefined,
  unitResolved: CatalogOptionRef | undefined,
  specialtyResolved: CatalogOptionRef | undefined,
): { unitResolved: CatalogOptionRef | undefined; specialtyResolved: CatalogOptionRef | undefined } {
  const resolvedUnit =
    unitResolved ??
    (!unidade && memory?.resolvedUnitId
      ? catalog.units.find((u) => u.id === memory.resolvedUnitId && u.active)
      : undefined)
  const resolvedSpecialty =
    specialtyResolved ??
    (!especialidade && memory?.resolvedSpecialtyId
      ? catalog.specialties.find((s) => s.id === memory.resolvedSpecialtyId && s.active)
      : undefined)
  return { unitResolved: resolvedUnit, specialtyResolved: resolvedSpecialty }
}

/** Same reuse semantics as applyTopLevelMemory, scoped to profissional/serviço. Both resolution
 * lists are already pre-filtered by the resolved unidade+especialidade, so a stale ID from a
 * different specialty simply won't be found — self-invalidating without extra logic. */
function applyNestedMemory(
  memory: DisambiguationMemory,
  profissional: string | undefined,
  servico: string | undefined,
  professionalResolution: { matches: CatalogOptionRef[] },
  serviceResolution: { matches: CatalogOptionRef[] },
  professionalResolved: CatalogOptionRef | undefined,
  serviceResolved: CatalogOptionRef | undefined,
): {
  professionalResolved: CatalogOptionRef | undefined
  serviceResolved: CatalogOptionRef | undefined
} {
  const resolvedProfessional =
    professionalResolved ??
    (!profissional && memory?.resolvedProfessionalId
      ? professionalResolution.matches.find((p) => p.id === memory.resolvedProfessionalId)
      : undefined)
  const resolvedService =
    serviceResolved ??
    (!servico && memory?.resolvedServiceId
      ? serviceResolution.matches.find((s) => s.id === memory.resolvedServiceId)
      : undefined)
  return { professionalResolved: resolvedProfessional, serviceResolved: resolvedService }
}

async function handleListarOpcoesAgenda(
  args: Record<string, unknown>,
  call: ToolCall,
): Promise<unknown> {
  const parsed = listarOpcoesAgendaSchema.safeParse(args)
  if (!parsed.success) {
    return {
      error:
        'Parâmetros inválidos: unidade, especialidade, profissional e servico devem ser texto quando fornecidos.',
    }
  }
  let { unidade, especialidade, profissional } = parsed.data
  const { servico } = parsed.data
  const tenantSlug = call.tenantSlug

  const catalog = await getOperationalCatalog(tenantSlug)
  if (!catalog) {
    return {
      catalogoDisponivel: false,
      mensagem:
        'Não existe catálogo operacional configurado para este atendimento. Não invente unidades, especialidades ou IDs — encaminhe o pedido para confirmação humana antes de agendar.',
    }
  }

  const memory = await loadDisambiguationMemory(call)
  const pendingIntent = await loadPendingCatalogIntent(call)
  const currentExplicitIntent = call.userTurnText
    ? extractExplicitCatalogIntent(catalog, call.userTurnText)
    : {}

  // Identity/OTP turns do not repeat the scheduling request. If the model omits the professional
  // or sends a specialty carried from older history, restore the trusted explicit intent captured
  // from the patient's own scheduling turn. A new professional in the current turn wins and is
  // already persisted by the transport boundary.
  if (pendingIntent?.pendingProfessionalId && !currentExplicitIntent.professionalId) {
    profissional = pendingIntent.pendingProfessionalId
    if (!currentExplicitIntent.specialtyId) especialidade = undefined
  } else if (!currentExplicitIntent.professionalId && !currentExplicitIntent.specialtyId) {
    if (pendingIntent?.pendingSpecialtyId) especialidade = pendingIntent.pendingSpecialtyId
    if (pendingIntent?.pendingUnitId) unidade = pendingIntent.pendingUnitId
  }

  const unitResolution = resolveCatalogFilter(catalog.units, unidade)
  const specialtyResolution = resolveCatalogFilter(catalog.specialties, especialidade)

  let unitResolved: CatalogOptionRef | undefined
  let specialtyResolved: CatalogOptionRef | undefined
  let professionalResolvedHint: CatalogOptionRef | undefined

  if (profissional) {
    // A newly supplied professional is the strongest signal. Resolve it globally first;
    // applying a remembered specialty before this step can falsely hide a valid doctor.
    const professionalResolution = resolveCatalogFilter(
      catalog.professionals.filter((p) => p.active),
      profissional,
    )
    if (professionalResolution.ambiguous) {
      const professionalNames = new Set(
        professionalResolution.matches.map((professional) => professional.name),
      )
      const specialtyIds = [
        ...new Set(professionalResolution.matches.map((professional) => professional.specialtyId)),
      ]
      if (professionalNames.size === 1 && specialtyIds.length > 1) {
        return buildAmbiguousCatalogResponse([
          {
            tipo: 'especialidade',
            opcoes: specialtyIds
              .map((id) => catalog.specialties.find((specialty) => specialty.id === id))
              .filter((specialty): specialty is (typeof catalog.specialties)[number] =>
                Boolean(specialty),
              )
              .map(toCatalogOptionRef),
          },
        ])
      }
      return buildAmbiguousCatalogResponse([
        { tipo: 'profissional', opcoes: professionalResolution.matches.map(toCatalogOptionRef) },
      ])
    }
    const selectedProfessional = professionalResolution.matches[0]
    if (!selectedProfessional) {
      return {
        catalogoDisponivel: true,
        profissionalNaoEncontrado: true,
        mensagem: `Não encontrei ${profissional} no catálogo activo. Pergunte ao utente se pretende outro profissional ou confirmação humana.`,
      }
    }

    const realSpecialty = catalog.specialties.find(
      (specialty) => specialty.id === selectedProfessional.specialtyId && specialty.active,
    )
    if (!realSpecialty) {
      return {
        catalogoDisponivel: true,
        profissionalIndisponivel: true,
        mensagem: `${selectedProfessional.name} não tem uma especialidade activa no catálogo. Não ofereça horários e encaminhe para confirmação humana.`,
      }
    }

    const userSpecialtyMatches = call.userTurnText
      ? resolveCatalogCandidates(catalog.specialties, call.userTurnText, { inputType: 'message' })
          .matches
      : []
    const specialtyWasExplicit =
      call.userTurnText === undefined ? Boolean(especialidade) : userSpecialtyMatches.length > 0
    const requestedSpecialty = specialtyWasExplicit
      ? (userSpecialtyMatches[0] ?? specialtyResolution.matches[0])
      : undefined
    if (requestedSpecialty && requestedSpecialty.id !== realSpecialty.id) {
      return buildProfessionalConflictResponse(
        selectedProfessional,
        realSpecialty,
        requestedSpecialty,
      )
    }

    specialtyResolved = toCatalogOptionRef(realSpecialty)
    professionalResolvedHint = toCatalogOptionRef(selectedProfessional)

    const explicitUnitResolved =
      unidade && unitResolution.matches.length === 1 ? unitResolution.matches[0] : undefined
    const userUnitMatches = call.userTurnText
      ? resolveCatalogCandidates(catalog.units, call.userTurnText, { inputType: 'message' }).matches
      : []
    const unitWasExplicit =
      call.userTurnText === undefined ? Boolean(unidade) : userUnitMatches.length > 0
    if (explicitUnitResolved && selectedProfessional.unitIds.includes(explicitUnitResolved.id)) {
      unitResolved = toCatalogOptionRef(explicitUnitResolved)
    } else if (explicitUnitResolved && unitWasExplicit) {
      return {
        catalogoDisponivel: true,
        conflict: 'professional_unit_mismatch',
        profissional: toCatalogOptionRef(selectedProfessional),
        unidadesDoProfissional: selectedProfessional.unitIds
          .map((id) => catalog.units.find((unit) => unit.id === id))
          .filter((unit): unit is (typeof catalog.units)[number] => Boolean(unit))
          .map(toCatalogOptionRef),
        mensagem: `${selectedProfessional.name} não atende na unidade ${explicitUnitResolved.name}. Pergunte ao utente qual das unidades onde o profissional atende pretende usar.`,
      }
    } else {
      const rememberedUnit = memory?.resolvedUnitId
        ? catalog.units.find(
            (unit) =>
              unit.id === memory.resolvedUnitId && selectedProfessional.unitIds.includes(unit.id),
          )
        : undefined
      const professionalUnits = selectedProfessional.unitIds
        .map((id) => catalog.units.find((unit) => unit.id === id && unit.active))
        .filter((unit): unit is (typeof catalog.units)[number] => Boolean(unit))
      const selectedUnit =
        rememberedUnit ?? (professionalUnits.length === 1 ? professionalUnits[0] : undefined)
      if (!selectedUnit) {
        return buildProfessionalUnitResponse(
          selectedProfessional,
          professionalUnits.map(toCatalogOptionRef),
        )
      }
      unitResolved = toCatalogOptionRef(selectedUnit)
    }
  } else {
    const topLevelAmbiguous = buildAmbiguousCandidates([
      { tipo: 'unidade', filter: unidade, resolution: unitResolution },
      { tipo: 'especialidade', filter: especialidade, resolution: specialtyResolution },
    ])
    if (topLevelAmbiguous.length > 0) {
      return buildAmbiguousCatalogResponse(topLevelAmbiguous)
    }

    // Without a new professional, retain the existing session-memory behaviour.
    const topLevelResolved = applyTopLevelMemory(
      catalog,
      memory,
      unidade,
      especialidade,
      unidade && unitResolution.matches.length === 1 ? unitResolution.matches[0] : undefined,
      especialidade && specialtyResolution.matches.length === 1
        ? specialtyResolution.matches[0]
        : undefined,
    )
    unitResolved = topLevelResolved.unitResolved
    specialtyResolved = topLevelResolved.specialtyResolved
  }

  if (!unitResolved || !specialtyResolved) {
    return buildUnresolvedCatalogResponse(
      catalog,
      unidade,
      especialidade,
      unitResolution,
      specialtyResolution,
      specialtyResolved,
    )
  }

  const { professionalResolution, serviceResolution } = resolveProfessionalAndServiceFilters(
    catalog,
    unitResolved,
    specialtyResolved,
    profissional,
    servico,
  )

  const nestedAmbiguous = buildAmbiguousCandidates([
    { tipo: 'profissional', filter: profissional, resolution: professionalResolution },
    { tipo: 'servico', filter: servico, resolution: serviceResolution },
  ])
  if (nestedAmbiguous.length > 0) {
    await persistResolvedCatalogSelection(call, {
      resolvedUnitId: unitResolved.id,
      resolvedSpecialtyId: specialtyResolved.id,
    })
    return buildAmbiguousCatalogResponse(nestedAmbiguous)
  }

  const nestedResolved = applyNestedMemory(
    memory,
    profissional,
    servico,
    professionalResolution,
    serviceResolution,
    professionalResolvedHint ??
      (profissional && professionalResolution.matches.length === 1
        ? professionalResolution.matches[0]
        : undefined),
    servico && serviceResolution.matches.length === 1 ? serviceResolution.matches[0] : undefined,
  )
  const { professionalResolved, serviceResolved } = nestedResolved

  // Persist the resolved selection in one write. Separate fire-and-forget upserts here can race
  // when this is the first tool call for a session, allowing the concurrent upserts to contend
  // on the session's unique key and lose the top-level memory fields.
  await persistResolvedCatalogSelection(call, {
    resolvedUnitId: unitResolved.id,
    resolvedSpecialtyId: specialtyResolved.id,
    ...(professionalResolved ? { resolvedProfessionalId: professionalResolved.id } : {}),
    ...(serviceResolved ? { resolvedServiceId: serviceResolved.id } : {}),
    ...(profissional && !serviceResolved ? { resolvedServiceId: null } : {}),
  })

  const ofertas = buildOfertasForSelection(
    catalog,
    unitResolved,
    specialtyResolved,
    professionalResolved,
    serviceResolved,
  )

  return buildOfertasResponse(
    unitResolved,
    specialtyResolved,
    professionalResolution,
    serviceResolution,
    ofertas,
  )
}

export const agendaTool: ToolContract = {
  name: 'agenda',
  functions: [
    {
      name: 'buscar_disponibilidade',
      description:
        'Busca horários disponíveis para consulta em uma data específica, para um profissional específico. FLUXO OBRIGATÓRIO: chama SEMPRE listar_opcoes_agenda antes para obter o professionalId real — nunca invente ou reutilize um ID de outra conversa. A disponibilidade é sempre por profissional: horários ocupados de um profissional não afectam a disponibilidade de outro.',
      parameters: {
        type: 'object',
        properties: {
          data: { type: 'string', description: 'Data no formato YYYY-MM-DD (ex: 2026-06-23)' },
          professionalId: {
            type: 'string',
            description: 'ID canónico do profissional, obtido via listar_opcoes_agenda.',
          },
        },
        required: ['data', 'professionalId'],
      },
    },
    {
      name: 'listar_opcoes_agenda',
      description:
        'Consulta o catálogo operacional activo (unidades, especialidades, profissionais, serviços e ofertas) para obter os IDs canónicos reais antes de reservar_consulta ou entrar_na_fila. Sem filtros devolve apenas unidades e especialidades. Só devolve profissionais/serviços/ofertas quando unidade E especialidade já foram indicadas e cada uma corresponde a exactamente uma opção activa. Se o texto corresponder a mais de uma opção, devolve ambiguous:true — pergunta ao utente qual pretende, nunca escolhas sozinho.',
      parameters: {
        type: 'object',
        properties: {
          unidade: {
            type: 'string',
            description: 'Nome ou ID da unidade indicada pelo utente (texto livre, opcional).',
          },
          especialidade: {
            type: 'string',
            description:
              'Nome ou ID da especialidade indicada pelo utente (texto livre, opcional).',
          },
          profissional: {
            type: 'string',
            description:
              'Nome ou ID do profissional indicado pelo utente (texto livre, opcional). Só é considerado depois de unidade e especialidade estarem resolvidas.',
          },
          servico: {
            type: 'string',
            description:
              'Nome ou ID do serviço indicado pelo utente (texto livre, opcional). Só é considerado depois de unidade e especialidade estarem resolvidas.',
          },
        },
        required: [],
      },
    },
    {
      name: 'reservar_consulta',
      description:
        'Reserva um horário de consulta para um paciente. FLUXO OBRIGATÓRIO PARA IDs: chama SEMPRE listar_opcoes_agenda antes de invocar esta função para obter unitId/specialtyId/professionalId/serviceId reais. Nunca invente, deduza ou reutilize um ID de outra conversa. FLUXO OBRIGATÓRIO DE IDENTIDADE: (1) obter telefone do utente, (2) chamar enviar_otp, (3) receber código do utente, (4) chamar verificar_otp — apenas se valido:true prosseguir para esta ferramenta. Se receber OTP_REQUIRED: o código ainda não foi verificado nesta sessão, chama verificar_otp com o código que o utente tem (NÃO enviar_otp novamente a não ser que o utente peça novo código).',
      parameters: {
        type: 'object',
        properties: {
          paciente: { type: 'string', description: 'Nome completo do paciente' },
          data: { type: 'string', description: 'Data no formato YYYY-MM-DD' },
          hora: { type: 'string', description: 'Horário no formato HH:MM (ex: 09:30)' },
          telefone: {
            type: 'string',
            description:
              'Número de telemóvel com indicativo (ex: +351912345678). Necessário para confirmação por SMS.',
          },
          dataNascimento: {
            type: 'string',
            description:
              'Para remarcar consultas existentes no WhatsApp: data de nascimento em DD/MM/AAAA ou YYYY-MM-DD.',
          },
          unidade: {
            type: 'string',
            description:
              'Nome da unidade clínica escolhida pelo paciente (ex: Unidade Central, Unidade Norte, Unidade Sul, Unidade Oeste). Obrigatório — perguntar SEMPRE ao paciente antes de reservar.',
          },
          unitId: {
            type: 'string',
            description:
              'ID canônico da unidade da oferta selecionada. Obtém-se SEMPRE via listar_opcoes_agenda — nunca inventar.',
          },
          specialtyId: {
            type: 'string',
            description:
              'ID canônico da especialidade da oferta selecionada. Obtém-se SEMPRE via listar_opcoes_agenda — nunca inventar.',
          },
          professionalId: {
            type: 'string',
            description:
              'ID canônico do profissional da oferta selecionada. Obtém-se SEMPRE via listar_opcoes_agenda — nunca inventar.',
          },
          serviceId: {
            type: 'string',
            description:
              'ID canônico do serviço da oferta selecionada. Obtém-se SEMPRE via listar_opcoes_agenda — nunca inventar.',
          },
        },
        required: [
          'paciente',
          'data',
          'hora',
          'unitId',
          'specialtyId',
          'professionalId',
          'serviceId',
        ],
      },
    },
    {
      name: 'confirmar_proposta_consulta',
      description:
        'Confirma uma proposta pendente. Só pode ser confirmada quando o turno literal mais recente do paciente for uma afirmação inequívoca. O servidor valida o texto original; nunca uses dados de reserva nem interpretes dúvidas, negações, ressalvas ou alterações como confirmação.',
      parameters: {
        type: 'object',
        properties: {
          propostaId: { type: 'string', description: 'ID da proposta pendente' },
          confirmacao: {
            type: 'string',
            description: 'Texto afirmativo exacto do turno actual do paciente',
          },
        },
        required: ['propostaId', 'confirmacao'],
      },
    },
    {
      name: 'invalidar_proposta_consulta',
      description:
        'Invalida uma proposta pendente quando o paciente pede para alterar ou cancelar.',
      parameters: {
        type: 'object',
        properties: {
          propostaId: { type: 'string' },
          motivo: { type: 'string', enum: ['alterar', 'cancelar'] },
        },
        required: ['propostaId', 'motivo'],
      },
    },
    {
      name: 'cancelar_consulta',
      description:
        'Cancela uma consulta activa. Usa consultaId se disponível; caso contrário usa paciente + data + hora. Nunca inventes um consultaId — usa sempre os dados que o paciente forneceu ou obtidos via consultar_minhas_consultas. EXIGE identidade verificada: se a sessão ainda não tiver um telefone verificado por OTP, chama enviar_otp/verificar_otp antes (ou fornece telefone aqui, se já verificado). Se devolver OTP_REQUIRED, segue esse fluxo antes de repetir.',
      parameters: {
        type: 'object',
        properties: {
          consultaId: {
            type: 'string',
            description: 'ID da consulta (opcional se forneceres paciente+data+hora)',
          },
          paciente: {
            type: 'string',
            description: 'Nome completo do paciente (obrigatório se não tiveres consultaId)',
          },
          data: {
            type: 'string',
            description: 'Data no formato YYYY-MM-DD (obrigatório se não tiveres consultaId)',
          },
          hora: {
            type: 'string',
            description: 'Hora no formato HH:MM (obrigatório se não tiveres consultaId)',
          },
          dataNascimento: {
            type: 'string',
            description:
              'Data de nascimento DD/MM/AAAA, obrigatória no WhatsApp para consultas existentes',
          },
          telefone: {
            type: 'string',
            description:
              'Número de telemóvel do paciente. Omitir se a sessão já tiver um telefone verificado por OTP nesta conversa.',
          },
        },
        required: [],
      },
    },
    {
      name: 'avaliar_risco_no_show',
      description:
        'Avalia o risco de no-show de um paciente com base no histórico e fatores da consulta.',
      parameters: {
        type: 'object',
        properties: {
          paciente: { type: 'string', description: 'Nome do paciente' },
          data: { type: 'string', description: 'Data da consulta no formato YYYY-MM-DD' },
          hora: { type: 'string', description: 'Horário da consulta no formato HH:MM' },
        },
        required: ['paciente', 'data', 'hora'],
      },
    },
    {
      name: 'calcular_data',
      description:
        'Converte uma referência de data (nome de dia da semana, "amanhã", "depois de amanhã", "próxima semana") em data concreta YYYY-MM-DD. OBRIGATÓRIO usar SEMPRE antes de chamar buscar_disponibilidade quando o utente indicar um dia relativo ou nome de dia da semana. Nunca calcules datas manualmente.',
      parameters: {
        type: 'object',
        properties: {
          referencia: {
            type: 'string',
            description:
              'Referência a converter: "amanhã", "depois de amanhã", "próxima semana", "segunda", "terça", "quarta", "quinta", "sexta", "sábado", ou data YYYY-MM-DD',
          },
        },
        required: ['referencia'],
      },
    },
    {
      name: 'enviar_otp',
      description:
        'Envia um código OTP via SMS para o telefone do utente. Chamar APENAS quando o utente ainda não recebeu o código nesta sessão, ou quando explicitamente pede novo código. NÃO chamar novamente se já enviou o código — em vez disso aguarda o utente introduzir o código e usa verificar_otp.',
      parameters: {
        type: 'object',
        properties: {
          telefone: {
            type: 'string',
            description: 'Número de telemóvel do utente com indicativo do país (ex: +351912345678)',
          },
        },
        required: ['telefone'],
      },
    },
    {
      name: 'verificar_otp',
      description:
        'Verifica o código OTP introduzido pelo utente. Se valido:true, chamar imediatamente reservar_consulta SEM chamar enviar_otp novamente. Se valido:false, perguntar ao utente se quer tentar o mesmo código outra vez ou pedir novo.',
      parameters: {
        type: 'object',
        properties: {
          telefone: {
            type: 'string',
            description: 'Número de telemóvel do utente (mesmo usado em enviar_otp)',
          },
          codigo: { type: 'string', description: 'Código de 6 dígitos introduzido pelo utente' },
        },
        required: ['telefone', 'codigo'],
      },
    },
    {
      name: 'consultar_minha_fila',
      description:
        'Devolve as entradas activas na lista de espera para o paciente. OBRIGATÓRIO chamar apenas APÓS verificar_otp devolver valido:true. Usa quando o utente quer sair da fila mas não tem o filaId — mostra as entradas activas com os respectivos filaIds para usar em cancelar_fila.',
      parameters: {
        type: 'object',
        properties: {
          paciente: { type: 'string', description: 'Nome completo do paciente' },
          telefone: { type: 'string', description: 'Número de telemoóvel com indicativo' },
        },
        required: ['paciente', 'telefone'],
      },
    },
    {
      name: 'cancelar_fila',
      description:
        'Remove o paciente da lista de espera. Usa SEMPRE o filaId devolvido pela ferramenta entrar_na_fila. NUNCA inventes o filaId. Usa esta ferramenta quando o utente pedir para sair da lista de espera, alterar prefernência (cancela o registo actual antes de criar novo) ou quando entrar_na_fila devolveu jaNaFila:true e o utente pretende remover a inscrição. EXIGE identidade verificada: se a sessão ainda não tiver um telefone verificado por OTP, chama enviar_otp/verificar_otp antes (ou fornece telefone aqui, se já verificado). Se devolver OTP_REQUIRED, segue esse fluxo antes de repetir.',
      parameters: {
        type: 'object',
        properties: {
          filaId: {
            type: 'string',
            description: 'ID da entrada na lista de espera (devolvido por entrar_na_fila)',
          },
          telefone: {
            type: 'string',
            description:
              'Número de telemóvel do paciente. Omitir se a sessão já tiver um telefone verificado por OTP nesta conversa.',
          },
        },
        required: ['filaId'],
      },
    },
    {
      name: 'entrar_na_fila',
      description:
        'Adiciona paciente à lista de espera. Usa quando não há vaga disponível na data desejada. FLUXO OBRIGATÓRIO PARA IDs: chama SEMPRE listar_opcoes_agenda antes de invocar esta função para obter unitId/specialtyId/professionalId/serviceId reais. Nunca invente, deduza ou reutilize um ID de outra conversa.',
      parameters: {
        type: 'object',
        properties: {
          paciente: { type: 'string', description: 'Nome completo do paciente' },
          telefone: {
            type: 'string',
            description: 'Número de telemoóvel com DDI para notificação de vaga por SMS',
          },
          dataPref: {
            type: 'string',
            description: 'Data preferida no formato YYYY-MM-DD. Omitir para aceitar qualquer data.',
          },
          unitId: {
            type: 'string',
            description:
              'ID canônico da unidade da oferta selecionada. Obtém-se SEMPRE via listar_opcoes_agenda — nunca inventar.',
          },
          specialtyId: {
            type: 'string',
            description:
              'ID canônico da especialidade da oferta selecionada. Obtém-se SEMPRE via listar_opcoes_agenda — nunca inventar.',
          },
          professionalId: {
            type: 'string',
            description:
              'ID canônico do profissional da oferta selecionada. Obtém-se SEMPRE via listar_opcoes_agenda — nunca inventar.',
          },
          serviceId: {
            type: 'string',
            description:
              'ID canônico do serviço da oferta selecionada. Obtém-se SEMPRE via listar_opcoes_agenda — nunca inventar.',
          },
        },
        required: ['paciente', 'telefone', 'unitId', 'specialtyId', 'professionalId', 'serviceId'],
      },
    },
    {
      name: 'aceitar_vaga_lista_espera',
      description:
        'Aceita deterministically uma oferta temporária da lista de espera. Chame somente quando o utente escrever no turno atual o código exato de 8 dígitos recebido por SMS; nunca infira, complete ou invente o código. A ferramenta confirma que o código aparece literalmente no texto do turno e valida disponibilidade atomicamente.',
      parameters: {
        type: 'object',
        properties: {
          codigo: {
            type: 'string',
            pattern: '^\\d{8}$',
            description:
              'Código de 8 dígitos exatamente como recebido por SMS e escrito no turno atual.',
          },
        },
        required: ['codigo'],
      },
    },
    {
      name: 'recusar_vaga_lista_espera',
      description:
        'Recusa deterministicamente uma oferta da lista de espera. Chame somente quando o utente escrever no turno atual o código exato de 8 dígitos recebido por SMS; nunca infira ou invente o código. Ao recusar, a ferramenta revalida a vaga e só então oferece ao próximo paciente.',
      parameters: {
        type: 'object',
        properties: {
          codigo: { type: 'string', pattern: '^\\d{8}$' },
        },
        required: ['codigo'],
      },
    },
    {
      name: 'consultar_minhas_consultas',
      description:
        'Devolve as marcações recentes do paciente e o seu perfil de preferências. OBRIGATÓRIO chamar apenas APÓS verificar_otp devolver valido:true. Se devolver OTP_REQUIRED, chama enviar_otp primeiro.',
      parameters: {
        type: 'object',
        properties: {
          paciente: { type: 'string', description: 'Nome completo do paciente' },
          telefone: {
            type: 'string',
            description: 'Número de WhatsApp fornecido pelo paciente (com ou sem indicativo)',
          },
          dataNascimento: {
            type: 'string',
            description:
              'Data de nascimento DD/MM/AAAA, obrigatória no WhatsApp para consultas existentes',
          },
        },
        required: ['paciente', 'telefone'],
      },
    },
  ],
  handler: async (call: ToolCall): Promise<unknown> => {
    if (call.function === 'calcular_data') return handleCalcularData(call.arguments, call)
    if (call.function === 'listar_opcoes_agenda')
      return handleListarOpcoesAgenda(call.arguments, call)
    if (call.function === 'buscar_disponibilidade')
      return handleBuscarDisponibilidade(call.arguments, call)
    if (call.function === 'reservar_consulta') return handleReservarConsulta(call.arguments, call)
    if (call.function === 'confirmar_proposta_consulta')
      return handleConfirmarPropostaConsulta(call.arguments, call)
    if (call.function === 'invalidar_proposta_consulta')
      return handleInvalidarPropostaConsulta(call.arguments, call)
    if (call.function === 'cancelar_consulta') return handleCancelarConsulta(call.arguments, call)
    if (call.function === 'avaliar_risco_no_show')
      return handleAvaliarRisco(call.arguments, call.tenantSlug)
    if (call.function === 'enviar_otp') return handleEnviarOtp(call.arguments, call)
    if (call.function === 'verificar_otp') return handleVerificarOtp(call.arguments, call)
    if (call.function === 'consultar_minha_fila')
      return handleConsultarMinhaFila(call.arguments, call)
    if (call.function === 'cancelar_fila') return handleCancelarFila(call.arguments, call)
    if (call.function === 'entrar_na_fila') return handleEntrarNaFila(call.arguments, call)
    if (call.function === 'aceitar_vaga_lista_espera')
      return handleAceitarVagaListaEspera(call.arguments, call)
    if (call.function === 'recusar_vaga_lista_espera')
      return handleRecusarVagaListaEspera(call.arguments, call)
    if (call.function === 'consultar_minhas_consultas')
      return handleConsultarMinhasConsultas(call.arguments, call)
    return { error: `Função desconhecida: ${call.function}` }
  },
}
