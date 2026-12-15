import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import { WaitlistModel } from '../src/models/waitlist.model'
import type { TenantConfig } from '../../shared/types'

// ── Mock tenant.service (needed for RBAC tests with secretHash) ───────────────
const mockGetTenant = vi.hoisted(() => vi.fn())
const mockGetActiveOfferBySelection = vi.hoisted(() => vi.fn())
const mockIsOtpVerified = vi.hoisted(() => vi.fn())
vi.mock('../src/services/tenant.service', () => ({
  getTenant: mockGetTenant,
  evictTenantCache: vi.fn(),
}))

vi.mock('../src/services/operational-catalog.service', () => ({
  getActiveOfferBySelection: mockGetActiveOfferBySelection,
}))

vi.mock('../src/services/otp.service', () => ({
  isOtpVerified: mockIsOtpVerified,
}))

// Mock OpenAI to avoid real API calls — waitlist routes don't use it but the app imports it
vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: vi.fn() },
    chat: { completions: { create: vi.fn() } },
  })),
}))

import { createApp } from '../src/app'
import { generateTokens } from '../src/services/auth.service'
import { ok } from '../src/core/result'

const app = createApp()
const TENANT = 'clinica-demo'
const OTHER_TENANT = 'other-tenant'

const validOfferSelection = {
  unitId: 'uc',
  specialtyId: 'dermatology',
  professionalId: 'miguel-azevedo',
  serviceId: 'first-consultation',
}

/** Minimal public tenant config (no secretHash → authenticate grants super_admin in test mode) */
function makePublicConfig(slug = TENANT): TenantConfig {
  return {
    slug,
    persona: { name: 'Bot', systemPrompt: 'test' },
    llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
    rag: { topK: 5, namespace: slug },
    ui: { logo: '/l.svg', primaryColor: '#000', placeholder: '?', displayName: 'Bot' },
  }
}

/** Secured tenant config WITH secretHash → authenticate enforces JWT */
function makeSecuredConfig(slug: string): TenantConfig {
  return {
    ...makePublicConfig(slug),
    slug,
    secretHash: '$2b$04$securehashforrbactest000000000000000000000',
  }
}

beforeEach(async () => {
  await WaitlistModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT, 'secured-waitlist-rbac'] } })
  mockGetTenant.mockReset()
  mockGetActiveOfferBySelection.mockReset()
  mockGetActiveOfferBySelection.mockResolvedValue({ id: 'uc-dermatology-miguel-first' })
  mockIsOtpVerified.mockReset()
  mockIsOtpVerified.mockResolvedValue(true)
  // Default: clinica-demo without secretHash → existing tests work unchanged
  mockGetTenant.mockResolvedValue(ok(makePublicConfig()))
})

describe('POST /waitlist/:tenant', () => {
  it('creates an entry and returns 201 with id and status', async () => {
    const res = await request(app)
      .post(`/waitlist/${TENANT}`)
      .send({ paciente: 'Ana Costa', telefone: '+351912000001', sessionId: 'verified-ana', ...validOfferSelection })

    expect(res.status).toBe(201)
    expect(typeof res.body.id).toBe('string')
    expect(res.body.paciente).toBe('Ana Costa')
    expect(res.body.status).toBe('waiting')
  })

  it('accepts an optional dataPref field', async () => {
    const res = await request(app)
      .post(`/waitlist/${TENANT}`)
      .send({ paciente: 'Pedro Alves', telefone: '+351912000002', sessionId: 'verified-pedro', dataPref: '2026-07-10', ...validOfferSelection })

    expect(res.status).toBe(201)
    expect(res.body.id).toBeTruthy()
  })

  it('returns 400 when paciente is missing', async () => {
    const res = await request(app)
      .post(`/waitlist/${TENANT}`)
      .send({ telefone: '+351912000001', ...validOfferSelection })

    expect(res.status).toBe(400)
  })

  it('returns 400 when telefone is missing', async () => {
    const res = await request(app)
      .post(`/waitlist/${TENANT}`)
      .send({ paciente: 'Ana Costa', ...validOfferSelection })

    expect(res.status).toBe(400)
  })

  it('returns 400 when body is empty', async () => {
    const res = await request(app)
      .post(`/waitlist/${TENANT}`)
      .send({})

    expect(res.status).toBe(400)
  })

  it('returns 422 when the canonical selection has no active offer', async () => {
    mockGetActiveOfferBySelection.mockResolvedValueOnce(null)
    const res = await request(app)
      .post(`/waitlist/${TENANT}`)
      .send({ paciente: 'Oferta Inválida', telefone: '+351912000001', sessionId: 'verified-offer', ...validOfferSelection })

    expect(res.status).toBe(422)
    expect(res.body.error.code).toBe('INVALID_OFFER')
  })

  it('rejects a public waitlist entry without a verified phone identity', async () => {
    mockIsOtpVerified.mockResolvedValueOnce(false)

    const res = await request(app)
      .post(`/waitlist/${TENANT}`)
      .send({ paciente: 'Sem OTP', telefone: '+351912000001', sessionId: 'unverified', ...validOfferSelection })

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('PHONE_NOT_VERIFIED')
  })

  it('rejects a phone different from the identity verified for the session', async () => {
    mockIsOtpVerified.mockImplementation(async (tenantSlug: string, sessionId: string, telefone: string) =>
      tenantSlug === TENANT && sessionId === 'verified-session' && telefone === '+351912000001')

    const res = await request(app)
      .post(`/waitlist/${TENANT}`)
      .send({ paciente: 'Telefone Divergente', telefone: '+351912000002', sessionId: 'verified-session', ...validOfferSelection })

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('PHONE_NOT_VERIFIED')
  })
})

describe('GET /waitlist/:tenant', () => {
  it('returns an empty list when the queue is empty', async () => {
    const res = await request(app).get(`/waitlist/${TENANT}`)
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(0)
    expect(res.body.entries).toEqual([])
  })

  it('returns all entries with total count', async () => {
    await request(app).post(`/waitlist/${TENANT}`).send({ paciente: 'Ana', telefone: '+1', sessionId: 'verified-ana', ...validOfferSelection })
    await request(app).post(`/waitlist/${TENANT}`).send({ paciente: 'Pedro', telefone: '+2', sessionId: 'verified-pedro', ...validOfferSelection })

    const res = await request(app).get(`/waitlist/${TENANT}`)
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(2)
    expect(res.body.entries).toHaveLength(2)
  })

  it('does not cross tenant boundaries', async () => {
    await request(app).post(`/waitlist/${OTHER_TENANT}`).send({ paciente: 'X', telefone: '+1', sessionId: 'verified-other', ...validOfferSelection })

    const res = await request(app).get(`/waitlist/${TENANT}`)
    expect(res.body.total).toBe(0)
  })

  it('expõe humanFollowUpRequired sem criar um campo paralelo na resposta da API', async () => {
    await WaitlistModel.create({
      tenantSlug: TENANT,
      paciente: 'Acompanhamento',
      telefone: '+351912000003',
      status: 'cancelled',
      humanFollowUpRequired: true,
    })

    const res = await request(app).get(`/waitlist/${TENANT}`)

    expect(res.status).toBe(200)
    expect(res.body.entries[0]).toHaveProperty('humanFollowUpRequired', true)
    expect(res.body.entries[0]).not.toHaveProperty('requires_human_followup')
  })
})

// SEC-008: GET /waitlist/:tenant requires knowledge_manager role
describe('GET /waitlist/:tenant — RBAC enforcement (SEC-008)', () => {
  const SECURED = 'secured-waitlist-rbac'

  beforeEach(() => {
    // Override default mock: this tenant has a secretHash → JWT auth is enforced
    mockGetTenant.mockReset()
    mockGetTenant.mockResolvedValue(ok(makeSecuredConfig(SECURED)))
  })

  it('returns 401 when Authorization header is missing', async () => {
    const res = await request(app).get(`/waitlist/${SECURED}`)

    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('UNAUTHORIZED')
  })

  it('returns 403 when authenticated as tenant_editor (insufficient role)', async () => {
    const { accessToken } = generateTokens(SECURED, 'tenant_editor')

    const res = await request(app)
      .get(`/waitlist/${SECURED}`)
      .set('Authorization', `Bearer ${accessToken}`)

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('FORBIDDEN')
  })

  it('returns 200 when authenticated as knowledge_manager', async () => {
    const { accessToken } = generateTokens(SECURED, 'knowledge_manager')

    const res = await request(app)
      .get(`/waitlist/${SECURED}`)
      .set('Authorization', `Bearer ${accessToken}`)

    expect(res.status).toBe(200)
    expect(res.body.total).toBe(0)
    expect(Array.isArray(res.body.entries)).toBe(true)
  })

  it('returns 200 when authenticated as super_admin', async () => {
    const { accessToken } = generateTokens(SECURED, 'super_admin')

    const res = await request(app)
      .get(`/waitlist/${SECURED}`)
      .set('Authorization', `Bearer ${accessToken}`)

    expect(res.status).toBe(200)
  })
})
