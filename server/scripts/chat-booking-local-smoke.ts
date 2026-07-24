#!/usr/bin/env tsx
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { connect, disconnect } from 'mongoose'
import { AppointmentModel } from '../src/models/appointment.model'
import { LocalSmokeEnvironmentMarkerModel } from '../src/models/local-smoke-environment-marker.model'
import { OperationalCatalogModel } from '../src/models/operational-catalog.model'
import { OtpSessionVerificationModel } from '../src/models/otp-session-verification.model'
import { PatientProfileModel } from '../src/models/patient-profile.model'
import { SessionModel } from '../src/models/session.model'
import { getTenant } from '../src/services/tenant.service'
import {
  assertAppointmentMatchesSelection,
  assertLocalSmokeEnvironmentIdentity,
  assertNoConflictingPatientData,
  cleanupChatBookingLocalSmoke,
  parseChatSseResponse,
  pollUntil,
  resolveStableSessionId,
  validateChatBookingLocalSmokeEnvironment,
  type ExpectedAppointmentSelection,
  type LocalSmokeHealthResponse,
} from '../src/services/chat-booking-local-smoke.service'

interface SelectedOffer {
  id: string
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
  unitName: string
  specialtyName: string
  professionalName: string
  serviceName: string
}

interface SelectedSlot {
  date: string
  time: string
  slotId: string
}

function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, '')
}

function nextReservableDate(): string {
  const date = new Date()
  date.setUTCHours(12, 0, 0, 0)
  do date.setUTCDate(date.getUTCDate() + 1)
  while (date.getUTCDay() === 0)
  return date.toISOString().slice(0, 10)
}

async function selectAvailableSlot(tenantSlug: string, professionalId: string): Promise<SelectedSlot> {
  const times = ['08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00', '17:30']
  let date = nextReservableDate()
  for (let attempt = 0; attempt < 14; attempt += 1) {
    const slotIds = times.map((time) => `slot-${date}-${time.replace(':', '')}-${professionalId}`)
    const booked = await AppointmentModel.find({ tenantSlug, slotId: { $in: slotIds }, status: 'active' }).select({ slotId: 1, _id: 0 }).lean().exec()
    const bookedIds = new Set(booked.map((appointment) => appointment.slotId))
    const availableTime = times.find((time) => !bookedIds.has(`slot-${date}-${time.replace(':', '')}-${professionalId}`))
    if (availableTime) return { date, time: availableTime, slotId: `slot-${date}-${availableTime.replace(':', '')}-${professionalId}` }
    const next = new Date(`${date}T12:00:00Z`)
    next.setUTCDate(next.getUTCDate() + 1)
    while (next.getUTCDay() === 0) next.setUTCDate(next.getUTCDate() + 1)
    date = next.toISOString().slice(0, 10)
  }
  throw new Error('Nao existe vaga operacional livre nos proximos 14 dias locais.')
}

async function readHiddenInput(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) throw new Error('Este smoke requer um TTY para receber telefone e codigo OTP sem os expor.')
  return new Promise((resolve, reject) => {
    let value = ''
    process.stdout.write(prompt)
    process.stdin.setRawMode(true)
    process.stdin.resume()
    const cleanup = (): void => {
      process.stdin.off('data', onData)
      process.stdin.setRawMode(false)
      process.stdin.pause()
    }
    const onData = (chunk: Buffer): void => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\u0003') {
          cleanup()
          reject(new Error('Entrada cancelada.'))
          return
        }
        if (character === '\r' || character === '\n') {
          cleanup()
          process.stdout.write('\n')
          resolve(value.trim())
          return
        }
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1)
        } else if (character !== '\u0000') {
          value += character
        }
      }
    }
    process.stdin.on('data', onData)
  })
}

/**
 * CR-001 — busca /health da API local para validar identidade de ambiente. Erros de rede
 * (API em baixo, host incorreto, etc.) sao tratados como falha de validacao — nunca deixamos
 * o smoke prosseguir sem confirmar que a API e o MongoDB pertencem ao mesmo ambiente local.
 */
async function fetchLocalSmokeHealth(baseUrl: string): Promise<LocalSmokeHealthResponse> {
  let response: Response
  try {
    response = await fetch(`${baseUrl}/health`)
  } catch (error) {
    throw new Error(
      `Nao foi possivel contactar ${baseUrl}/health para validar o ambiente local: ${error instanceof Error ? error.message : 'erro de rede desconhecido'}.`,
    )
  }
  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    throw new Error(
      `A resposta de ${baseUrl}/health nao e um JSON valido para validar o ambiente local: ${error instanceof Error ? error.message : 'erro desconhecido'}.`,
    )
  }
  if (!body || typeof body !== 'object') throw new Error(`A resposta de ${baseUrl}/health e invalida para validar o ambiente local.`)
  return body as LocalSmokeHealthResponse
}

async function selectActiveOffer(tenantSlug: string): Promise<SelectedOffer> {
  const catalog = await OperationalCatalogModel.findOne({ tenantSlug }).lean().exec()
  if (!catalog) throw new Error('Nao existe catalogo operacional local para o tenant informado.')
  const offer = catalog.offers.find((candidate) => candidate.active && !candidate.eligibilityRequired)
  if (!offer) throw new Error('Nao existe oferta ativa sem elegibilidade para a jornada local.')
  const unit = catalog.units.find((candidate) => candidate.id === offer.unitId && candidate.active)
  const specialty = catalog.specialties.find((candidate) => candidate.id === offer.specialtyId && candidate.active)
  const professional = catalog.professionals.find((candidate) => candidate.id === offer.professionalId && candidate.active)
  const service = catalog.services.find((candidate) => candidate.id === offer.serviceId && candidate.active)
  if (!unit || !specialty || !professional || !service) throw new Error('A oferta ativa local nao tem catalogo consistente.')
  return {
    id: offer.id,
    unitId: offer.unitId,
    specialtyId: offer.specialtyId,
    professionalId: offer.professionalId,
    serviceId: offer.serviceId,
    unitName: unit.name,
    specialtyName: specialty.name,
    professionalName: professional.name,
    serviceName: service.name,
  }
}

async function postChat(baseUrl: string, tenantSlug: string, sessionId: string | undefined, content: string): Promise<{ sessionId: string; content: string }> {
  const response = await fetch(`${baseUrl}/chat/${encodeURIComponent(tenantSlug)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ messages: [{ role: 'user', content }], ...(sessionId ? { sessionId } : {}) }),
  })
  const body = await response.text()
  if (!response.ok) throw new Error(`A API local recusou a jornada com HTTP ${response.status}.`)
  const parsed = parseChatSseResponse(response.headers.get('x-session-id'), body)
  return { sessionId: resolveStableSessionId(sessionId, parsed.sessionId), content: parsed.assistantContent }
}

async function assertJourney(
  tenantSlug: string,
  sessionId: string,
  patientName: string,
  phone: string,
  expectedSelection: ExpectedAppointmentSelection,
): Promise<void> {
  const [appointments, session] = await Promise.all([
    AppointmentModel.find({ tenantSlug, paciente: patientName, telefone: phone, status: 'active' }).lean().exec(),
    SessionModel.findOne({ tenantSlug, sessionId }).lean().exec(),
  ])
  if (appointments.length !== 1) throw new Error('A jornada nao criou exatamente uma consulta ativa desta execucao.')
  const appointment = appointments[0]
  assertAppointmentMatchesSelection(expectedSelection, {
    slotId: appointment.slotId,
    date: appointment.date,
    time: appointment.time,
    offerId: appointment.offerId,
    unitId: appointment.unitId,
    specialtyId: appointment.specialtyId,
    professionalId: appointment.professionalId,
    serviceId: appointment.serviceId,
  })
  const journey = session?.journey
  if (!journey?.otpSentAt || !journey.otpVerifiedAt || !journey.appointmentReservedAt || journey.currentStage !== 'appointment_reserved') {
    throw new Error('A jornada nao persistiu as transicoes OTP e reserva esperadas.')
  }
  if (journey.otpSentAt > journey.otpVerifiedAt || journey.otpVerifiedAt > journey.appointmentReservedAt) {
    throw new Error('As transicoes OTP e reserva nao respeitam a ordem esperada.')
  }
}

async function run(): Promise<void> {
  const promptedTenant = process.env['SMOKE_CHAT_BOOKING_TENANT'] ?? await readHiddenInput('Tenant local: ')
  const configuration = validateChatBookingLocalSmokeEnvironment({ ...process.env, SMOKE_CHAT_BOOKING_TENANT: promptedTenant })
  const tenantResult = await getTenant(configuration.tenantSlug)
  if (!tenantResult.ok || tenantResult.value.slug !== configuration.tenantSlug) {
    throw new Error('O tenant informado nao corresponde a um config.json local valido.')
  }
  if (!tenantResult.value.tools?.includes('agenda')) throw new Error('O tenant local nao habilita a ferramenta agenda.')

  const phone = await readHiddenInput('Telefone de teste para OTP: ')
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new Error('O telefone de teste deve estar no formato E.164.')
  const runId = randomUUID()
  const patientName = `Smoke Local ${runId}`
  const normalizedPhone = normalizePhone(phone)
  const runStartedAt = new Date()
  let sessionId: string | undefined
  let connected = false
  let primaryError: unknown

  try {
    await connect(configuration.mongoUri)
    connected = true

    // CR-001: prova cruzada API/Mongo — tem de acontecer ANTES de qualquer leitura/escrita
    // de dados de negocio (antes de selectActiveOffer/preflight de perfil/postChat). Aborta
    // imediatamente, sem criar nenhum dado, se a API e o MongoDB nao pertencerem ao mesmo
    // ambiente local (ver assertLocalSmokeEnvironmentIdentity).
    const health = await fetchLocalSmokeHealth(configuration.baseUrl)
    const marker = await LocalSmokeEnvironmentMarkerModel.findOne({ token: configuration.localSmokeEnvToken }).lean().exec()
    assertLocalSmokeEnvironmentIdentity(
      configuration.localSmokeEnvToken,
      health,
      marker ? { token: marker.token, bootId: marker.bootId } : null,
    )

    // CR-002: abortar antes de iniciar a conversa (sem criar nada) se o telefone de teste
    // ja tiver perfil ou consulta ativa neste tenant. O indice unico de PatientProfileModel e
    // { telefone, tenantSlug } — nome nao faz parte da chave — logo um perfil pre-existente
    // pode divergir do nome gerado por este smoke; nunca sobrescrever/apagar dados reais.
    const [existingProfile, existingAppointment] = await Promise.all([
      PatientProfileModel.exists({ tenantSlug: configuration.tenantSlug, telefone: normalizedPhone }),
      AppointmentModel.exists({ tenantSlug: configuration.tenantSlug, telefone: phone, status: 'active' }),
    ])
    assertNoConflictingPatientData({
      hasExistingProfile: existingProfile !== null,
      hasActiveAppointment: existingAppointment !== null,
    })

    const offer = await selectActiveOffer(configuration.tenantSlug)
    const slot = await selectAvailableSlot(configuration.tenantSlug, offer.professionalId)
    const expectedSelection: ExpectedAppointmentSelection = {
      slotId: slot.slotId,
      date: slot.date,
      time: slot.time,
      offerId: offer.id,
      unitId: offer.unitId,
      specialtyId: offer.specialtyId,
      professionalId: offer.professionalId,
      serviceId: offer.serviceId,
    }
    const first = await postChat(
      configuration.baseUrl,
      configuration.tenantSlug,
      undefined,
      `Quero marcar uma ${offer.serviceName} com ${offer.professionalName}, em ${offer.unitName}, na especialidade ${offer.specialtyName}, para ${slot.date} as ${slot.time}. O meu nome e ${patientName}.`,
    )
    sessionId = first.sessionId
    await postChat(configuration.baseUrl, configuration.tenantSlug, sessionId, `O meu telefone e ${phone}. Envie o codigo OTP para eu confirmar a marcacao.`)

    const pending = await SessionModel.findOne({ tenantSlug: configuration.tenantSlug, sessionId }).select({ 'journey.otpSentAt': 1 }).lean().exec()
    if (!pending?.journey?.otpSentAt) throw new Error('O pipeline real nao solicitou/enviou OTP; a jornada foi interrompida sem bypass.')
    const otpCode = await readHiddenInput('Codigo OTP recebido: ')
    if (!otpCode || otpCode.length > 32) throw new Error('O codigo OTP informado e invalido.')
    await postChat(configuration.baseUrl, configuration.tenantSlug, sessionId, `O codigo OTP e ${otpCode}. Confirme a minha identidade e conclua a marcacao solicitada.`)
    await assertJourney(configuration.tenantSlug, sessionId, patientName, phone, expectedSelection)
    process.stdout.write('Jornada conversacional local concluida com sucesso.\n')
  } catch (error) {
    primaryError = error
  } finally {
    if (connected && sessionId) {
      try {
        // CR-002: o upsert do perfil no fluxo real e fire-and-forget; fazer poll ate ao
        // timeout em vez de assumir que ja foi persistido (o que poderia apagar nada) ou
        // sem verificar se o registo pertence de facto a esta execucao (updatedAt >= inicio).
        const profileFoundForCleanup = await pollUntil(
          async () => {
            const doc = await PatientProfileModel.findOne({ tenantSlug: configuration.tenantSlug, telefone: normalizedPhone }).lean().exec()
            return doc?.updatedAt && doc.updatedAt.getTime() >= runStartedAt.getTime() ? doc : null
          },
          { timeoutMs: 5000, intervalMs: 100 },
        )
        if (!profileFoundForCleanup) {
          process.stderr.write('Aviso: nenhum perfil de paciente foi encontrado para limpeza dentro do tempo limite; a jornada pode nao ter chegado a cria-lo.\n')
        }
        await cleanupChatBookingLocalSmoke({
          deleteAppointments: async () => (await AppointmentModel.deleteMany({
            tenantSlug: configuration.tenantSlug,
            paciente: patientName,
            telefone: phone,
          }).exec()).deletedCount,
          deleteSession: async () => (await SessionModel.deleteOne({ tenantSlug: configuration.tenantSlug, sessionId }).exec()).deletedCount,
          deleteOtpVerifications: async () => {
            const sessionKey = (await import('node:crypto')).createHash('sha256').update(sessionId).digest('hex')
            return (await OtpSessionVerificationModel.deleteMany({ tenantSlug: configuration.tenantSlug, sessionKey, normalizedPhone }).exec()).deletedCount
          },
          deleteProfile: async () => {
            if (!profileFoundForCleanup) return 0
            if (profileFoundForCleanup.nome !== patientName) {
              process.stderr.write('Aviso: o perfil encontrado para limpeza nao corresponde ao nome gerado por este smoke; nao sera apagado.\n')
              return 0
            }
            return (await PatientProfileModel.deleteOne({ tenantSlug: configuration.tenantSlug, telefone: normalizedPhone, nome: patientName }).exec()).deletedCount
          },
        })
      } catch (cleanupError) {
        primaryError = primaryError ?? cleanupError
      }
    }
    if (connected) await disconnect()
  }
  if (primaryError) throw primaryError
}

run().catch((error: unknown) => {
  process.stderr.write(`Smoke de jornada local falhou: ${error instanceof Error ? error.message : 'erro desconhecido'}\n`)
  process.exitCode = 1
})
