import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import { createHash } from 'node:crypto'

const { mockGetTenant, mockLoadTenantConfigs } = vi.hoisted(() => {
  process.env['GOOGLE_CALENDAR_CLIENT_ID'] = 'calendar-client-id-for-tests'
  process.env['GOOGLE_CALENDAR_CLIENT_SECRET'] = 'calendar-client-secret-for-tests'
  process.env['GOOGLE_CALENDAR_REDIRECT_URI'] =
    'https://api.example.test/integrations/google-calendar/callback'
  process.env['GOOGLE_CALENDAR_ENCRYPTION_KEYS'] = JSON.stringify({
    'test-key-v1': Buffer.alloc(32, 17).toString('base64'),
  })
  process.env['GOOGLE_CALENDAR_ENCRYPTION_PRIMARY_KEY_ID'] = 'test-key-v1'
  return { mockGetTenant: vi.fn(), mockLoadTenantConfigs: vi.fn() }
})

vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: vi.fn() },
    chat: { completions: { create: vi.fn() } },
  })),
}))
vi.mock('../../src/services/tenant.service', () => ({
  getTenant: mockGetTenant,
  loadAllTenantConfigs: mockLoadTenantConfigs,
  evictTenantCache: vi.fn(),
}))

import { createApp } from '../../src/app'
import { ok } from '../../src/core/result'
import { AppointmentModel } from '../../src/models/appointment.model'
import { OperationalCatalogModel } from '../../src/models/operational-catalog.model'
import { UserModel } from '../../src/models/user.model'
import {
  ProfessionalCalendarConnectionModel,
  ProfessionalCalendarOAuthStateModel,
} from '../../src/models/professional-calendar.model'
import {
  decryptCalendarSecret,
  encryptCalendarSecret,
} from '../../src/services/google-calendar-crypto.service'
import { revokeProfessionalCalendarTokenAtGoogle } from '../../src/services/google-calendar.service'
import { generateTokens, verifyAccessToken } from '../../src/services/auth.service'
import * as operationalCatalogRepository from '../../src/repositories/operational-catalog.repository'
import type { TenantConfig } from '../../../shared/types'

const app = createApp()
const TENANT = 'calendar-integration-test'
const OTHER_TENANT = 'calendar-other-tenant'
const PROFESSIONAL = 'prof-calendar-1'
const NEXT_PROFESSIONAL = 'prof-calendar-2'
const ADMIN_EMAIL = 'manager@example.test'
const API_BASE = `/admin/${TENANT}/calendar/professionals/${PROFESSIONAL}`

function makeTenant(slug: string): TenantConfig {
  return {
    slug,
    secretHash: 'test-only-not-a-real-secret-hash',
    timezone: 'Europe/Lisbon',
    persona: { name: 'Bot', systemPrompt: 'test' },
    llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
    rag: { topK: 5, namespace: slug },
    ui: { logo: '/logo.svg', primaryColor: '#000', displayName: 'Bot' },
  }
}

function jsonResponse(status: number, body: unknown): globalThis.Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function connectProfessional(fetchMock: ReturnType<typeof vi.fn>): Promise<string> {
  const token = generateTokens(TENANT, 'knowledge_manager', {
    email: ADMIN_EMAIL,
    name: 'Manager',
  }).accessToken
  expect(verifyAccessToken(token).email).toBe(ADMIN_EMAIL)
  const start = await request(app)
    .post(`${API_BASE}/connect`)
    .set('Authorization', `Bearer ${token}`)
  expect(start.status, JSON.stringify(start.body)).toBe(200)
  expect(start.body.data.authorizationUrl).toContain('code_challenge_method=S256')
  expect(start.body.data.authorizationUrl).toContain('calendar.events')

  const authorizationUrl = new URL(start.body.data.authorizationUrl as string)
  expect(authorizationUrl.searchParams.get('scope')).toBe(
    'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.events.freebusy',
  )
  const state = authorizationUrl.searchParams.get('state')
  expect(state).toBeTruthy()
  expect(Buffer.from(state ?? '', 'base64url')).toHaveLength(32)
  expect(authorizationUrl.searchParams.get('code_challenge_method')).toBe('S256')
  const storedState = await ProfessionalCalendarOAuthStateModel.findOne({
    tenantSlug: TENANT,
    professionalId: PROFESSIONAL,
  }).lean()
  expect(storedState?.stateHash).toBe(
    createHash('sha256')
      .update(state ?? '')
      .digest('hex'),
  )
  expect(storedState?.stateHash).not.toContain(state ?? '')
  const verifier = decryptCalendarSecret(storedState!.encryptedCodeVerifier, {
    tenantSlug: TENANT,
    professionalId: PROFESSIONAL,
    provider: 'google-calendar',
  })
  expect(authorizationUrl.searchParams.get('code_challenge')).toBe(
    createHash('sha256').update(verifier).digest('base64url'),
  )
  fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/token')) {
      const tokenRequest = new URLSearchParams(String(init?.body))
      if (tokenRequest.get('grant_type') === 'authorization_code') {
        expect(tokenRequest.get('code_verifier')).toBe(verifier)
        return jsonResponse(200, {
          access_token: 'plain-access-token-test',
          refresh_token: 'plain-refresh-token-test',
          expires_in: 3600,
          scope: 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.events.freebusy',
        })
      }
      return jsonResponse(200, { access_token: 'temporary-access-token', expires_in: 3600 })
    }
    if (url.includes('/userinfo')) {
      return jsonResponse(200, {
        sub: 'google-sub-professional-1',
        email: 'professional@example.test',
        email_verified: true,
      })
    }
    if (url.includes('/revoke')) return new Response(null, { status: 200 })
    if (url.includes('/events') && (init?.method === 'POST' || init?.method === 'PUT')) {
      const eventBody = JSON.parse(String(init.body)) as {
        summary?: string
        description?: string
        start?: { dateTime?: string; timeZone?: string }
        end?: { dateTime?: string; timeZone?: string }
      }
      expect(eventBody.start?.timeZone).toBe('Europe/Lisbon')
      expect(eventBody.end?.timeZone).toBe('Europe/Lisbon')
      return jsonResponse(200, { id: 'google-event-1' })
    }
    if (url.includes('/events/') && init?.method === 'DELETE') {
      return new Response(null, { status: 204 })
    }
    throw new Error(`Unexpected Google Calendar request: ${url}`)
  })

  const callback = await request(app).get('/integrations/google-calendar/callback').query({
    code: 'oauth-code-test',
    state,
    returnUrl: 'https://attacker.example/',
  })
  expect(callback.status).toBe(303)
  expect(callback.headers.location).toBe(
    `/${TENANT}/admin?googleCalendar=connected&professionalId=${PROFESSIONAL}`,
  )
  expect(callback.headers.location).not.toContain('oauth-code-test')
  expect(callback.headers.location).not.toContain(state)
  expect(callback.headers.location).not.toContain('professional@example.test')
  expect(callback.text).not.toContain('plain-access-token-test')
  expect(callback.text).not.toContain('plain-refresh-token-test')
  const replay = await request(app)
    .get('/integrations/google-calendar/callback')
    .query({ code: 'oauth-code-test', state })
  expect(replay.status).toBe(400)
  const savedConnection = await ProfessionalCalendarConnectionModel.findOne({
    tenantSlug: TENANT,
    professionalId: PROFESSIONAL,
  }).lean()
  expect(savedConnection?.googleSub).toBe('google-sub-professional-1')
  expect(savedConnection?.encryptedRefreshToken).toMatchObject({
    version: 'v1',
    keyId: 'test-key-v1',
  })
  expect(JSON.stringify(savedConnection)).not.toContain('plain-refresh-token-test')
  expect(savedConnection).not.toHaveProperty('encryptedAccessToken')
  return token
}

async function runSyncWorker(): Promise<void> {
  const moduleName: string = '../../src/services/google-calendar-sync.service'
  const worker = (await import(moduleName)) as {
    runCalendarSyncBatch: () => Promise<void>
  }
  await worker.runCalendarSyncBatch()
}

describe('Google Calendar profissional — integração', () => {
  beforeEach(async () => {
    await Promise.all([
      AppointmentModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT] } }),
      OperationalCatalogModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT] } }),
      ProfessionalCalendarConnectionModel.deleteMany({
        tenantSlug: { $in: [TENANT, OTHER_TENANT] },
      }),
      ProfessionalCalendarOAuthStateModel.deleteMany({
        tenantSlug: { $in: [TENANT, OTHER_TENANT] },
      }),
      UserModel.deleteMany({ tenantSlug: TENANT }),
    ])
    mockGetTenant.mockReset()
    mockGetTenant.mockImplementation(async (slug: string) => ok(makeTenant(slug)))
    mockLoadTenantConfigs.mockReset()
    mockLoadTenantConfigs.mockResolvedValue([makeTenant(TENANT), makeTenant(OTHER_TENANT)])
    await UserModel.create({
      tenantSlug: TENANT,
      email: ADMIN_EMAIL,
      name: 'Manager',
      role: 'knowledge_manager',
      active: true,
    })
    vi.stubGlobal('fetch', vi.fn())
    await OperationalCatalogModel.create({
      tenantSlug: TENANT,
      units: [{ id: 'unit-1', name: 'Unidade', active: true, timezone: 'America/New_York' }],
      specialties: [],
      professionals: [
        {
          id: PROFESSIONAL,
          name: 'Professional',
          specialtyId: 'spec-1',
          unitIds: ['unit-1'],
          active: true,
        },
        {
          id: NEXT_PROFESSIONAL,
          name: 'Next Professional',
          specialtyId: 'spec-1',
          unitIds: ['unit-1'],
          active: true,
        },
      ],
      services: [
        { id: 'service-1', name: 'Consulta de avaliação', active: true, durationMinutes: 45 },
      ],
      offers: [],
      insuranceCoverages: [],
    })
  })

  it('redirecciona autorização recusada usando apenas tenant do state validado', async () => {
    const token = generateTokens(TENANT, 'knowledge_manager', {
      email: ADMIN_EMAIL,
      name: 'Manager',
    }).accessToken
    const start = await request(app)
      .post(`${API_BASE}/connect`)
      .set('Authorization', `Bearer ${token}`)
    expect(start.status).toBe(200)
    const state = new URL(start.body.data.authorizationUrl as string).searchParams.get('state')
    expect(state).toBeTruthy()

    const denied = await request(app).get('/integrations/google-calendar/callback').query({
      error: 'access_denied',
      state,
      returnUrl: 'https://attacker.example/',
    })

    expect(denied.status).toBe(303)
    expect(denied.headers.location).toBe(
      `/${TENANT}/admin?googleCalendar=error&professionalId=${PROFESSIONAL}`,
    )
    expect(denied.headers.location).not.toContain('access_denied')
    expect(denied.headers.location).not.toContain(state)
    expect(await ProfessionalCalendarOAuthStateModel.countDocuments({ tenantSlug: TENANT })).toBe(0)
  })

  it('devolve erro seguro e não redirecciona quando o state é inválido ou ausente', async () => {
    const invalid = await request(app)
      .get('/integrations/google-calendar/callback')
      .query({ code: 'oauth-code-test', state: 'invalid-state' })
    expect(invalid.status).toBe(400)
    expect(invalid.headers.location).toBeUndefined()
    expect(invalid.body.error.code).toBe('INVALID_OAUTH_STATE')

    const missing = await request(app)
      .get('/integrations/google-calendar/callback')
      .query({ error: 'access_denied' })
    expect(missing.status).toBe(400)
    expect(missing.headers.location).toBeUndefined()
    expect(missing.body.error.code).toBe('BAD_REQUEST')
  })

  it('rejeita state OAuth expirado sem trocar o código por tokens', async () => {
    const token = generateTokens(TENANT, 'knowledge_manager', {
      email: ADMIN_EMAIL,
      name: 'Manager',
    }).accessToken
    const start = await request(app)
      .post(`${API_BASE}/connect`)
      .set('Authorization', `Bearer ${token}`)
    expect(start.status).toBe(200)
    const state = new URL(start.body.data.authorizationUrl as string).searchParams.get('state')
    expect(state).toBeTruthy()
    await ProfessionalCalendarOAuthStateModel.updateOne(
      { tenantSlug: TENANT, professionalId: PROFESSIONAL },
      { $set: { expiresAt: new Date(0) } },
    )
    const fetchMock = vi.mocked(fetch)
    const callback = await request(app)
      .get('/integrations/google-calendar/callback')
      .query({ code: 'oauth-code-test', state })

    expect(callback.status).toBe(400)
    expect(callback.body.error.code).toBe('INVALID_OAUTH_STATE')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await ProfessionalCalendarConnectionModel.countDocuments({ tenantSlug: TENANT })).toBe(
      0,
    )
  })

  it.each([
    ['missing calendar.events scope', 'openid email'],
    [
      'missing calendar.events.freebusy scope',
      'openid email https://www.googleapis.com/auth/calendar.events',
    ],
    [
      'an additional broad calendar scope',
      'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.events.freebusy https://www.googleapis.com/auth/calendar',
    ],
  ])('rejects OAuth grants with %s', async (_description, grantedScope) => {
    const token = generateTokens(TENANT, 'knowledge_manager', {
      email: ADMIN_EMAIL,
      name: 'Manager',
    }).accessToken
    const start = await request(app)
      .post(`${API_BASE}/connect`)
      .set('Authorization', `Bearer ${token}`)
    expect(start.status).toBe(200)
    const state = new URL(start.body.data.authorizationUrl as string).searchParams.get('state')
    const fetchMock = vi.mocked(fetch)
    fetchMock.mockClear()
    fetchMock.mockImplementation(async (input: string | URL | Request) => {
      if (String(input).includes('/token')) {
        return jsonResponse(200, {
          access_token: 'plain-access-token-test',
          refresh_token: 'plain-refresh-token-test',
          expires_in: 3600,
          scope: grantedScope,
        })
      }
      throw new Error(`Unexpected Google request: ${String(input)}`)
    })

    const callback = await request(app)
      .get('/integrations/google-calendar/callback')
      .query({ code: 'oauth-code-test', state })

    expect(callback.status).toBe(303)
    expect(callback.headers.location).toContain('googleCalendar=error')
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/userinfo'))).toBe(false)
    expect(await ProfessionalCalendarConnectionModel.countDocuments({ tenantSlug: TENANT })).toBe(
      0,
    )
    expect(callback.text).not.toContain('plain-refresh-token-test')
  })

  it('protege connect/status/revoke por role e valida parâmetros de rota', async () => {
    const editorToken = generateTokens(TENANT, 'tenant_editor', {
      email: ADMIN_EMAIL,
      name: 'Editor',
    }).accessToken
    const forbidden = await request(app)
      .post(`${API_BASE}/connect`)
      .set('Authorization', `Bearer ${editorToken}`)
    expect(forbidden.status).toBe(403)

    const adminToken = generateTokens(TENANT, 'knowledge_manager', {
      email: ADMIN_EMAIL,
      name: 'Manager',
    }).accessToken
    const missingStatus = await request(app)
      .get(`/admin/${TENANT}/calendar/professionals/${PROFESSIONAL}`)
      .set('Authorization', `Bearer ${adminToken}`)
    expect(missingStatus.status).toBe(404)

    const invalidParams = await request(app)
      .post(`/admin/${TENANT}/calendar/professionals/%20/connect`)
      .set('Authorization', `Bearer ${adminToken}`)
    expect(invalidParams.status).toBe(400)
    expect(invalidParams.body.error.code).toBe('BAD_REQUEST')

    const missingRevoke = await request(app)
      .delete(API_BASE)
      .set('Authorization', `Bearer ${adminToken}`)
    expect(missingRevoke.status).toBe(404)
    expect(missingRevoke.body.error.code).toBe('CALENDAR_NOT_CONNECTED')
  })

  it('devolve lista vazia no endpoint de estados em lote', async () => {
    const token = generateTokens(TENANT, 'knowledge_manager', { email: ADMIN_EMAIL }).accessToken
    const response = await request(app)
      .get(`/admin/${TENANT}/calendar/professionals`)
      .set('Authorization', `Bearer ${token}`)

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ data: [], error: null })
    expect(response.headers['cache-control']).toContain('no-store')
  })

  it('devolve estados de vários profissionais do tenant sem segredos', async () => {
    const token = generateTokens(TENANT, 'knowledge_manager', { email: ADMIN_EMAIL }).accessToken
    await ProfessionalCalendarConnectionModel.create([
      {
        tenantSlug: TENANT,
        professionalId: PROFESSIONAL,
        email: 'one@example.test',
        emailVerified: true,
        encryptedRefreshToken: {
          version: 'v1',
          keyId: 'test-key-v1',
          nonce: Buffer.alloc(12).toString('base64'),
          tag: Buffer.alloc(16).toString('base64'),
          ciphertext: Buffer.alloc(32).toString('base64'),
        },
      },
      {
        tenantSlug: OTHER_TENANT,
        professionalId: NEXT_PROFESSIONAL,
        email: 'other@example.test',
        emailVerified: true,
        encryptedRefreshToken: {
          version: 'v1',
          keyId: 'test-key-v1',
          nonce: Buffer.alloc(12).toString('base64'),
          tag: Buffer.alloc(16).toString('base64'),
          ciphertext: Buffer.alloc(32).toString('base64'),
        },
      },
    ])

    const response = await request(app)
      .get(`/admin/${TENANT}/calendar/professionals`)
      .set('Authorization', `Bearer ${token}`)

    expect(response.status).toBe(200)
    expect(response.body.data).toHaveLength(1)
    expect(response.body.data[0]).toMatchObject({
      professionalId: PROFESSIONAL,
      connected: true,
      email: 'one@example.test',
      emailVerified: true,
    })
    expect(JSON.stringify(response.body)).not.toContain('encryptedRefreshToken')
    expect(JSON.stringify(response.body)).not.toContain(Buffer.alloc(32).toString('base64'))
  })

  it('devolve estado connected apenas com email verificado e status de revogação pendente', async () => {
    const fetchMock = vi.mocked(fetch)
    const token = await connectProfessional(fetchMock)
    const connected = await request(app).get(API_BASE).set('Authorization', `Bearer ${token}`)
    expect(connected.status).toBe(200)
    expect(connected.body.data).toMatchObject({
      connected: true,
      email: 'professional@example.test',
      emailVerified: true,
    })
    expect(JSON.stringify(connected.body)).not.toContain('google-sub-professional-1')
    expect(JSON.stringify(connected.body)).not.toContain('plain-refresh-token-test')

    await request(app).delete(API_BASE).set('Authorization', `Bearer ${token}`)
    const pending = await request(app).get(API_BASE).set('Authorization', `Bearer ${token}`)
    expect(pending.status).toBe(200)
    expect(pending.body.data).toEqual({
      connected: false,
      status: 'reconnection_required',
      availabilityEnabled: false,
    })
  })

  it('permite iniciar uma nova ligação enquanto existe uma revogação antiga pendente', async () => {
    const fetchMock = vi.mocked(fetch)
    const token = await connectProfessional(fetchMock)

    const revoke = await request(app).delete(API_BASE).set('Authorization', `Bearer ${token}`)
    expect(revoke.status).toBe(200)
    expect(revoke.body.data.revocationStatus).toBe('pending')

    const reconnect = await request(app)
      .post(`${API_BASE}/connect`)
      .set('Authorization', `Bearer ${token}`)
    expect(reconnect.status, JSON.stringify(reconnect.body)).toBe(200)
    expect(reconnect.body.data.authorizationUrl).toContain('code_challenge_method=S256')

    const connection = await ProfessionalCalendarConnectionModel.findOne({
      tenantSlug: TENANT,
      professionalId: PROFESSIONAL,
    }).lean()
    expect(connection?.status).toBe('connected')
    expect(connection?.revocationRequestedAt).toBeUndefined()
    expect(connection?.syncLeaseId).toBeUndefined()
  })

  it('trata 400 invalid_token na revogação como token já revogado', async () => {
    const fetchMock = vi.mocked(fetch)
    await connectProfessional(fetchMock)
    const connection = await ProfessionalCalendarConnectionModel.findOne({
      tenantSlug: TENANT,
      professionalId: PROFESSIONAL,
    }).lean()
    expect(connection).toBeTruthy()

    fetchMock.mockResolvedValueOnce(jsonResponse(400, { error: 'invalid_token' }))
    await expect(
      revokeProfessionalCalendarTokenAtGoogle({
        tenantSlug: TENANT,
        professionalId: PROFESSIONAL,
        encryptedRefreshToken: connection!.encryptedRefreshToken,
      }),
    ).resolves.toBeUndefined()
  })

  it('rejeita userinfo sem identity sub e não guarda tokens', async () => {
    const token = generateTokens(TENANT, 'knowledge_manager', {
      email: ADMIN_EMAIL,
      name: 'Manager',
    }).accessToken
    const start = await request(app)
      .post(`${API_BASE}/connect`)
      .set('Authorization', `Bearer ${token}`)
    const state = new URL(start.body.data.authorizationUrl as string).searchParams.get('state')
    const fetchMock = vi.mocked(fetch)
    fetchMock.mockImplementation(async (input: string | URL | Request) => {
      if (String(input).includes('/token')) {
        return jsonResponse(200, {
          access_token: 'plain-access-token-test',
          refresh_token: 'plain-refresh-token-test',
          expires_in: 3600,
          scope: 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.events.freebusy',
        })
      }
      if (String(input).includes('/userinfo')) {
        return jsonResponse(200, {
          email: 'professional@example.test',
          email_verified: true,
        })
      }
      throw new Error(`Unexpected Google request: ${String(input)}`)
    })

    const callback = await request(app)
      .get('/integrations/google-calendar/callback')
      .query({ code: 'oauth-code-test', state })
    expect(callback.status).toBe(303)
    expect(callback.headers.location).toContain('googleCalendar=error')
    expect(await ProfessionalCalendarConnectionModel.countDocuments({ tenantSlug: TENANT })).toBe(0)
    expect(callback.text).not.toContain('plain-access-token-test')
    expect(callback.text).not.toContain('plain-refresh-token-test')
  })

  it('liga conta profissional e cria evento minimalista após consulta active', async () => {
    const fetchMock = vi.mocked(fetch)
    await connectProfessional(fetchMock)
    const appointment = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-active',
      paciente: 'Alice Patient',
      telefone: '+351912345678',
      date: '2026-03-07',
      time: '09:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })

    await runSyncWorker()

    const stored = await AppointmentModel.findOne({
      _id: appointment._id,
      tenantSlug: TENANT,
    }).lean()
    expect(stored?.calendarSync).toMatchObject({
      status: 'synced',
      eventId: 'google-event-1',
    })
    const eventRequest = fetchMock.mock.calls.find(
      ([input, init]) => String(input).endsWith('/events') && init?.method === 'POST',
    )
    expect(eventRequest).toBeDefined()
    const eventBody = JSON.parse(String(eventRequest?.[1]?.body)) as {
      summary: string
      description?: string
      start: { dateTime: string; timeZone: string }
      end: { dateTime: string; timeZone: string }
    }
    expect(eventBody).toMatchObject({
      summary: 'Consulta',
      start: { dateTime: '2026-03-07T09:00:00.000Z', timeZone: 'Europe/Lisbon' },
      end: { dateTime: '2026-03-07T09:45:00.000Z', timeZone: 'Europe/Lisbon' },
    })
    expect(eventBody.description).toBeUndefined()
    expect(JSON.stringify(eventBody)).not.toContain('Alice Patient')
    expect(JSON.stringify(eventBody)).not.toContain('+351912345678')
    expect(fetchMock).toHaveBeenCalled()
  })

  it('continua os restantes tenants quando uma ligação falha ao carregar o catálogo', async () => {
    const fetchMock = vi.mocked(fetch)
    await connectProfessional(fetchMock)
    await OperationalCatalogModel.create({
      tenantSlug: OTHER_TENANT,
      units: [{ id: 'unit-1', name: 'Unidade', active: true, timezone: 'America/New_York' }],
      specialties: [],
      professionals: [
        {
          id: PROFESSIONAL,
          name: 'Professional',
          specialtyId: 'spec-1',
          unitIds: ['unit-1'],
          active: true,
        },
      ],
      services: [{ id: 'service-1', name: 'Consulta', active: true, durationMinutes: 45 }],
      offers: [],
      insuranceCoverages: [],
    })
    await ProfessionalCalendarConnectionModel.create({
      tenantSlug: OTHER_TENANT,
      professionalId: PROFESSIONAL,
      email: 'other-professional@example.test',
      emailVerified: true,
      scopes: [
        'https://www.googleapis.com/auth/calendar.events',
        'https://www.googleapis.com/auth/calendar.events.freebusy',
      ],
      encryptedRefreshToken: encryptCalendarSecret('other-refresh-token', {
        tenantSlug: OTHER_TENANT,
        professionalId: PROFESSIONAL,
        provider: 'google-calendar',
      }),
    })
    const otherAppointment = await AppointmentModel.create({
      tenantSlug: OTHER_TENANT,
      slotId: 'slot-other-tenant',
      paciente: 'Private Person',
      date: '2026-03-07',
      time: '09:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })

    const originalGetCatalog = operationalCatalogRepository.getOperationalCatalog
    const getCatalogSpy = vi
      .spyOn(operationalCatalogRepository, 'getOperationalCatalog')
      .mockImplementation(async (tenantSlug) => {
        if (tenantSlug === TENANT) throw new Error('test catalog failure')
        return originalGetCatalog(tenantSlug)
      })
    let loadedTenantSlugs: string[] = []
    try {
      await runSyncWorker()
    } finally {
      loadedTenantSlugs = getCatalogSpy.mock.calls.map(([tenantSlug]) => tenantSlug)
      getCatalogSpy.mockRestore()
    }

    expect(loadedTenantSlugs).toContain(TENANT)
    expect(loadedTenantSlugs).toContain(OTHER_TENANT)
    const storedAppointment = await AppointmentModel.findOne({
      _id: otherAppointment._id,
      tenantSlug: OTHER_TENANT,
    }).lean()
    expect(storedAppointment?.calendarSync).toMatchObject({ status: 'synced' })
  })

  it('preserva o fuso horário capturado mesmo após alteração do catálogo e reagendamento', async () => {
    const fetchMock = vi.mocked(fetch)
    await connectProfessional(fetchMock)
    const appointment = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-timezone-snapshot',
      paciente: 'Private Person',
      date: '2026-03-07',
      time: '09:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })
    await runSyncWorker()

    expect(
      await OperationalCatalogModel.updateOne(
        { tenantSlug: TENANT },
        { $set: { 'units.0.timezone': 'Europe/Lisbon' } },
      ),
    ).toMatchObject({ modifiedCount: 1 })
    const { rescheduleAppointment } =
      await import('../../src/repositories/appointment.repository')
    expect(
      await rescheduleAppointment(appointment._id.toString(), TENANT, {
        slotId: 'slot-timezone-snapshot-new',
        date: '2026-03-08',
        time: '11:00',
        professionalId: PROFESSIONAL,
      }),
    ).toBe(true)
    await runSyncWorker()

    const storedAppointment = await AppointmentModel.findOne({
      _id: appointment._id,
      tenantSlug: TENANT,
    }).lean()
    expect(storedAppointment?.calendarSync).toMatchObject({
      status: 'synced',
      timezone: 'Europe/Lisbon',
    })
    const updateCall = fetchMock.mock.calls.find(
      ([input, init]) => String(input).includes('/events/') && init?.method === 'PUT',
    )
    expect(updateCall).toBeDefined()
    const updatedEvent = JSON.parse(String(updateCall?.[1]?.body)) as {
      start: { timeZone: string }
      end: { timeZone: string }
    }
    expect(updatedEvent.start.timeZone).toBe('Europe/Lisbon')
    expect(updatedEvent.end.timeZone).toBe('Europe/Lisbon')
  })

  it('não inicia novos pedidos Google quando a ligação é revogada durante um lote', async () => {
    const fetchMock = vi.mocked(fetch)
    const token = await connectProfessional(fetchMock)
    const appointments = await AppointmentModel.create([
      {
        tenantSlug: TENANT,
        slotId: 'slot-revoke-during-batch-1',
        paciente: 'Private Person',
        date: '2026-03-07',
        time: '09:00',
        status: 'active',
        unitId: 'unit-1',
        professionalId: PROFESSIONAL,
        serviceId: 'service-1',
      },
      {
        tenantSlug: TENANT,
        slotId: 'slot-revoke-during-batch-2',
        paciente: 'Private Person',
        date: '2026-03-07',
        time: '10:00',
        status: 'active',
        unitId: 'unit-1',
        professionalId: PROFESSIONAL,
        serviceId: 'service-1',
      },
    ])
    const originalImplementation = fetchMock.getMockImplementation()
    let revokedDuringRequest = false
    let revokePromise: Promise<number> | undefined
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (
        !revokedDuringRequest &&
        String(input).endsWith('/events') &&
        init?.method === 'POST'
      ) {
        revokedDuringRequest = true
        revokePromise = request(app)
          .delete(API_BASE)
          .set('Authorization', `Bearer ${token}`)
          .then((response) => response.status)
      }
      if (!originalImplementation) throw new Error('Google mock implementation missing')
      return originalImplementation(input, init)
    })

    await runSyncWorker()

    expect(revokedDuringRequest).toBe(true)
    expect(await revokePromise).toBe(200)
    expect(
      fetchMock.mock.calls.filter(
        ([input, init]) => String(input).endsWith('/events') && init?.method === 'POST',
      ),
    ).toHaveLength(1)
    const storedAppointments = await AppointmentModel.find({
      _id: { $in: appointments.map(({ _id }) => _id) },
      tenantSlug: TENANT,
    }).lean()
    expect(storedAppointments).toHaveLength(2)
    expect(storedAppointments.every(({ calendarSync }) => calendarSync?.status === 'disconnected'))
      .toBe(true)
  })

  it('aborta o evento se a revogação for pedida durante a renovação do token', async () => {
    const fetchMock = vi.mocked(fetch)
    const token = await connectProfessional(fetchMock)
    const appointment = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-revoke-during-token-refresh',
      paciente: 'Private Person',
      date: '2026-03-07',
      time: '09:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })
    const originalImplementation = fetchMock.getMockImplementation()
    let revokedDuringRefresh = false
    let revokePromise: Promise<number> | undefined
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/token')) {
        const tokenRequest = new URLSearchParams(String(init?.body))
        if (tokenRequest.get('grant_type') === 'refresh_token' && !revokedDuringRefresh) {
          revokedDuringRefresh = true
          revokePromise = request(app)
            .delete(API_BASE)
            .set('Authorization', `Bearer ${token}`)
            .then((response) => response.status)
          let revocationRequested = false
          for (let attempt = 0; attempt < 100; attempt += 1) {
            const connection = await ProfessionalCalendarConnectionModel.findOne({
              tenantSlug: TENANT,
              professionalId: PROFESSIONAL,
            })
              .select('revocationRequestedAt')
              .lean()
            if (connection?.revocationRequestedAt) {
              revocationRequested = true
              break
            }
            await new Promise((resolve) => setTimeout(resolve, 5))
          }
          if (!revocationRequested) throw new Error('Revocation request was not registered')
        }
      }
      if (!originalImplementation) throw new Error('Google mock implementation missing')
      return originalImplementation(input, init)
    })

    await runSyncWorker()

    expect(revokedDuringRefresh).toBe(true)
    expect(await revokePromise).toBe(200)
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/events'))).toBe(false)
    const storedAppointment = await AppointmentModel.findOne({
      _id: appointment._id,
      tenantSlug: TENANT,
    }).lean()
    expect(storedAppointment?.calendarSync?.status).toBe('disconnected')
  })

  it('recoloca a consulta na fila se outro worker mantiver o lease da ligação', async () => {
    const fetchMock = vi.mocked(fetch)
    await connectProfessional(fetchMock)
    const appointment = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-calendar-lease-contention',
      paciente: 'Private Person',
      date: '2026-03-07',
      time: '09:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })
    const repository = await import('../../src/repositories/professional-calendar.repository')
    const leaseId = 'another-worker-lease'
    const leaseStartedAt = new Date()
    expect(
      await repository.acquireProfessionalCalendarSyncLease({
        tenantSlug: TENANT,
        professionalId: PROFESSIONAL,
        leaseId,
        now: leaseStartedAt,
        leaseUntil: new Date(leaseStartedAt.getTime() + 30_000),
      }),
    ).toBe(true)

    await runSyncWorker()

    const deferredAppointment = await AppointmentModel.findOne({
      _id: appointment._id,
      tenantSlug: TENANT,
    }).lean()
    expect(deferredAppointment?.calendarSync).toMatchObject({
      status: 'pending',
      attempts: 0,
    })
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/events'))).toBe(false)

    await repository.releaseProfessionalCalendarSyncLease({
      tenantSlug: TENANT,
      professionalId: PROFESSIONAL,
      leaseId,
      now: new Date(),
    })
    await runSyncWorker()

    const synchronizedAppointment = await AppointmentModel.findOne({
      _id: appointment._id,
      tenantSlug: TENANT,
    }).lean()
    expect(synchronizedAppointment?.calendarSync).toMatchObject({ status: 'synced' })
  })

  it('inclui detalhes do paciente apenas quando o tenant activa a opção explicitamente', async () => {
    const fetchMock = vi.mocked(fetch)
    await connectProfessional(fetchMock)
    mockLoadTenantConfigs.mockResolvedValue([
      {
        ...makeTenant(TENANT),
        googleCalendar: { includePatientDetailsInDescription: true },
      },
      makeTenant(OTHER_TENANT),
    ])
    await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-details-opt-in',
      paciente: 'Alice Patient',
      telefone: '+351912345678',
      date: '2026-03-07',
      time: '09:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })

    await runSyncWorker()

    const eventRequest = fetchMock.mock.calls.find(
      ([input, init]) => String(input).endsWith('/events') && init?.method === 'POST',
    )
    expect(eventRequest).toBeDefined()
    const eventBody = JSON.parse(String(eventRequest?.[1]?.body)) as {
      summary: string
      description?: string
    }
    expect(eventBody.summary).toBe('Consulta')
    expect(eventBody.description).toContain('Alice Patient')
    expect(eventBody.description).toContain('+351912345678')
  })

  it('usa duração predefinida de 30 minutos quando o catálogo não define serviço', async () => {
    const fetchMock = vi.mocked(fetch)
    await connectProfessional(fetchMock)
    await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-default-duration',
      paciente: 'Private Person',
      date: '2026-03-07',
      time: '09:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'missing-service',
    })

    await runSyncWorker()

    const eventCall = fetchMock.mock.calls.find(
      ([input, init]) => String(input).endsWith('/events') && init?.method === 'POST',
    )
    expect(eventCall).toBeDefined()
    const eventBody = JSON.parse(String(eventCall?.[1]?.body)) as {
      start: { dateTime: string }
      end: { dateTime: string }
    }
    expect(Date.parse(eventBody.end.dateTime) - Date.parse(eventBody.start.dateTime)).toBe(
      30 * 60 * 1000,
    )
  })

  it('mantém eventos inalterados para outcomes attended e no_show', async () => {
    const fetchMock = vi.mocked(fetch)
    await connectProfessional(fetchMock)
    const attended = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-attended',
      paciente: 'Private Person',
      date: '2026-03-07',
      time: '09:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })
    const noShow = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-no-show',
      paciente: 'Private Person',
      date: '2026-03-07',
      time: '10:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })
    await runSyncWorker()
    const eventCallsBefore = fetchMock.mock.calls.filter(([input]) =>
      String(input).includes('/events'),
    ).length

    const { updateAppointmentStatus } =
      await import('../../src/repositories/appointment.repository')
    expect(await updateAppointmentStatus(attended._id.toString(), TENANT, 'attended')).toBe(true)
    expect(await updateAppointmentStatus(noShow._id.toString(), TENANT, 'no_show')).toBe(true)
    await runSyncWorker()

    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/events')).length).toBe(
      eventCallsBefore,
    )
    const [attendedStored, noShowStored] = await Promise.all([
      AppointmentModel.findOne({ _id: attended._id, tenantSlug: TENANT }).lean(),
      AppointmentModel.findOne({ _id: noShow._id, tenantSlug: TENANT }).lean(),
    ])
    expect(attendedStored?.calendarSync).toMatchObject({
      status: 'synced',
      eventId: 'google-event-1',
    })
    expect(noShowStored?.calendarSync).toMatchObject({
      status: 'synced',
      eventId: 'google-event-1',
    })
  })

  it('actualiza eventos ao reagendar e só remove quando há cancelamento', async () => {
    const fetchMock = vi.mocked(fetch)
    await connectProfessional(fetchMock)
    mockLoadTenantConfigs.mockResolvedValue([
      {
        ...makeTenant(TENANT),
        googleCalendar: {
          includeClinicNameInTitle: true,
          includeSpecialtyInTitle: true,
          includePatientNameInTitle: true,
        },
      },
      makeTenant(OTHER_TENANT),
    ])
    const appointment = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-reschedule',
      paciente: 'Private Person',
      date: '2026-03-07',
      time: '09:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
      offerSnapshot: {
        unitName: 'Unidade',
        specialtyName: 'Cardiologia',
        professionalName: 'Professional',
        serviceName: 'Consulta de avaliação',
        eligibilityRequired: false,
      },
    })
    await runSyncWorker()
    const createBody = JSON.parse(
      String(
        fetchMock.mock.calls.find(
          ([input, init]) => String(input).endsWith('/events') && init?.method === 'POST',
        )?.[1]?.body,
      ),
    ) as { summary: string }
    expect(createBody.summary).toBe('Consulta — Unidade — Cardiologia — Private Person')

    const { rescheduleAppointment, cancelAppointment } =
      await import('../../src/repositories/appointment.repository')
    expect(
      await rescheduleAppointment(appointment._id.toString(), TENANT, {
        slotId: 'slot-reschedule-new',
        date: '2026-03-08',
        time: '11:00',
        professionalId: PROFESSIONAL,
      }),
    ).toBe(true)
    await runSyncWorker()
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) => String(input).includes('/events/') && init?.method === 'PUT',
      ),
    ).toBe(true)
    const updateBody = JSON.parse(
      String(
        fetchMock.mock.calls.find(
          ([input, init]) => String(input).includes('/events/') && init?.method === 'PUT',
        )?.[1]?.body,
      ),
    ) as { summary: string }
    expect(updateBody.summary).toBe('Consulta — Unidade — Cardiologia — Private Person')

    expect(await cancelAppointment(appointment._id.toString(), TENANT)).not.toBeNull()
    await runSyncWorker()
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) => String(input).includes('/events/') && init?.method === 'DELETE',
      ),
    ).toBe(true)
    const cancelled = await AppointmentModel.findOne({
      _id: appointment._id,
      tenantSlug: TENANT,
    }).lean()
    expect(cancelled?.status).toBe('cancelled')
    expect(cancelled?.calendarSync?.status).toBe('not_required')
  })

  it('move evento entre calendários quando o reagendamento muda de profissional', async () => {
    const fetchMock = vi.mocked(fetch)
    await ProfessionalCalendarConnectionModel.create({
      tenantSlug: TENANT,
      professionalId: NEXT_PROFESSIONAL,
      email: 'next-professional@example.test',
      emailVerified: true,
      scopes: [
        'https://www.googleapis.com/auth/calendar.events',
        'https://www.googleapis.com/auth/calendar.events.freebusy',
      ],
      encryptedRefreshToken: encryptCalendarSecret('second-refresh-token', {
        tenantSlug: TENANT,
        professionalId: NEXT_PROFESSIONAL,
        provider: 'google-calendar',
      }),
    })
    await connectProfessional(fetchMock)
    const appointment = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-professional-move',
      paciente: 'Private Person',
      date: '2026-03-07',
      time: '09:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })
    await runSyncWorker()

    const { rescheduleAppointment } = await import('../../src/repositories/appointment.repository')
    expect(
      await rescheduleAppointment(appointment._id.toString(), TENANT, {
        slotId: 'slot-professional-move-new',
        date: '2026-03-08',
        time: '11:00',
        professionalId: NEXT_PROFESSIONAL,
      }),
    ).toBe(true)
    await runSyncWorker()
    await runSyncWorker()

    expect(
      fetchMock.mock.calls.some(
        ([input, init]) => String(input).includes('/events/') && init?.method === 'DELETE',
      ),
    ).toBe(true)
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) => String(input).endsWith('/events') && init?.method === 'POST',
      ),
    ).toBe(true)
    const moved = await AppointmentModel.findOne({
      _id: appointment._id,
      tenantSlug: TENANT,
    }).lean()
    expect(moved?.professionalId).toBe(NEXT_PROFESSIONAL)
    expect(moved?.calendarSync).toMatchObject({
      status: 'synced',
      eventId: 'google-event-1',
    })
    expect(moved?.calendarSync?.previousProfessionalId).toBeUndefined()
  })

  it('mantém pending_payment fora da fila de sincronização', async () => {
    const fetchMock = vi.mocked(fetch)
    await connectProfessional(fetchMock)
    const appointment = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-payment',
      paciente: 'Patient',
      date: '2026-03-10',
      time: '09:30',
      status: 'pending_payment',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })

    await runSyncWorker()

    const stored = await AppointmentModel.findOne({
      _id: appointment._id,
      tenantSlug: TENANT,
    }).lean()
    expect(stored?.calendarSync).toBeUndefined()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/events'))).toBe(false)
  })

  it('não revela nem altera a ligação de outro tenant', async () => {
    const token = generateTokens(TENANT, 'knowledge_manager', { email: ADMIN_EMAIL }).accessToken
    await ProfessionalCalendarConnectionModel.create({
      tenantSlug: OTHER_TENANT,
      professionalId: PROFESSIONAL,
      email: 'other-professional@example.test',
      emailVerified: true,
      encryptedRefreshToken: {
        version: 'v1',
        keyId: 'test-key-v1',
        nonce: Buffer.alloc(12).toString('base64'),
        tag: Buffer.alloc(16).toString('base64'),
        ciphertext: Buffer.alloc(32).toString('base64'),
      },
    })

    const response = await request(app)
      .get(`/admin/${TENANT}/calendar/professionals/${PROFESSIONAL}`)
      .set('Authorization', `Bearer ${token}`)
    expect(response.status).toBe(404)
    expect(response.body.data).toBeNull()
    expect(
      await ProfessionalCalendarConnectionModel.countDocuments({ tenantSlug: OTHER_TENANT }),
    ).toBe(1)
    const revoke = await request(app)
      .delete(`/admin/${TENANT}/calendar/professionals/${PROFESSIONAL}`)
      .set('Authorization', `Bearer ${token}`)
    expect(revoke.status).toBe(404)
    expect(
      await ProfessionalCalendarConnectionModel.countDocuments({ tenantSlug: OTHER_TENANT }),
    ).toBe(1)
  })

  it('cifra segredos com nonce novo e associa ciphertext ao tenant, profissional e provider', () => {
    const context = {
      tenantSlug: TENANT,
      professionalId: PROFESSIONAL,
      provider: 'google-calendar' as const,
    }
    const first = encryptCalendarSecret('sensitive-refresh-token', context)
    const second = encryptCalendarSecret('sensitive-refresh-token', context)
    expect(first).toMatchObject({ version: 'v1', keyId: 'test-key-v1' })
    expect(first.nonce).not.toBe(second.nonce)
    expect(decryptCalendarSecret(first, context)).toBe('sensitive-refresh-token')
    expect(() =>
      decryptCalendarSecret(first, {
        ...context,
        tenantSlug: OTHER_TENANT,
      }),
    ).toThrow()
    expect(() =>
      decryptCalendarSecret(first, {
        ...context,
        professionalId: NEXT_PROFESSIONAL,
      }),
    ).toThrow()
    expect(() =>
      decryptCalendarSecret(first, {
        ...context,
        provider: 'other-provider',
      }),
    ).toThrow()
  })

  it('renova access token usando refresh token cifrado e persiste uma rotação de token', async () => {
    const fetchMock = vi.mocked(fetch)
    await connectProfessional(fetchMock)
    const connection = await ProfessionalCalendarConnectionModel.findOne({
      tenantSlug: TENANT,
      professionalId: PROFESSIONAL,
    }).lean()
    expect(connection).not.toBeNull()
    const rotatedRefreshToken = 'rotated-refresh-token-test'
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/token')) {
        const tokenRequest = new URLSearchParams(String(init?.body))
        expect(tokenRequest.get('grant_type')).toBe('refresh_token')
        expect(tokenRequest.get('refresh_token')).toBe('plain-refresh-token-test')
        return jsonResponse(200, {
          access_token: 'refreshed-access-token-test',
          refresh_token: rotatedRefreshToken,
          expires_in: 3600,
          scope: 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.events.freebusy',
        })
      }
      throw new Error(`Unexpected Google request: ${String(input)}`)
    })

    const { refreshProfessionalCalendarAccessToken } =
      await import('../../src/services/google-calendar.service')
    const accessToken = await refreshProfessionalCalendarAccessToken(connection!)
    const updated = await ProfessionalCalendarConnectionModel.findOne({
      tenantSlug: TENANT,
      professionalId: PROFESSIONAL,
    }).lean()

    expect(accessToken).toBe('refreshed-access-token-test')
    expect(decryptCalendarSecret(updated!.encryptedRefreshToken, {
      tenantSlug: TENANT,
      professionalId: PROFESSIONAL,
      provider: 'google-calendar',
    })).toBe(rotatedRefreshToken)
    expect(JSON.stringify(updated)).not.toContain(rotatedRefreshToken)
  })

  it('rejeita ligação quando tenant não tem timezone IANA', async () => {
    mockGetTenant.mockImplementation(async (slug: string) =>
      ok({ ...makeTenant(slug), timezone: undefined }),
    )
    const token = generateTokens(TENANT, 'knowledge_manager', { email: ADMIN_EMAIL }).accessToken
    const response = await request(app)
      .post(`${API_BASE}/connect`)
      .set('Authorization', `Bearer ${token}`)
    expect(response.status).toBe(422)
    expect(response.body.error.code).toBe('INVALID_TENANT_TIMEZONE')
  })

  it('limita retries e revoga localmente antes de tentar revogação Google', async () => {
    const fetchMock = vi.mocked(fetch)
    const token = await connectProfessional(fetchMock)
    const appointment = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-retry',
      paciente: 'Private Person',
      date: '2026-03-10',
      time: '10:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })
    const originalImplementation = fetchMock.getMockImplementation()
    let failFirstEvent = true
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (failFirstEvent && String(input).includes('/events') && init?.method === 'POST') {
        failFirstEvent = false
        return jsonResponse(503, { error: 'temporary' })
      }
      if (!originalImplementation) throw new Error('Google mock implementation missing')
      return originalImplementation(input, init)
    })
    await runSyncWorker()
    await appointment.updateOne({ $set: { 'calendarSync.nextAttemptAt': new Date(0) } })
    await runSyncWorker()
    const retriedAppointment = await AppointmentModel.findOne({
      _id: appointment._id,
      tenantSlug: TENANT,
    }).lean()
    expect(retriedAppointment?.calendarSync).toMatchObject({
      status: 'synced',
      eventId: 'google-event-1',
      attempts: 2,
    })

    const revoke = await request(app).delete(API_BASE).set('Authorization', `Bearer ${token}`)
    expect(revoke.status).toBe(200)
    expect(revoke.body.data).toMatchObject({ revoked: true })
    expect(revoke.body.data.revocationStatus).toBe('pending')
    expect(await ProfessionalCalendarConnectionModel.countDocuments({ tenantSlug: TENANT })).toBe(1)
    await runSyncWorker()
    expect(await ProfessionalCalendarConnectionModel.countDocuments({ tenantSlug: TENANT })).toBe(0)
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) => String(input).includes('/events/') && init?.method === 'DELETE',
      ),
    ).toBe(false)

    const furtherAppointment = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-after-revoke',
      paciente: 'Private Person',
      date: '2026-03-11',
      time: '10:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })
    const eventCallsBefore = fetchMock.mock.calls.filter(([input]) =>
      String(input).includes('/events'),
    ).length
    await runSyncWorker()
    const unsyncedAfterRevoke = await AppointmentModel.findOne({
      _id: furtherAppointment._id,
      tenantSlug: TENANT,
    })
      .select('calendarSync')
      .lean()
    expect(unsyncedAfterRevoke?.calendarSync).toBeUndefined()
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/events')).length).toBe(
      eventCallsBefore,
    )
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/revoke'))).toBe(true)
  })

  it('repete revogação remota com backoff e remove a ligação após confirmação', async () => {
    const fetchMock = vi.mocked(fetch)
    const token = await connectProfessional(fetchMock)
    const originalImplementation = fetchMock.getMockImplementation()
    let failedFirstRevoke = false
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/revoke') && !failedFirstRevoke) {
        failedFirstRevoke = true
        return jsonResponse(503, { error: 'temporary' })
      }
      if (!originalImplementation) throw new Error('Google mock implementation missing')
      return originalImplementation(input, init)
    })

    const revoke = await request(app).delete(API_BASE).set('Authorization', `Bearer ${token}`)
    expect(revoke.status).toBe(200)
    await runSyncWorker()
    const pending = await ProfessionalCalendarConnectionModel.findOne({
      tenantSlug: TENANT,
      professionalId: PROFESSIONAL,
    }).lean()
    expect(pending).toMatchObject({
      status: 'revocation_pending',
      revocationAttempts: 1,
    })

    await ProfessionalCalendarConnectionModel.updateOne(
      { tenantSlug: TENANT, professionalId: PROFESSIONAL },
      { $set: { revocationNextAttemptAt: new Date(0) } },
    )
    await runSyncWorker()
    expect(
      await ProfessionalCalendarConnectionModel.countDocuments({
        tenantSlug: TENANT,
        professionalId: PROFESSIONAL,
      }),
    ).toBe(0)
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/revoke')).length).toBe(
      2,
    )
  })

  it('interrompe a sincronização após o limite de cinco tentativas', async () => {
    const fetchMock = vi.mocked(fetch)
    await connectProfessional(fetchMock)
    const originalImplementation = fetchMock.getMockImplementation()
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/events') && init?.method === 'POST') {
        return jsonResponse(503, { error: 'temporary' })
      }
      if (!originalImplementation) throw new Error('Google mock implementation missing')
      return originalImplementation(input, init)
    })
    const appointment = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-retry-limit',
      paciente: 'Private Person',
      date: '2026-03-07',
      time: '12:00',
      status: 'active',
      unitId: 'unit-1',
      professionalId: PROFESSIONAL,
      serviceId: 'service-1',
    })

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await runSyncWorker()
      await AppointmentModel.updateOne(
        { _id: appointment._id, tenantSlug: TENANT },
        { $set: { 'calendarSync.nextAttemptAt': new Date(0) } },
      )
    }
    const failed = await AppointmentModel.findOne({
      _id: appointment._id,
      tenantSlug: TENANT,
    }).lean()
    expect(failed?.calendarSync).toMatchObject({ status: 'failed', attempts: 5 })
    const callsAtLimit = fetchMock.mock.calls.filter(
      ([input, init]) => String(input).includes('/events') && init?.method === 'POST',
    ).length
    await runSyncWorker()
    expect(
      fetchMock.mock.calls.filter(
        ([input, init]) => String(input).includes('/events') && init?.method === 'POST',
      ).length,
    ).toBe(callsAtLimit)
  })
})
