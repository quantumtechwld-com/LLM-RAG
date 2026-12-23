import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { OperationalCatalogModel } from '@models/operational-catalog.model'
import { WaitlistModel } from '@models/waitlist.model'
import { AppointmentModel } from '@models/appointment.model'
import { ProfessionalAbsenceModel } from '@models/professional-absence.model'
import { agendaTool } from '../../src/tools/agenda.tool'
import { capturePendingCatalogIntent } from '../../src/routes/chat.route'
import { SessionModel } from '@models/session.model'
import { AppointmentProposalModel } from '@models/appointment-proposal.model'
import type { ToolCall, TenantConfig } from '@shared/types'
import { updateSessionJourney } from '@repositories/session.repository'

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
const SESSION_ID = 'catalog-flow-session'
const ACTOR_KEY = 'patient:catalog-flow-session'

// 2026-07-20 is a Monday — a valid, open weekday slot per generateSlotsForDate in agenda.tool.ts.
const BOOKING_DATE = '2026-07-20'
const BOOKING_TIME = '09:00'

function call(fn: string, args: Record<string, unknown> = {}, sessionId?: string): ToolCall {
  const resolvedSessionId = sessionId ?? SESSION_ID
  return {
    function: fn,
    arguments: args,
    tenantSlug: TENANT,
    sessionId: resolvedSessionId,
    actorKey: sessionId ? `patient:${sessionId}` : ACTOR_KEY,
    channel: 'web',
    tenantConfig: { timezone: 'Europe/Lisbon' } as TenantConfig,
  }
}

async function grantConsent(sessionId: string): Promise<void> {
  const actorKey = sessionId === SESSION_ID ? ACTOR_KEY : `patient:${sessionId}`
  await SessionModel.create({
    sessionId,
    tenantSlug: TENANT,
    actorKey,
    channel: 'web',
    consentGiven: true,
    consentAt: new Date(),
    messages: [],
  })
}

async function confirmProposal(proposalId: string, sessionId = SESSION_ID): Promise<unknown> {
  return agendaTool.handler({
    ...call('confirmar_proposta_consulta', { propostaId: proposalId, confirmacao: 'sim' }, sessionId),
    userTurnText: 'sim',
    pendingProposalIdAtTurnStart: proposalId,
  })
}

// F-DISAMBIG (2026-07-25): fixture de tenantConfig com a flag catalogDisambiguationMemory activa,
// para os testes que validam a memória de desambiguação por sessão em listar_opcoes_agenda.
const memoryTenantConfig: TenantConfig = {
  slug: TENANT,
  timezone: 'Europe/Lisbon',
  persona: { name: 'Teste', systemPrompt: 'Assistente de teste' },
  llm: { model: 'gpt-4o-mini', temperature: 0.3, maxTokens: 1000 },
  rag: { topK: 5, namespace: TENANT },
  ui: { logo: '', primaryColor: '#000000', displayName: 'Teste' },
  agent: { enabled: true, catalogDisambiguationMemory: true },
}

function callWithMemory(
  fn: string,
  args: Record<string, unknown>,
  sessionId: string,
  userTurnText?: string,
): ToolCall {
  return {
    function: fn,
    arguments: args,
    tenantSlug: TENANT,
    sessionId,
    actorKey: `patient:${sessionId}`,
    channel: 'web',
    tenantConfig: memoryTenantConfig,
    ...(userTurnText ? { userTurnText } : {}),
  }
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

/** persistResolvedCatalogSelection (agenda.tool.ts) é fire-and-forget — o handler devolve a
 * resposta ao LLM sem aguardar a escrita em `journey` completar. Em produção isso nunca é um
 * problema real (há sempre uma volta completa de LLM/rede até à próxima chamada da mesma
 * sessão), mas nos testes de integração as duas chamadas a agendaTool.handler() acontecem
 * back-to-back — por isso esperamos explicitamente o campo aparecer na sessão antes de simular
 * a "próxima chamada" do utilizador. */
async function waitForJourneyField(sessionId: string, field: string, expected: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const doc = await SessionModel.findOne({ sessionId, tenantSlug: TENANT }).lean()
    const journey = doc?.journey as Record<string, unknown> | undefined
    if (journey?.[field] === expected) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`Timeout aguardando journey.${field}="${expected}" para a sessão ${sessionId}`)
}

// Reproduz o cenário real reportado em produção: duas especialidades activas cujo nome de uma
// é substring normalizada da outra ("Psiquiatria" está contida em "Pedopsiquiatria"). Antes do
// fix de correspondência exacta (isExactCatalogMatch em resolveCatalogFilter), o filtro de texto
// "Psiquiatria" correspondia ambiguamente às duas — ver matchesCatalogFilter em
// server/src/utils/catalog-text-matcher.ts. Com o fix, os testes de memória de desambiguação ao
// nível de ESPECIALIDADE abaixo usam directamente "Psiquiatria"/"Pedopsiquiatria" (já não
// precisam de contornar o bug). A especialidade "Cardiologia" mantém-se no seed apenas pelo
// motivo não relacionado de ter DOIS profissionais activos (Dr. Bruno, Dr. Ricardo) na mesma
// unidade+especialidade, necessário para testar a memória de desambiguação ao nível de
// PROFISSIONAL (Psiquiatria/Pedopsiquiatria têm só um profissional cada no seed).
async function seedPsiquiatriaCatalog(): Promise<void> {
  await OperationalCatalogModel.create({
    tenantSlug: TENANT,
    units: [{ id: 'lisboa', name: 'Lisboa', active: true }],
    specialties: [
      { id: 'esp-psiquiatria', name: 'Psiquiatria', active: true },
      { id: 'esp-pedopsiquiatria', name: 'Pedopsiquiatria', active: true },
      { id: 'esp-cardiologia', name: 'Cardiologia', active: true },
    ],
    professionals: [
      {
        id: 'dr-eduardo',
        name: 'Dr. Eduardo',
        specialtyId: 'esp-psiquiatria',
        unitIds: ['lisboa'],
        active: true,
      },
      {
        id: 'dra-marta',
        name: 'Dra. Marta',
        specialtyId: 'esp-pedopsiquiatria',
        unitIds: ['lisboa'],
        active: true,
      },
      {
        id: 'dr-bruno',
        name: 'Dr. Bruno',
        specialtyId: 'esp-cardiologia',
        unitIds: ['lisboa'],
        active: true,
      },
      {
        id: 'dr-ricardo',
        name: 'Dr. Ricardo',
        specialtyId: 'esp-cardiologia',
        unitIds: ['lisboa'],
        active: true,
      },
    ],
    services: [{ id: 'first-consultation', name: 'Primeira Consulta', active: true }],
    offers: [
      {
        id: 'lisboa-psi-eduardo-first',
        unitId: 'lisboa',
        specialtyId: 'esp-psiquiatria',
        professionalId: 'dr-eduardo',
        serviceId: 'first-consultation',
        priceCents: 9200,
        eligibilityRequired: false,
        returnEligibilityRole: 'none',
        active: true,
      },
      {
        id: 'lisboa-pedopsi-marta-first',
        unitId: 'lisboa',
        specialtyId: 'esp-pedopsiquiatria',
        professionalId: 'dra-marta',
        serviceId: 'first-consultation',
        priceCents: 8000,
        eligibilityRequired: false,
        returnEligibilityRole: 'none',
        active: true,
      },
      {
        id: 'lisboa-cardio-bruno-first',
        unitId: 'lisboa',
        specialtyId: 'esp-cardiologia',
        professionalId: 'dr-bruno',
        serviceId: 'first-consultation',
        priceCents: 7000,
        eligibilityRequired: false,
        returnEligibilityRole: 'none',
        active: true,
      },
      {
        id: 'lisboa-cardio-ricardo-first',
        unitId: 'lisboa',
        specialtyId: 'esp-cardiologia',
        professionalId: 'dr-ricardo',
        serviceId: 'first-consultation',
        priceCents: 7000,
        eligibilityRequired: false,
        returnEligibilityRole: 'none',
        active: true,
      },
    ],
    insuranceCoverages: [],
  })
}

async function seedCmpRicardoCatalog(): Promise<void> {
  await OperationalCatalogModel.create({
    tenantSlug: TENANT,
    units: [{ id: 'unidade-central-lisboa', name: 'Unidade Central', active: true }],
    specialties: [
      { id: 'esp-cardiologia', name: 'Cardiologia', active: true },
      { id: 'esp-nutricao', name: 'Nutrição Clínica e Dietética', active: true },
    ],
    professionals: [
      {
        id: 'ricardo-oli',
        name: 'Dr. Ricardo Oli',
        specialtyId: 'esp-cardiologia',
        unitIds: ['unidade-central-lisboa'],
        active: true,
      },
      {
        id: 'carolina-lopes',
        name: 'Dra. Carolina Lopes',
        specialtyId: 'esp-nutricao',
        unitIds: ['unidade-central-lisboa'],
        active: true,
      },
    ],
    services: [{ id: 'first-consultation', name: 'Primeira Consulta', active: true }],
    offers: [
      {
        id: 'central-cardio-ricardo-first',
        unitId: 'unidade-central-lisboa',
        specialtyId: 'esp-cardiologia',
        professionalId: 'ricardo-oli',
        serviceId: 'first-consultation',
        priceCents: 9000,
        eligibilityRequired: false,
        returnEligibilityRole: 'none',
        active: true,
      },
      {
        id: 'central-nutricao-carolina-first',
        unitId: 'unidade-central-lisboa',
        specialtyId: 'esp-nutricao',
        professionalId: 'carolina-lopes',
        serviceId: 'first-consultation',
        priceCents: 8000,
        eligibilityRequired: false,
        returnEligibilityRole: 'none',
        active: true,
      },
    ],
    insuranceCoverages: [],
  })
}

async function updateJourneyIntent(
  sessionId: string,
  input: Parameters<typeof updateSessionJourney>[3],
): Promise<void> {
  await updateSessionJourney(sessionId, TENANT, undefined, input)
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
    SessionModel.deleteMany({ tenantSlug: TENANT }),
    AppointmentProposalModel.deleteMany({ tenantSlug: TENANT }),
  ])
  await SessionModel.create({
    sessionId: SESSION_ID,
    tenantSlug: TENANT,
    actorKey: ACTOR_KEY,
    channel: 'web',
    consentGiven: true,
    consentAt: new Date(),
    messages: [],
  })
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

// ─── Fix: resolução exacta tem prioridade sobre correspondência parcial ────────────────────────
// Antes desta correcção, matchesCatalogFilter casava por substring nos dois sentidos, tornando
// "Psiquiatria"/"Pedopsiquiatria" permanentemente ambíguos entre si (qualquer um dos dois nomes,
// ou até o próprio ID, correspondia sempre a ambos). resolveCatalogFilter (agenda.tool.ts) agora
// prioriza uma correspondência EXACTA (id ou nome literalmente igual ao filtro) sobre as
// meramente parciais — o que resolve este par de forma determinística nos dois sentidos.
describe('listar_opcoes_agenda — resolução exacta tem prioridade sobre correspondência parcial (fix Psiquiatria/Pedopsiquiatria)', () => {
  it('filtro "Psiquiatria" resolve de forma única (não é mais ambíguo com "Pedopsiquiatria")', async () => {
    await seedPsiquiatriaCatalog()

    const result = (await agendaTool.handler(
      call('listar_opcoes_agenda', { unidade: 'Lisboa', especialidade: 'Psiquiatria' }),
    )) as ListarOpcoesResponse

    expect(result.ambiguous).toBeFalsy()
    expect(result.especialidades).toEqual([{ id: 'esp-psiquiatria', name: 'Psiquiatria' }])
    expect(result.ofertas?.every((o) => o.specialtyId === 'esp-psiquiatria')).toBe(true)
  })

  it('filtro "Pedopsiquiatria" também resolve de forma única (sentido inverso do bug)', async () => {
    await seedPsiquiatriaCatalog()

    const result = (await agendaTool.handler(
      call('listar_opcoes_agenda', { unidade: 'Lisboa', especialidade: 'Pedopsiquiatria' }),
    )) as ListarOpcoesResponse

    expect(result.ambiguous).toBeFalsy()
    expect(result.especialidades).toEqual([{ id: 'esp-pedopsiquiatria', name: 'Pedopsiquiatria' }])
    expect(result.ofertas?.[0]).toMatchObject({ specialtyId: 'esp-pedopsiquiatria', professionalId: 'dra-marta' })
  })

  it('um fragmento parcial que não corresponde exactamente a nenhuma das duas continua correctamente ambíguo', async () => {
    await seedPsiquiatriaCatalog()

    // "quiatria" é um fragmento genuinamente parcial — não é uma correspondência exacta com
    // nenhuma das duas especialidades, por isso o desempate por exactidão não se aplica e a
    // ambiguidade real (e correcta) entre as duas continua a ser reportada.
    const result = (await agendaTool.handler(
      call('listar_opcoes_agenda', { unidade: 'Lisboa', especialidade: 'quiatria' }),
    )) as ListarOpcoesResponse

    expect(result.ambiguous).toBe(true)
    expect(result.candidatosAmbiguos?.[0]?.tipo).toBe('especialidade')
    expect(result.candidatosAmbiguos?.[0]?.opcoes).toEqual(
      expect.arrayContaining([
        { id: 'esp-psiquiatria', name: 'Psiquiatria' },
        { id: 'esp-pedopsiquiatria', name: 'Pedopsiquiatria' },
      ]),
    )
  })
})

// ─── F-DISAMBIG — memória de desambiguação por sessão (agent.catalogDisambiguationMemory) ─────
describe('listar_opcoes_agenda — memória de desambiguação por sessão (catalogDisambiguationMemory)', () => {
  it('preserva o profissional explícito através de histórico antigo, nome/telefone e OTP', async () => {
    await seedCmpRicardoCatalog()
    const sessionId = 'sess-otp-pending-professional'
    await SessionModel.create({
      sessionId,
      tenantSlug: TENANT,
      actorKey: `patient:${sessionId}`,
      messages: [{ role: 'user', content: 'Quero Nutrição na Unidade Central' }],
    })

    await capturePendingCatalogIntent(
      sessionId,
      TENANT,
      'Quero marcar com o Dr. Ricardo Oli para amanhã',
    )
    await capturePendingCatalogIntent(sessionId, TENANT, 'Meu nome é Utilizador de Teste e o telefone é 000000000')
    await capturePendingCatalogIntent(sessionId, TENANT, '756011')
    await updateJourneyIntent(sessionId, {
      currentStage: 'otp_verified',
      pendingProfessionalId: 'ricardo-oli',
    })

    const result = (await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { unidade: 'Unidade Central', especialidade: 'Nutrição Clínica e Dietética' },
        sessionId,
        '756011',
      ),
    )) as ListarOpcoesResponse

    expect(result.ofertas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ professionalId: 'ricardo-oli', specialtyId: 'esp-cardiologia' }),
      ]),
    )
    expect(result.ofertas?.some((offer) => offer.professionalId === 'carolina-lopes')).toBe(false)
  })

  it('rejeita a especialidade antiga no pós-OTP mesmo quando o LLM a envia sem profissional', async () => {
    await seedCmpRicardoCatalog()
    const sessionId = 'sess-otp-stale-specialty'
    await capturePendingCatalogIntent(sessionId, TENANT, 'Quero marcar com o Dr. Ricardo Oli')

    const result = (await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { especialidade: 'esp-nutricao' },
        sessionId,
        '756011',
      ),
    )) as ListarOpcoesResponse

    expect(result.ofertas?.[0]).toMatchObject({
      professionalId: 'ricardo-oli',
      specialtyId: 'esp-cardiologia',
    })
  })

  it('permite um novo pedido explícito depois de limpar a intenção anterior', async () => {
    await seedCmpRicardoCatalog()
    const sessionId = 'sess-new-specialty-after-clear'
    await capturePendingCatalogIntent(sessionId, TENANT, 'Quero marcar com o Dr. Ricardo Oli')
    await updateJourneyIntent(sessionId, {
      currentStage: 'appointment_reserved',
      pendingProfessionalId: null,
      pendingSpecialtyId: null,
      pendingUnitId: null,
      pendingCatalogIntentUpdatedAt: null,
    })
    await capturePendingCatalogIntent(sessionId, TENANT, 'Quero marcar Nutrição Clínica e Dietética')

    const result = (await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { especialidade: 'Nutrição Clínica e Dietética', unidade: 'Unidade Central' },
        sessionId,
        'Quero marcar Nutrição Clínica e Dietética',
      ),
    )) as ListarOpcoesResponse

    expect(result.ofertas?.[0]).toMatchObject({
      professionalId: 'carolina-lopes',
      specialtyId: 'esp-nutricao',
    })
  })

  it('pede confirmação para conflito explícito real no mesmo turno', async () => {
    await seedCmpRicardoCatalog()
    const sessionId = 'sess-explicit-specialty-conflict'
    await capturePendingCatalogIntent(
      sessionId,
      TENANT,
      'Quero marcar Nutrição Clínica e Dietética com o Dr. Ricardo Oli',
    )

    const result = (await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { profissional: 'ricardo-oli', especialidade: 'esp-nutricao' },
        sessionId,
        'Quero marcar Nutrição Clínica e Dietética com o Dr. Ricardo Oli',
      ),
    )) as ListarOpcoesResponse & { conflict?: string }

    expect(result.conflict).toBe('professional_specialty_mismatch')
    expect(result.ofertas).toBeUndefined()
  })

  it('prioriza um novo profissional sobre a especialidade memorizada e limpa serviço incompatível', async () => {
    await seedPsiquiatriaCatalog()
    const sessionId = 'sess-mem-profissional-prioridade'

    await agendaTool.handler(
      callWithMemory('listar_opcoes_agenda', { unidade: 'Lisboa', especialidade: 'Psiquiatria' }, sessionId),
    )
    await waitForJourneyField(sessionId, 'resolvedSpecialtyId', 'esp-psiquiatria')
    await SessionModel.updateOne(
      { sessionId, tenantSlug: TENANT },
      { $set: { 'journey.resolvedServiceId': 'servico-psiquiatria-antigo' } },
    )

    const result = (await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { profissional: 'Dr. Bruno' },
        sessionId,
        'Quero marcar com o Dr. Bruno para amanhã',
      ),
    )) as ListarOpcoesResponse & { mensagem: string }

    expect(result.ofertas?.[0]).toMatchObject({
      specialtyId: 'esp-cardiologia',
      professionalId: 'dr-bruno',
    })
    expect(result.mensagem).not.toContain('não está disponível')
    await waitForJourneyField(sessionId, 'resolvedSpecialtyId', 'esp-cardiologia')
    const stored = await SessionModel.findOne({ sessionId, tenantSlug: TENANT }).lean()
    expect(stored?.journey?.resolvedServiceId).toBeUndefined()
  })

  it('ignora a especialidade antiga reenviada pelo LLM quando ela não aparece no turno do paciente', async () => {
    await seedPsiquiatriaCatalog()
    const sessionId = 'sess-llm-especialidade-antiga'

    const result = (await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { unidade: 'Lisboa', especialidade: 'Psiquiatria', profissional: 'Dr. Bruno' },
        sessionId,
        'Gostaria de marcar com o Dr. Bruno',
      ),
    )) as ListarOpcoesResponse & { conflict?: string }

    expect(result.ofertas?.[0]).toMatchObject({
      specialtyId: 'esp-cardiologia',
      professionalId: 'dr-bruno',
    })
    expect(result.conflict).toBeUndefined()
  })

  it('pede confirmação quando o paciente pede explicitamente especialidade incompatível', async () => {
    await seedPsiquiatriaCatalog()
    const sessionId = 'sess-conflito-explicito'

    const result = (await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { unidade: 'Lisboa', especialidade: 'Psiquiatria', profissional: 'Dr. Bruno' },
        sessionId,
        'Quero marcar Psiquiatria com o Dr. Bruno',
      ),
    )) as ListarOpcoesResponse & { conflict?: string; especialidadeReal?: { id: string } }

    expect(result.conflict).toBe('professional_specialty_mismatch')
    expect(result.especialidadeReal?.id).toBe('esp-cardiologia')
    expect(result.ofertas).toBeUndefined()
  })

  it('pede a especialidade quando o mesmo profissional tem mais de uma entrada de especialidade', async () => {
    await seedPsiquiatriaCatalog()
    await OperationalCatalogModel.updateOne(
      { tenantSlug: TENANT },
      {
        $push: {
          professionals: {
            id: 'dr-bruno-pedopsi',
            name: 'Dr. Bruno',
            specialtyId: 'esp-pedopsiquiatria',
            unitIds: ['lisboa'],
            active: true,
          },
          offers: {
            id: 'lisboa-pedopsi-bruno-first',
            unitId: 'lisboa',
            specialtyId: 'esp-pedopsiquiatria',
            professionalId: 'dr-bruno-pedopsi',
            serviceId: 'first-consultation',
            priceCents: 8000,
            eligibilityRequired: false,
            returnEligibilityRole: 'none',
            active: true,
          },
        },
      },
    )

    const result = (await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { unidade: 'Lisboa', profissional: 'Dr. Bruno' },
        'sess-profissional-multi-especialidade',
        'Quero marcar com o Dr. Bruno',
      ),
    )) as ListarOpcoesResponse

    expect(result.ambiguous).toBe(true)
    expect(result.candidatosAmbiguos?.[0]?.tipo).toBe('especialidade')
  })

  it('não trata como indisponível um profissional cuja unidade difere da unidade memorizada', async () => {
    await seedPsiquiatriaCatalog()
    await OperationalCatalogModel.updateOne(
      { tenantSlug: TENANT },
      {
        $push: {
          units: { id: 'porto', name: 'Porto', active: true },
          specialties: { id: 'esp-dermatologia', name: 'Dermatologia', active: true },
          professionals: {
            id: 'dra-ana',
            name: 'Dra. Ana',
            specialtyId: 'esp-dermatologia',
            unitIds: ['porto'],
            active: true,
          },
          offers: {
            id: 'porto-derm-ana-first',
            unitId: 'porto',
            specialtyId: 'esp-dermatologia',
            professionalId: 'dra-ana',
            serviceId: 'first-consultation',
            priceCents: 7000,
            eligibilityRequired: false,
            returnEligibilityRole: 'none',
            active: true,
          },
        },
      },
    )
    const sessionId = 'sess-profissional-outra-unidade'
    await agendaTool.handler(
      callWithMemory('listar_opcoes_agenda', { unidade: 'Lisboa', especialidade: 'Psiquiatria' }, sessionId),
    )
    await waitForJourneyField(sessionId, 'resolvedUnitId', 'lisboa')

    const result = (await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { profissional: 'Dra. Ana' },
        sessionId,
        'Quero marcar com a Dra. Ana',
      ),
    )) as ListarOpcoesResponse

    expect(result.ofertas?.[0]).toMatchObject({
      unitId: 'porto',
      professionalId: 'dra-ana',
    })
    expect(result.mensagem).not.toContain('não está disponível')
  })

  it('reaproveita uma escolha genuinamente ambígua (sem correspondência exacta) guardada em sessão anterior', async () => {
    await seedPsiquiatriaCatalog()
    const sessionId = 'sess-mem-fragmento-ambiguo'

    // Fragmento parcial ambíguo — sem a memória, isto pede sempre desambiguação ao utente.
    const primeira = (await agendaTool.handler(
      callWithMemory('listar_opcoes_agenda', { unidade: 'Lisboa', especialidade: 'quiatria' }, sessionId),
    )) as ListarOpcoesResponse
    expect(primeira.ambiguous).toBe(true)

    // O LLM esclarece com o utente e volta a chamar já com o ID exacto devolvido em
    // candidatosAmbiguos — isto resolve e persiste a escolha.
    const segunda = (await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { unidade: 'Lisboa', especialidade: 'esp-pedopsiquiatria' },
        sessionId,
      ),
    )) as ListarOpcoesResponse
    expect(segunda.ambiguous).toBeFalsy()
    await waitForJourneyField(sessionId, 'resolvedSpecialtyId', 'esp-pedopsiquiatria')

    // Terceira chamada, sem filtros — reaproveita a escolha já esclarecida.
    const terceira = (await agendaTool.handler(
      callWithMemory('listar_opcoes_agenda', {}, sessionId),
    )) as ListarOpcoesResponse
    expect(terceira.ambiguous).toBeFalsy()
    expect(terceira.ofertas?.[0]).toMatchObject({ specialtyId: 'esp-pedopsiquiatria' })
  })

  it('com a flag activa, resolve a especialidade uma vez e não volta a pedi-la em chamadas seguintes sem filtro', async () => {
    await seedPsiquiatriaCatalog()
    const sessionId = 'sess-mem-especialidade'

    const primeira = (await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { unidade: 'Lisboa', especialidade: 'Psiquiatria' },
        sessionId,
      ),
    )) as ListarOpcoesResponse
    expect(primeira.ambiguous).toBeFalsy()
    expect(primeira.ofertas?.length).toBeGreaterThan(0)
    expect(primeira.ofertas?.[0]).toMatchObject({
      unitId: 'lisboa',
      specialtyId: 'esp-psiquiatria',
    })

    // Aguarda a persistência fire-and-forget (ver waitForJourneyField) antes de simular a
    // próxima chamada da mesma sessão.
    await waitForJourneyField(sessionId, 'resolvedSpecialtyId', 'esp-psiquiatria')

    // Segunda chamada — mesma sessão, SEM indicar unidade nem especialidade. Sem a memória de
    // sessão, isto devolveria apenas a lista de unidades/especialidades (o mesmo loop do bug
    // real). Com a memória activa, reaproveita os IDs já resolvidos e avança directamente.
    const segunda = (await agendaTool.handler(
      callWithMemory('listar_opcoes_agenda', {}, sessionId),
    )) as ListarOpcoesResponse

    expect(segunda.ambiguous).toBeFalsy()
    expect(segunda.ofertas?.length).toBeGreaterThan(0)
    expect(segunda.ofertas?.every((o) => o.unitId === 'lisboa' && o.specialtyId === 'esp-psiquiatria')).toBe(
      true,
    )

    const stored = await SessionModel.findOne({ sessionId, tenantSlug: TENANT }).lean()
    expect(stored?.journey?.resolvedUnitId).toBe('lisboa')
    expect(stored?.journey?.resolvedSpecialtyId).toBe('esp-psiquiatria')
  })

  it('sem a flag activa (comportamento por omissão), a segunda chamada sem filtros volta a pedir unidade e especialidade', async () => {
    await seedPsiquiatriaCatalog()
    const sessionId = 'sess-sem-memoria'

    await agendaTool.handler(
      call('listar_opcoes_agenda', { unidade: 'Lisboa', especialidade: 'Psiquiatria' }, sessionId),
    )

    const segunda = (await agendaTool.handler(
      call('listar_opcoes_agenda', {}, sessionId),
    )) as ListarOpcoesResponse

    // Comportamento antigo preservado: sem unidade/especialidade nesta chamada, só o catálogo
    // de topo é devolvido — nunca profissionais/ofertas.
    expect(segunda.ofertas).toBeUndefined()
    expect(segunda.profissionais).toBeUndefined()
  })

  it('reaproveita também o profissional já escolhido, sem reabrir a ambiguidade de "mais de um profissional"', async () => {
    await seedPsiquiatriaCatalog()
    const sessionId = 'sess-mem-profissional'

    const primeira = (await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { unidade: 'Lisboa', especialidade: 'Cardiologia', profissional: 'Dr. Bruno' },
        sessionId,
      ),
    )) as ListarOpcoesResponse
    expect(primeira.ofertas?.[0]).toMatchObject({ professionalId: 'dr-bruno' })

    // Aguarda a persistência fire-and-forget (ver waitForJourneyField) antes de simular a
    // próxima chamada da mesma sessão.
    await waitForJourneyField(sessionId, 'resolvedProfessionalId', 'dr-bruno')

    const segunda = (await agendaTool.handler(
      callWithMemory('listar_opcoes_agenda', {}, sessionId),
    )) as ListarOpcoesResponse

    // Reaproveita unidade+especialidade+profissional — devolve directamente a oferta do
    // profissional já escolhido, sem pedir de novo.
    expect(segunda.ofertas).toHaveLength(1)
    expect(segunda.ofertas?.[0]).toMatchObject({
      specialtyId: 'esp-cardiologia',
      professionalId: 'dr-bruno',
    })
  })

  it('auto-invalida a especialidade guardada quando esta deixa de estar activa no catálogo', async () => {
    await seedPsiquiatriaCatalog()
    const sessionId = 'sess-mem-invalidacao'

    await agendaTool.handler(
      callWithMemory(
        'listar_opcoes_agenda',
        { unidade: 'Lisboa', especialidade: 'Psiquiatria' },
        sessionId,
      ),
    )
    await waitForJourneyField(sessionId, 'resolvedSpecialtyId', 'esp-psiquiatria')

    // Especialidade deixa de estar activa no catálogo (ex.: descontinuada) depois de resolvida.
    await OperationalCatalogModel.updateOne(
      { tenantSlug: TENANT, 'specialties.id': 'esp-psiquiatria' },
      { $set: { 'specialties.$.active': false } },
    )

    const segunda = (await agendaTool.handler(
      callWithMemory('listar_opcoes_agenda', {}, sessionId),
    )) as ListarOpcoesResponse

    // Nunca deve devolver ofertas com base num ID inválido/inactivo — cai de volta ao catálogo
    // de topo, pedindo novamente unidade e especialidade.
    expect(segunda.ofertas).toBeUndefined()
    expect(segunda.especialidades?.some((e) => e.id === 'esp-psiquiatria')).toBe(false)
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

    const proposta = (await agendaTool.handler(
      call('reservar_consulta', {
        paciente: 'Paciente Teste',
        data: BOOKING_DATE,
        hora: BOOKING_TIME,
        telefone: '+351900000010',
        unidade: 'Unidade Central',
        ...oferta,
      }),
    )) as { propostaId?: string; error?: string }

    expect(proposta.error).toBeUndefined()
    const proposalId = proposta.propostaId
    expect(typeof proposalId).toBe('string')
    expect(await AppointmentModel.countDocuments({ tenantSlug: TENANT })).toBe(0)
    if (typeof proposalId !== 'string') throw new Error('Expected booking proposal')
    const reserva = (await confirmProposal(proposalId)) as ReservaResponse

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
    await grantConsent('session-otp-valida')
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
    await grantConsent('session-otp-a')
    await grantConsent('session-otp-b')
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
