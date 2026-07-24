import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { OperationalCatalogModel } from '@models/operational-catalog.model'
import { WaitlistModel } from '@models/waitlist.model'
import { AppointmentModel } from '@models/appointment.model'
import { ProfessionalAbsenceModel } from '@models/professional-absence.model'
import { agendaTool } from '../../src/tools/agenda.tool'
import type { ToolCall } from '@shared/types'

/**
 * Integration coverage for the listar_opcoes_agenda → reservar_consulta / entrar_na_fila flow.
 *
 * Unlike server/tests/agenda.tool.test.ts (which mocks quoteActiveOfferBySelection,
 * getOperationalCatalog and findActiveWaitlistEntriesForOffer), this suite exercises the real
 * repository/service layer against the MongoDB in-memory replica set already wired by
 * tests/global-setup.ts + tests/setup.ts. No data-layer mocks are used here.
 *
 * mockEnv.OTP_ENABLED defaults to false, so the OTP gate in reservar_consulta/entrar_na_fila is
 * bypassed exactly like it is in production for tenants without OTP enabled — no OTP mocking is
 * required for those tests.
 *
 * CR-003: `cleanEnv` from envalid freezes the object it returns, so the real `env` exported by
 * src/env.ts cannot be mutated at runtime (env.OTP_ENABLED = true throws). The dedicated describe
 * block near the end of this file therefore mocks the `env` module (same pattern as
 * server/tests/agenda.tool.test.ts) with a plain mutable `mockEnv` object, flips
 * mockEnv.OTP_ENABLED to true only for its own tests, and restores it to false in an afterEach so
 * it never leaks into the other describe blocks in this file. All other collaborators
 * (repositories, models, operational-catalog/otp/notification services) remain real and unmocked.
 */

const mockEnv = vi.hoisted(() => ({
  OTP_ENABLED: false,
  NOTIFICATIONS_ENABLED: false,
  TWILIO_ACCOUNT_SID: '',
  TWILIO_AUTH_TOKEN: '',
  TWILIO_SMS_FROM: '',
  TWILIO_VERIFY_SERVICE_SID: '',
}))

vi.mock('../../src/env', () => ({ env: mockEnv }))


const TENANT = 'catalog-flow-test'

// 2026-07-20 is a Monday — a valid, open weekday slot per generateSlotsForDate in agenda.tool.ts.
const BOOKING_DATE = '2026-07-20'
const BOOKING_TIME = '09:00'

function call(fn: string, args: Record<string, unknown> = {}, sessionId?: string): ToolCall {
  return { function: fn, arguments: args, tenantSlug: TENANT, sessionId }
}

async function seedCatalog(): Promise<void> {
  await OperationalCatalogModel.create({
    tenantSlug: TENANT,
    units: [
      { id: 'unidade-central', name: 'Unidade Central', active: true },
      { id: 'unidade-norte', name: 'Unidade Norte', active: true },
    ],
    specialties: [{ id: 'dermatology', name: 'Dermatologia', active: true }],
    professionals: [
      {
        id: 'miguel-azevedo',
        name: 'Dr. Miguel Azevedo',
        specialtyId: 'dermatology',
        unitIds: ['unidade-central'],
        active: true,
      },
    ],
    services: [{ id: 'first-consultation', name: 'Primeira Consulta', active: true }],
    offers: [
      {
        id: 'unidade-central-dermatology-miguel-first',
        unitId: 'unidade-central',
        specialtyId: 'dermatology',
        professionalId: 'miguel-azevedo',
        serviceId: 'first-consultation',
        priceCents: 5000,
        eligibilityRequired: false,
        returnEligibilityRole: 'none',
        active: true,
      },
    ],
    insuranceCoverages: [],
  })
}

interface OfertaRef {
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
}

interface ListarOpcoesResponse {
  catalogoDisponivel: boolean
  ambiguous?: boolean
  candidatosAmbiguos?: { tipo: string; opcoes: { id: string; name: string }[] }[]
  unidades?: { id: string; name: string }[]
  especialidades?: { id: string; name: string }[]
  profissionais?: { id: string; name: string }[]
  servicos?: { id: string; name: string }[]
  ofertas?: OfertaRef[]
}

interface ReservaResponse {
  sucesso?: boolean
  consultaId?: string
  error?: string
}

interface FilaResponse {
  sucesso?: boolean
  filaId?: string
  jaNaFila?: boolean
  error?: string
}

beforeEach(async () => {
  await Promise.all([
    OperationalCatalogModel.deleteMany({ tenantSlug: TENANT }),
    WaitlistModel.deleteMany({ tenantSlug: TENANT }),
    AppointmentModel.deleteMany({ tenantSlug: TENANT }),
    ProfessionalAbsenceModel.deleteMany({ tenantSlug: TENANT }),
  ])
})

describe('listar_opcoes_agenda — real catalog discovery (no mocks)', () => {
  it('sem filtros devolve as unidades e especialidades reais seedadas no catálogo', async () => {
    await seedCatalog()

    const result = (await agendaTool.handler(call('listar_opcoes_agenda'))) as ListarOpcoesResponse

    expect(result.catalogoDisponivel).toBe(true)
    expect(result.ambiguous).toBeFalsy()
    expect(result.unidades).toEqual(
      expect.arrayContaining([
        { id: 'unidade-central', name: 'Unidade Central' },
        { id: 'unidade-norte', name: 'Unidade Norte' },
      ]),
    )
    expect(result.especialidades).toEqual([{ id: 'dermatology', name: 'Dermatologia' }])
    // Progressive disclosure: without unidade+especialidade, professionals/services/offers are not disclosed.
    expect(result.profissionais).toBeUndefined()
    expect(result.ofertas).toBeUndefined()
  })

  it('devolve catalogoDisponivel:false quando não existe catálogo seedado para o tenant', async () => {
    const result = (await agendaTool.handler(call('listar_opcoes_agenda'))) as ListarOpcoesResponse

    expect(result.catalogoDisponivel).toBe(false)
  })

  it('com unidade+especialidade resolvidas devolve profissionais, serviços e ofertas reais com IDs canónicos', async () => {
    await seedCatalog()

    const result = (await agendaTool.handler(
      call('listar_opcoes_agenda', { unidade: 'Unidade Central', especialidade: 'Dermatologia' }),
    )) as ListarOpcoesResponse

    expect(result.ambiguous).toBeFalsy()
    expect(result.unidades).toEqual([{ id: 'unidade-central', name: 'Unidade Central' }])
    expect(result.especialidades).toEqual([{ id: 'dermatology', name: 'Dermatologia' }])
    expect(result.profissionais).toEqual([{ id: 'miguel-azevedo', name: 'Dr. Miguel Azevedo' }])
    expect(result.servicos).toEqual([{ id: 'first-consultation', name: 'Primeira Consulta' }])
    expect(result.ofertas).toHaveLength(1)
    expect(result.ofertas?.[0]).toMatchObject({
      unitId: 'unidade-central',
      specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo',
      serviceId: 'first-consultation',
    })
  })

  it('não inclui em servicos um serviço activo no catálogo global mas sem oferta activa para a unidade+especialidade resolvida', async () => {
    await seedCatalog()
    // Serviço extra, activo no catálogo global, mas sem qualquer oferta associada.
    await OperationalCatalogModel.updateOne(
      { tenantSlug: TENANT },
      { $push: { services: { id: 'unrelated-service', name: 'Serviço Sem Oferta', active: true } } },
    )

    const result = (await agendaTool.handler(
      call('listar_opcoes_agenda', { unidade: 'Unidade Central', especialidade: 'Dermatologia' }),
    )) as ListarOpcoesResponse

    // Filtrado nesta resposta: sem oferta activa para esta unidade+especialidade.
    expect(result.servicos).toEqual([{ id: 'first-consultation', name: 'Primeira Consulta' }])
    expect(result.servicos?.some((s) => s.id === 'unrelated-service')).toBe(false)

    // Não foi removido do catálogo global — continua lá.
    const stored = await OperationalCatalogModel.findOne({ tenantSlug: TENANT }).lean()
    expect(stored?.services.some((s) => s.id === 'unrelated-service')).toBe(true)
  })

  it('devolve ambiguous:true com candidatos reais quando o filtro de unidade corresponde a mais de uma unidade activa', async () => {
    await seedCatalog()

    const result = (await agendaTool.handler(call('listar_opcoes_agenda', { unidade: 'Unidade' }))) as ListarOpcoesResponse

    expect(result.ambiguous).toBe(true)
    expect(result.candidatosAmbiguos).toHaveLength(1)
    expect(result.candidatosAmbiguos?.[0]?.tipo).toBe('unidade')
    expect(result.candidatosAmbiguos?.[0]?.opcoes).toEqual(
      expect.arrayContaining([
        { id: 'unidade-central', name: 'Unidade Central' },
        { id: 'unidade-norte', name: 'Unidade Norte' },
      ]),
    )
  })
})

describe('reservar_consulta — fluxo completo usando IDs devolvidos por listar_opcoes_agenda', () => {
  it('cria a consulta real na BD usando os IDs canónicos descobertos via listar_opcoes_agenda', async () => {
    await seedCatalog()

    const discovery = (await agendaTool.handler(
      call('listar_opcoes_agenda', { unidade: 'Unidade Central', especialidade: 'Dermatologia' }),
    )) as ListarOpcoesResponse
    const oferta = discovery.ofertas?.[0]
    expect(oferta).toBeDefined()

    const reserva = (await agendaTool.handler(
      call('reservar_consulta', {
        paciente: 'Paciente Teste',
        data: BOOKING_DATE,
        hora: BOOKING_TIME,
        telefone: '+351900000010',
        unidade: 'Unidade Central',
        ...oferta,
      }),
    )) as ReservaResponse

    expect(reserva.error).toBeUndefined()
    expect(reserva.sucesso).toBe(true)
    expect(reserva.consultaId).toBeTruthy()

    // consultaId devolvido ao paciente é agora o shortCode amigável, não o ObjectId interno.
    const persisted = await AppointmentModel.findOne({ tenantSlug: TENANT, shortCode: reserva.consultaId }).lean()
    expect(persisted).not.toBeNull()
    expect(persisted?.tenantSlug).toBe(TENANT)
    expect(persisted?.paciente).toBe('Paciente Teste')
    expect(persisted?.date).toBe(BOOKING_DATE)
    expect(persisted?.time).toBe(BOOKING_TIME)
    expect(persisted?.status).toBe('active')
    expect(persisted?.unitId).toBe('unidade-central')
    expect(persisted?.specialtyId).toBe('dermatology')
    expect(persisted?.professionalId).toBe('miguel-azevedo')
    expect(persisted?.serviceId).toBe('first-consultation')
  })

  it('rejeita reservar_consulta quando a combinação de IDs não corresponde a nenhuma oferta activa', async () => {
    await seedCatalog()

    const reserva = (await agendaTool.handler(
      call('reservar_consulta', {
        paciente: 'Paciente Teste',
        data: BOOKING_DATE,
        hora: BOOKING_TIME,
        telefone: '+351900000011',
        unitId: 'unidade-central',
        specialtyId: 'dermatology',
        professionalId: 'miguel-azevedo',
        serviceId: 'servico-inexistente',
      }),
    )) as ReservaResponse

    expect(reserva.sucesso).toBeUndefined()
    expect(reserva.error).toBeTruthy()

    const count = await AppointmentModel.countDocuments({ tenantSlug: TENANT })
    expect(count).toBe(0)
  })
})

// ─── F2 — Ausência de profissional bloqueia disponibilidade e reserva ───────────

describe('F2 — ausência de profissional (real, sem mocks de dados)', () => {
  it('buscar_disponibilidade devolve horarios:[] no dia de ausência, mesma UX de agenda lotada', async () => {
    await seedCatalog()
    await ProfessionalAbsenceModel.create({
      tenantSlug: TENANT,
      professionalId: 'miguel-azevedo',
      dateFrom: BOOKING_DATE,
      dateTo: BOOKING_DATE,
      createdBy: 'admin@example.com',
    })

    const result = (await agendaTool.handler(
      call('buscar_disponibilidade', { data: BOOKING_DATE, professionalId: 'miguel-azevedo' }),
    )) as { horarios: unknown[]; mensagem?: string }

    expect(result.horarios).toEqual([])
    expect(result.mensagem).toMatch(/lotada/i)
  })

  it('buscar_disponibilidade devolve horarios normalmente fora do intervalo de ausência', async () => {
    await seedCatalog()
    await ProfessionalAbsenceModel.create({
      tenantSlug: TENANT,
      professionalId: 'miguel-azevedo',
      dateFrom: '2026-08-01',
      dateTo: '2026-08-10',
      createdBy: 'admin@example.com',
    })

    const result = (await agendaTool.handler(
      call('buscar_disponibilidade', { data: BOOKING_DATE, professionalId: 'miguel-azevedo' }),
    )) as { horarios: unknown[] }

    expect(result.horarios.length).toBeGreaterThan(0)
  })

  it('reservar_consulta é rejeitado quando o dia cai dentro de uma ausência do profissional', async () => {
    await seedCatalog()
    await ProfessionalAbsenceModel.create({
      tenantSlug: TENANT,
      professionalId: 'miguel-azevedo',
      dateFrom: BOOKING_DATE,
      dateTo: BOOKING_DATE,
      createdBy: 'admin@example.com',
    })

    const reserva = (await agendaTool.handler(
      call('reservar_consulta', {
        paciente: 'Paciente Teste',
        data: BOOKING_DATE,
        hora: BOOKING_TIME,
        telefone: '+351900000012',
        unidade: 'Unidade Central',
        unitId: 'unidade-central',
        specialtyId: 'dermatology',
        professionalId: 'miguel-azevedo',
        serviceId: 'first-consultation',
      }),
    )) as ReservaResponse

    expect(reserva.sucesso).toBeUndefined()
    expect(reserva.error).toBeTruthy()

    const count = await AppointmentModel.countDocuments({ tenantSlug: TENANT, status: 'active' })
    expect(count).toBe(0)
  })
})

describe('entrar_na_fila — dedup real por normalizedPhone contra a BD in-memory', () => {
  it('devolve jaNaFila:true na segunda chamada para o mesmo telefone e a mesma oferta real', async () => {
    await seedCatalog()

    const telefone = '+351 900-000-020'
    const args = {
      paciente: 'Paciente Fila',
      telefone,
      unitId: 'unidade-central',
      specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo',
      serviceId: 'first-consultation',
    }

    const primeira = (await agendaTool.handler(call('entrar_na_fila', args))) as FilaResponse
    expect(primeira.sucesso).toBe(true)
    expect(primeira.jaNaFila).toBeFalsy()
    expect(primeira.filaId).toBeTruthy()

    const entradasNaBd = await WaitlistModel.countDocuments({ tenantSlug: TENANT })
    expect(entradasNaBd).toBe(1)

    const segunda = (await agendaTool.handler(call('entrar_na_fila', args))) as FilaResponse
    expect(segunda.sucesso).toBe(true)
    expect(segunda.jaNaFila).toBe(true)
    expect(segunda.filaId).toBe(primeira.filaId)

    // The dedup check must not create a second entry.
    const entradasFinais = await WaitlistModel.countDocuments({ tenantSlug: TENANT })
    expect(entradasFinais).toBe(1)
  })

  it('permite entrar na fila para telefones diferentes na mesma oferta (sem dedup indevido)', async () => {
    await seedCatalog()

    const baseArgs = {
      paciente: 'Outro Paciente',
      unitId: 'unidade-central',
      specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo',
      serviceId: 'first-consultation',
    }

    await agendaTool.handler(call('entrar_na_fila', { ...baseArgs, telefone: '+351900000030' }))
    const segundaPessoa = (await agendaTool.handler(
      call('entrar_na_fila', { ...baseArgs, telefone: '+351900000031' }),
    )) as FilaResponse

    expect(segundaPessoa.jaNaFila).toBeFalsy()
    expect(segundaPessoa.sucesso).toBe(true)

    const entradas = await WaitlistModel.countDocuments({ tenantSlug: TENANT })
    expect(entradas).toBe(2)
  })
})

// CR-003: SEC-001 coverage against the real (unmocked) catalog + OTP repositories, proving that
// the pre-authentication oracle described in the SEC-001 comment in agenda.tool.ts is actually
// closed end-to-end — not just in the mocked unit tests in agenda.tool.test.ts.
describe('SEC-001 — OTP gate corre antes da validação de catálogo (mockEnv.OTP_ENABLED=true, sem mocks de dados)', () => {
  afterEach(() => {
    mockEnv.OTP_ENABLED = false
  })

  it('devolve OTP_REQUIRED para reservar_consulta com uma oferta REAL e VÁLIDA, sem OTP verificado', async () => {
    await seedCatalog()
    mockEnv.OTP_ENABLED = true

    const reserva = (await agendaTool.handler(
      call(
        'reservar_consulta',
        {
          paciente: 'Paciente OTP Válido',
          data: BOOKING_DATE,
          hora: BOOKING_TIME,
          telefone: '+351900000040',
          unidade: 'Unidade Central',
          unitId: 'unidade-central',
          specialtyId: 'dermatology',
          professionalId: 'miguel-azevedo',
          serviceId: 'first-consultation',
        },
        'session-otp-valida',
      ),
    )) as ReservaResponse & { mensagem?: string }

    expect(reserva.sucesso).toBeUndefined()
    expect(reserva.error).toBe('OTP_REQUIRED')

    // Nenhuma escrita foi feita — o gate correu antes de qualquer criação de consulta.
    const count = await AppointmentModel.countDocuments({ tenantSlug: TENANT })
    expect(count).toBe(0)
  })

  it('devolve EXACTAMENTE a mesma resposta OTP_REQUIRED para uma combinação REAL mas INVÁLIDA, sem OTP verificado (oráculo pré-autenticação fechado)', async () => {
    await seedCatalog()
    mockEnv.OTP_ENABLED = true

    const reservaValida = (await agendaTool.handler(
      call(
        'reservar_consulta',
        {
          paciente: 'Paciente OTP',
          data: BOOKING_DATE,
          hora: BOOKING_TIME,
          telefone: '+351900000041',
          unidade: 'Unidade Central',
          unitId: 'unidade-central',
          specialtyId: 'dermatology',
          professionalId: 'miguel-azevedo',
          serviceId: 'first-consultation',
        },
        'session-otp-a',
      ),
    )) as ReservaResponse & { mensagem?: string }

    const reservaInvalida = (await agendaTool.handler(
      call(
        'reservar_consulta',
        {
          paciente: 'Paciente OTP',
          data: BOOKING_DATE,
          hora: BOOKING_TIME,
          telefone: '+351900000042',
          unitId: 'unidade-central',
          specialtyId: 'dermatology',
          professionalId: 'miguel-azevedo',
          // Serviço nunca seedado no catálogo — combinação inválida.
          serviceId: 'servico-inexistente',
        },
        'session-otp-b',
      ),
    )) as ReservaResponse & { mensagem?: string }

    expect(reservaValida.error).toBe('OTP_REQUIRED')
    expect(reservaInvalida.error).toBe('OTP_REQUIRED')
    // Mesma estrutura/mensagem para catálogo válido e inválido — nenhuma informação sobre a
    // validade da combinação é revelada antes da verificação de identidade.
    expect(reservaInvalida).toEqual(reservaValida)

    const count = await AppointmentModel.countDocuments({ tenantSlug: TENANT })
    expect(count).toBe(0)
  })
})
