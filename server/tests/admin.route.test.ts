/**
 * Admin route tests — covers the routes that were at 52.9% coverage.
 * Uses a public tenant (no secretHash) so authenticate grants super_admin,
 * which satisfies requireRole('knowledge_manager').
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import { AppointmentModel } from '../src/models/appointment.model'
import { FeedbackModel } from '../src/models/feedback.model'
import { WaitlistModel } from '../src/models/waitlist.model'
import { SessionModel } from '../src/models/session.model'
import { ReturnGrantModel } from '../src/models/return-grant.model'
import { UserModel } from '../src/models/user.model'
import { AuditLogModel } from '../src/models/audit-log.model'
import { OperationalCatalogModel } from '../src/models/operational-catalog.model'
import { ProfessionalAbsenceModel } from '../src/models/professional-absence.model'

const mockGetTenant = vi.hoisted(() => vi.fn())
const mockSendWaitlistOfferSms = vi.hoisted(() => vi.fn())
vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: vi.fn() },
    chat: { completions: { create: vi.fn() } },
  })),
}))
vi.mock('../src/services/tenant.service', () => ({ getTenant: mockGetTenant, evictTenantCache: vi.fn() }))
vi.mock('../src/services/notification.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/notification.service')>()
  return { ...actual, sendWaitlistOfferSms: mockSendWaitlistOfferSms }
})

import { createApp } from '../src/app'
import { ok } from '../src/core/result'
import { generateTokens } from '../src/services/auth.service'
import type { TenantConfig } from '../../shared/types'

const app = createApp()
const TENANT = 'admin-route-test'

function makePublicTenant(): TenantConfig {
  return {
    slug: TENANT,
    persona: { name: 'Bot', systemPrompt: 'test' },
    llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
    rag: { topK: 5, namespace: TENANT },
    ui: { logo: '/l.svg', primaryColor: '#000', placeholder: '?', displayName: 'Bot' },
    // No secretHash → super_admin → passes knowledge_manager check
  }
}

beforeEach(async () => {
  await Promise.all([
    AppointmentModel.deleteMany({ tenantSlug: TENANT }),
    FeedbackModel.deleteMany({ tenantSlug: TENANT }),
    WaitlistModel.deleteMany({ tenantSlug: TENANT }),
    SessionModel.deleteMany({ tenantSlug: TENANT }),
    ReturnGrantModel.deleteMany({ tenantSlug: TENANT }),
    UserModel.deleteMany({ tenantSlug: { $in: [TENANT, 'secured-users-rbac', 'secured-audit-log-rbac'] } }),
    AuditLogModel.deleteMany({ tenant: { $in: [TENANT, 'secured-audit-log-rbac'] } }),
    OperationalCatalogModel.deleteMany({ tenantSlug: { $in: [TENANT, 'secured-absences-rbac'] } }),
    ProfessionalAbsenceModel.deleteMany({ tenantSlug: { $in: [TENANT, 'secured-absences-rbac'] } }),
  ])
  mockGetTenant.mockReset()
  mockGetTenant.mockResolvedValue(ok(makePublicTenant()))
  mockSendWaitlistOfferSms.mockReset().mockResolvedValue(true)
})

// ─── GET /admin/:tenant/appointments ─────────────────────────────────────────

describe('GET /admin/:tenant/appointments', () => {
  it('returns empty list when no appointments exist', async () => {
    const res = await request(app).get(`/admin/${TENANT}/appointments`)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ tenant: TENANT, total: 0, appointments: [] })
  })

  it('returns appointments for the tenant', async () => {
    await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-01',
      paciente: 'Alice',
      date: '2026-07-10',
      time: '09:00',
      status: 'active',
    })

    const res = await request(app).get(`/admin/${TENANT}/appointments`)
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.appointments[0].paciente).toBe('Alice')
  })

  it('filters by status', async () => {
    await AppointmentModel.insertMany([
      { tenantSlug: TENANT, slotId: 's1', paciente: 'A', date: '2026-07-10', time: '09:00', status: 'active' },
      { tenantSlug: TENANT, slotId: 's2', paciente: 'B', date: '2026-07-10', time: '10:00', status: 'attended' },
    ])

    const res = await request(app)
      .get(`/admin/${TENANT}/appointments`)
      .query({ status: 'active' })

    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.appointments[0].paciente).toBe('A')
  })

  it('returns 400 for invalid status value', async () => {
    const res = await request(app)
      .get(`/admin/${TENANT}/appointments`)
      .query({ status: 'invalid_status' })

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })

  it('does not return appointments from other tenants', async () => {
    await AppointmentModel.create({
      tenantSlug: 'other-tenant',
      slotId: 'slot-x',
      paciente: 'Outsider',
      date: '2026-07-10',
      time: '09:00',
      status: 'active',
    })

    const res = await request(app).get(`/admin/${TENANT}/appointments`)
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(0)
  })
})

// ─── PATCH /admin/:tenant/appointments/:id/status ────────────────────────────

describe('PATCH /admin/:tenant/appointments/:id/status', () => {
  it('updates status from active to attended', async () => {
    const doc = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-patch',
      paciente: 'Bob',
      telefone: '+351912000000',
      date: '2026-07-11',
      time: '09:00',
      status: 'active',
      professionalId: 'prof-a',
      specialtyId: 'spec-a',
      offerSnapshot: {
        unitName: 'Unidade', specialtyName: 'Especialidade', professionalName: 'Profissional', serviceName: 'Origem',
        eligibilityRequired: false, returnEligibilityRole: 'qualifying_origin',
      },
    })

    const res = await request(app)
      .patch(`/admin/${TENANT}/appointments/${doc._id}/status`)
      .send({ status: 'attended' })

    expect(res.status).toBe(200)
    expect(res.body.status).toBe('attended')

    const updated = await AppointmentModel.findById(doc._id).lean()
    expect(updated).toMatchObject({ status: 'attended', attendedAt: expect.any(Date), statusChangedBy: 'super_admin' })
    await expect(ReturnGrantModel.countDocuments({ tenantSlug: TENANT, originAppointmentId: doc._id })).resolves.toBe(1)

    await request(app)
      .patch(`/admin/${TENANT}/appointments/${doc._id}/status`)
      .send({ status: 'attended' })
    await expect(ReturnGrantModel.countDocuments({ tenantSlug: TENANT, originAppointmentId: doc._id })).resolves.toBe(1)
  })

  it('notifies only the compatible waitlist entry when cancelling a canonical appointment', async () => {
    const appointment = await AppointmentModel.create({
      tenantSlug: TENANT,
      slotId: 'slot-2026-07-11-0900-miguel-azevedo',
      paciente: 'Consulta Cancelada',
      date: '2026-07-11',
      time: '09:00',
      status: 'active',
      offerId: 'uc-dermatology-miguel-first',
      unitId: 'uc',
      specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo',
      serviceId: 'first-consultation',
    })
    const incompatible = await WaitlistModel.create({
      tenantSlug: TENANT, paciente: 'Incompativel', telefone: '+351900000001', status: 'waiting',
      unitId: 'uc', specialtyId: 'psychology', professionalId: 'miguel-azevedo', serviceId: 'first-consultation',
    })
    const compatible = await WaitlistModel.create({
      tenantSlug: TENANT, paciente: 'Compativel', telefone: '+351900000002', status: 'waiting',
      offerId: 'uc-dermatology-miguel-first', unitId: 'uc', specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo', serviceId: 'first-consultation',
    })

    const res = await request(app)
      .patch(`/admin/${TENANT}/appointments/${appointment._id}/status`)
      .send({ status: 'cancelled' })

    expect(res.status).toBe(200)
    expect((await AppointmentModel.findById(appointment._id).lean())?.status).toBe('cancelled')
    expect((await WaitlistModel.findById(incompatible._id).lean())?.status).toBe('waiting')
    expect((await WaitlistModel.findById(compatible._id).lean())?.status).toBe('notified')
  })

  it('returns 404 when appointment does not exist', async () => {
    const fakeId = '000000000000000000000001'
    const res = await request(app)
      .patch(`/admin/${TENANT}/appointments/${fakeId}/status`)
      .send({ status: 'attended' })

    expect(res.status).toBe(404)
  })

  it('returns 400 for invalid status value', async () => {
    const doc = await AppointmentModel.create({
      tenantSlug: TENANT, slotId: 's-bad', paciente: 'X',
      date: '2026-07-11', time: '09:00', status: 'active',
    })

    const res = await request(app)
      .patch(`/admin/${TENANT}/appointments/${doc._id}/status`)
      .send({ status: 'invalid' })

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })

  it('returns 400 when status is missing from body', async () => {
    const doc = await AppointmentModel.create({
      tenantSlug: TENANT, slotId: 's-empty', paciente: 'Y',
      date: '2026-07-11', time: '09:00', status: 'active',
    })

    const res = await request(app)
      .patch(`/admin/${TENANT}/appointments/${doc._id}/status`)
      .send({})

    expect(res.status).toBe(400)
  })
})

// ─── GET /admin/:tenant/analytics ────────────────────────────────────────────

describe('GET /admin/:tenant/analytics', () => {
  it('returns zero counts when no data exists', async () => {
    const res = await request(app).get(`/admin/${TENANT}/analytics`)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ tenant: TENANT })
    expect(res.body.sessions.total).toBe(0)
    expect(res.body.waitlistCount).toBe(0)
  })

  it('reflects actual session count', async () => {
    await SessionModel.insertMany([
      { tenantSlug: TENANT, sessionId: 'sess-1', actorKey: 'public-legacy:admin-route-test:sess-1', messages: [], updatedAt: new Date() },
      { tenantSlug: TENANT, sessionId: 'sess-2', actorKey: 'public-legacy:admin-route-test:sess-2', messages: [], updatedAt: new Date() },
    ])

    const res = await request(app).get(`/admin/${TENANT}/analytics`)
    expect(res.status).toBe(200)
    expect(res.body.sessions.total).toBe(2)
  })

  it('counts only waiting/notified waitlist entries, excluding booked and cancelled', async () => {
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'Waiting', telefone: '+351910000010', status: 'waiting' })
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'Notified', telefone: '+351910000011', status: 'notified' })
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'Booked', telefone: '+351910000012', status: 'booked' })
    await WaitlistModel.create({ tenantSlug: TENANT, paciente: 'Cancelled', telefone: '+351910000013', status: 'cancelled' })

    const res = await request(app).get(`/admin/${TENANT}/analytics`)
    expect(res.status).toBe(200)
    expect(res.body.waitlistCount).toBe(2)
  })
})

// ─── GET /admin/:tenant/waitlist ──────────────────────────────────────────────

describe('GET /admin/:tenant/waitlist', () => {
  it('returns empty list when waitlist is empty', async () => {
    const res = await request(app).get(`/admin/${TENANT}/waitlist`)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ tenant: TENANT, total: 0, entries: [] })
  })

  it('returns waitlist entries for the tenant', async () => {
    await WaitlistModel.create({
      tenantSlug: TENANT, paciente: 'Clara', telefone: '+351910000000', status: 'waiting',
    })

    const res = await request(app).get(`/admin/${TENANT}/waitlist`)
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.entries[0].paciente).toBe('Clara')
  })
})

// ─── DELETE /admin/:tenant/waitlist/:id ──────────────────────────────────────

describe('DELETE /admin/:tenant/waitlist/:id', () => {
  it('cancels a waiting entry and logs an audit entry', async () => {
    const entry = await WaitlistModel.create({
      tenantSlug: TENANT, paciente: 'Diana', telefone: '+351910000001', status: 'waiting',
    })

    const res = await request(app).delete(`/admin/${TENANT}/waitlist/${entry._id}`)

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ id: String(entry._id), status: 'cancelled' })
    expect((await WaitlistModel.findById(entry._id).lean())?.status).toBe('cancelled')

    const log = await AuditLogModel.findOne({ tenant: TENANT, action: 'waitlist_entry_cancelled' }).lean()
    expect(log).toMatchObject({
      source: `waitlist:${entry._id}`,
      details: { paciente: 'Diana', telefone: '+351910000001' },
    })
  })

  it('returns 404 for an id that does not exist', async () => {
    const fakeId = '000000000000000000000001'
    const res = await request(app).delete(`/admin/${TENANT}/waitlist/${fakeId}`)
    expect(res.status).toBe(404)
  })

  it('returns 404 when the entry is already cancelled', async () => {
    const entry = await WaitlistModel.create({
      tenantSlug: TENANT, paciente: 'Eva', telefone: '+351910000002', status: 'cancelled',
    })

    const res = await request(app).delete(`/admin/${TENANT}/waitlist/${entry._id}`)
    expect(res.status).toBe(404)
  })
})

// ─── POST /admin/:tenant/waitlist/:id/notify ─────────────────────────────────

describe('POST /admin/:tenant/waitlist/:id/notify', () => {
  it('marks the entry as notified and logs an audit entry', async () => {
    const entry = await WaitlistModel.create({
      tenantSlug: TENANT, paciente: 'Filipe', telefone: '+351910000003', status: 'waiting',
      offerId: 'uc-dermatology-miguel-first', unitId: 'uc', specialtyId: 'dermatology',
      professionalId: 'miguel-azevedo', serviceId: 'first-consultation',
    })

    const res = await request(app)
      .post(`/admin/${TENANT}/waitlist/${entry._id}/notify`)
      .send({ data: '2026-08-01', hora: '09:00' })

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ id: String(entry._id), status: 'notified' })
    expect((await WaitlistModel.findById(entry._id).lean())?.status).toBe('notified')

    const log = await AuditLogModel.findOne({ tenant: TENANT, action: 'waitlist_entry_notified' }).lean()
    expect(log).toMatchObject({ source: `waitlist:${entry._id}`, details: { data: '2026-08-01', hora: '09:00' } })
  })

  it('returns 400 when hora is missing', async () => {
    const entry = await WaitlistModel.create({
      tenantSlug: TENANT, paciente: 'Gustavo', telefone: '+351910000004', status: 'waiting',
    })

    const res = await request(app)
      .post(`/admin/${TENANT}/waitlist/${entry._id}/notify`)
      .send({ data: '2026-08-01' })

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })

  it('returns 404 for an id that does not exist', async () => {
    const fakeId = '000000000000000000000001'
    const res = await request(app)
      .post(`/admin/${TENANT}/waitlist/${fakeId}/notify`)
      .send({ data: '2026-08-01', hora: '09:00' })

    expect(res.status).toBe(404)
  })

  it('returns 404 when the entry is already booked', async () => {
    const entry = await WaitlistModel.create({
      tenantSlug: TENANT, paciente: 'Helena', telefone: '+351910000005', status: 'booked',
    })

    const res = await request(app)
      .post(`/admin/${TENANT}/waitlist/${entry._id}/notify`)
      .send({ data: '2026-08-01', hora: '09:00' })

    expect(res.status).toBe(404)
  })
})

// ─── DELETE /admin/:tenant/gdpr/:telefone ────────────────────────────────────

describe('DELETE /admin/:tenant/gdpr/:telefone', () => {
  it('returns 400 for invalid phone param', async () => {
    const res = await request(app).delete(`/admin/${TENANT}/gdpr/12`)

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })
})

// ─── F1a — Users & Roles dinâmico por tenant ─────────────────────────────────

function makeSecuredConfig(slug: string): TenantConfig {
  return {
    slug,
    persona: { name: 'Bot', systemPrompt: 'test' },
    llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
    rag: { topK: 5, namespace: slug },
    ui: { logo: '/l.svg', primaryColor: '#000', placeholder: '?', displayName: 'Bot' },
    secretHash: '$2b$04$securehashforrbactest000000000000000000000',
  }
}

describe('GET/POST/PATCH/DELETE /admin/:tenant/users', () => {
  it('GET returns an empty list when no users exist', async () => {
    const res = await request(app).get(`/admin/${TENANT}/users`)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ tenant: TENANT, total: 0, users: [] })
  })

  it('POST creates a new user', async () => {
    const res = await request(app)
      .post(`/admin/${TENANT}/users`)
      .send({ email: 'ana@example.com', name: 'Ana Silva', role: 'knowledge_manager' })

    expect(res.status).toBe(201)
    expect(res.body.user).toMatchObject({ email: 'ana@example.com', name: 'Ana Silva', role: 'knowledge_manager', active: true })
  })

  it('POST returns 400 for invalid email', async () => {
    const res = await request(app)
      .post(`/admin/${TENANT}/users`)
      .send({ email: 'not-an-email', name: 'Ana Silva', role: 'knowledge_manager' })

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })

  it('POST returns 400 when name is missing', async () => {
    const res = await request(app)
      .post(`/admin/${TENANT}/users`)
      .send({ email: 'sem-nome@example.com', role: 'knowledge_manager' })

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })

  it('POST returns 409 when email already registered for the tenant', async () => {
    await UserModel.create({ tenantSlug: TENANT, email: 'dup@example.com', role: 'knowledge_manager', active: true })

    const res = await request(app)
      .post(`/admin/${TENANT}/users`)
      .send({ email: 'dup@example.com', name: 'Duplicado', role: 'super_admin' })

    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('CONFLICT')
  })

  it('PATCH updates role and active', async () => {
    const doc = await UserModel.create({ tenantSlug: TENANT, email: 'bob@example.com', role: 'knowledge_manager', active: true })

    const res = await request(app)
      .patch(`/admin/${TENANT}/users/${doc._id}`)
      .send({ role: 'super_admin' })

    expect(res.status).toBe(200)
    expect(res.body.user).toMatchObject({ role: 'super_admin', active: true })
  })

  it('PATCH returns 404 for unknown user id', async () => {
    const res = await request(app)
      .patch(`/admin/${TENANT}/users/507f1f77bcf86cd799439011`)
      .send({ active: false })

    expect(res.status).toBe(404)
  })

  it('PATCH blocks deactivating the last active super_admin', async () => {
    const doc = await UserModel.create({ tenantSlug: TENANT, email: 'only-admin@example.com', role: 'super_admin', active: true })

    const res = await request(app)
      .patch(`/admin/${TENANT}/users/${doc._id}`)
      .send({ active: false })

    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('CONFLICT')
  })

  it('DELETE removes a user', async () => {
    const doc = await UserModel.create({ tenantSlug: TENANT, email: 'gone@example.com', role: 'knowledge_manager', active: true })

    const res = await request(app).delete(`/admin/${TENANT}/users/${doc._id}`)

    expect(res.status).toBe(204)
    expect(await UserModel.findById(doc._id)).toBeNull()
  })

  it('DELETE blocks removing the last active super_admin', async () => {
    const doc = await UserModel.create({ tenantSlug: TENANT, email: 'last-admin@example.com', role: 'super_admin', active: true })

    const res = await request(app).delete(`/admin/${TENANT}/users/${doc._id}`)

    expect(res.status).toBe(409)
    expect(await UserModel.findById(doc._id)).not.toBeNull()
  })
})

describe('/admin/:tenant/users — RBAC enforcement (super_admin only)', () => {
  const SECURED = 'secured-users-rbac'

  beforeEach(() => {
    mockGetTenant.mockReset()
    mockGetTenant.mockResolvedValue(ok(makeSecuredConfig(SECURED)))
  })

  it('returns 403 when authenticated as knowledge_manager', async () => {
    const { accessToken } = generateTokens(SECURED, 'knowledge_manager')

    const res = await request(app)
      .get(`/admin/${SECURED}/users`)
      .set('Authorization', `Bearer ${accessToken}`)

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('FORBIDDEN')
  })

  it('returns 200 when authenticated as super_admin', async () => {
    const { accessToken } = generateTokens(SECURED, 'super_admin')

    const res = await request(app)
      .get(`/admin/${SECURED}/users`)
      .set('Authorization', `Bearer ${accessToken}`)

    expect(res.status).toBe(200)
  })
})

// ─── F1 — GET /admin/:tenant/audit-log ───────────────────────────────────────

describe('GET /admin/:tenant/audit-log', () => {
  it('returns empty list when no audit log entries exist', async () => {
    const res = await request(app).get(`/admin/${TENANT}/audit-log`)

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ tenant: TENANT, total: 0, page: 1, limit: 20, entries: [] })
  })

  it('returns entries for the tenant, newest first', async () => {
    await AuditLogModel.create({ tenant: TENANT, action: 'upload', source: 'doc:a.md', actor: 'alice@example.com', details: {}, createdAt: new Date('2024-01-01T00:00:00.000Z') })
    await AuditLogModel.create({ tenant: TENANT, action: 'approve', source: 'doc:a.md', actor: 'bob@example.com', details: {} })

    const res = await request(app).get(`/admin/${TENANT}/audit-log`)

    expect(res.status).toBe(200)
    expect(res.body.total).toBe(2)
    expect(res.body.entries).toHaveLength(2)
    expect(res.body.entries[0].action).toBe('approve')
    expect(res.body.entries[1].action).toBe('upload')
  })

  it('filters by action', async () => {
    await AuditLogModel.create({ tenant: TENANT, action: 'upload', source: 'doc:a.md', actor: 'alice@example.com', details: {} })
    await AuditLogModel.create({ tenant: TENANT, action: 'gdpr_delete', source: 'patient:123', actor: 'bob@example.com', details: {} })

    const res = await request(app).get(`/admin/${TENANT}/audit-log?action=gdpr_delete`)

    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.entries[0].action).toBe('gdpr_delete')
  })

  it('filters by actor', async () => {
    await AuditLogModel.create({ tenant: TENANT, action: 'upload', source: 'doc:a.md', actor: 'alice@example.com', details: {} })
    await AuditLogModel.create({ tenant: TENANT, action: 'upload', source: 'doc:b.md', actor: 'bob@example.com', details: {} })

    const res = await request(app).get(`/admin/${TENANT}/audit-log?actor=bob@example.com`)

    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.entries[0].actor).toBe('bob@example.com')
  })

  it('filters by date range', async () => {
    await AuditLogModel.create({ tenant: TENANT, action: 'upload', source: 'doc:a.md', actor: 'alice@example.com', details: {}, createdAt: new Date('2020-01-01T00:00:00.000Z') })

    await AuditLogModel.create({ tenant: TENANT, action: 'upload', source: 'doc:b.md', actor: 'bob@example.com', details: {} })

    const todayIso = new Date().toISOString().slice(0, 10)
    const res = await request(app).get(`/admin/${TENANT}/audit-log?dateFrom=${todayIso}`)

    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.entries[0].source).toBe('doc:b.md')
  })

  it('paginates results', async () => {
    for (let i = 0; i < 3; i++) {
      await AuditLogModel.create({ tenant: TENANT, action: 'upload', source: `doc:${i}.md`, actor: 'alice@example.com', details: {} })
    }

    const res = await request(app).get(`/admin/${TENANT}/audit-log?page=2&limit=2`)

    expect(res.status).toBe(200)
    expect(res.body.total).toBe(3)
    expect(res.body.entries).toHaveLength(1)
    expect(res.body.page).toBe(2)
    expect(res.body.limit).toBe(2)
  })

  it('returns 400 for invalid action', async () => {
    const res = await request(app).get(`/admin/${TENANT}/audit-log?action=not-a-real-action`)

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })
})

describe('/admin/:tenant/audit-log — RBAC enforcement (super_admin only)', () => {
  const SECURED = 'secured-audit-log-rbac'

  beforeEach(() => {
    mockGetTenant.mockReset()
    mockGetTenant.mockResolvedValue(ok(makeSecuredConfig(SECURED)))
  })

  it('returns 403 when authenticated as knowledge_manager', async () => {
    const { accessToken } = generateTokens(SECURED, 'knowledge_manager')

    const res = await request(app)
      .get(`/admin/${SECURED}/audit-log`)
      .set('Authorization', `Bearer ${accessToken}`)

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('FORBIDDEN')
  })

  it('returns 200 when authenticated as super_admin', async () => {
    const { accessToken } = generateTokens(SECURED, 'super_admin')

    const res = await request(app)
      .get(`/admin/${SECURED}/audit-log`)
      .set('Authorization', `Bearer ${accessToken}`)

    expect(res.status).toBe(200)
  })
})

// ─── F2 — GET/POST/DELETE /admin/:tenant/absences ────────────────────────────

async function seedProfessionalCatalog(tenant: string): Promise<void> {
  await OperationalCatalogModel.create({
    tenantSlug: tenant,
    units: [{ id: 'unit-a', name: 'Unidade A', active: true }],
    specialties: [{ id: 'spec-a', name: 'Especialidade A', active: true }],
    professionals: [{ id: 'prof-a', name: 'Dr. Profissional A', specialtyId: 'spec-a', unitIds: ['unit-a'], active: true }],
    services: [],
    offers: [],
    insuranceCoverages: [],
  })
}

describe('GET/POST/DELETE /admin/:tenant/absences', () => {
  it('GET returns an empty list when no absences exist', async () => {
    const res = await request(app).get(`/admin/${TENANT}/absences`)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ tenant: TENANT, total: 0, absences: [] })
  })

  it('POST returns 400 for invalid body', async () => {
    const res = await request(app)
      .post(`/admin/${TENANT}/absences`)
      .send({ professionalId: 'prof-a', dateFrom: '2026-08-10', dateTo: '2026-08-01' })

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })

  it('POST returns 404 when the professional does not exist in the catalog', async () => {
    await seedProfessionalCatalog(TENANT)

    const res = await request(app)
      .post(`/admin/${TENANT}/absences`)
      .send({ professionalId: 'prof-inexistente', dateFrom: '2026-08-01', dateTo: '2026-08-10' })

    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe('NOT_FOUND')
  })

  it('POST creates an absence, enriches with professionalName and logs the audit entry', async () => {
    await seedProfessionalCatalog(TENANT)

    const res = await request(app)
      .post(`/admin/${TENANT}/absences`)
      .send({ professionalId: 'prof-a', dateFrom: '2026-08-01', dateTo: '2026-08-10', reason: 'Férias' })

    expect(res.status).toBe(201)
    expect(res.body.absence).toMatchObject({
      professionalId: 'prof-a',
      professionalName: 'Dr. Profissional A',
      dateFrom: '2026-08-01',
      dateTo: '2026-08-10',
      reason: 'Férias',
    })
    expect(res.body.cancelledAppointments).toBe(0)

    const auditEntry = await AuditLogModel.findOne({ tenant: TENANT, action: 'professional_absence_created' }).lean()
    expect(auditEntry).not.toBeNull()
    expect(auditEntry?.source).toBe('professional:prof-a')
  })

  it('POST cancels overlapping active appointments and reports the count', async () => {
    await seedProfessionalCatalog(TENANT)
    await AppointmentModel.create({
      tenantSlug: TENANT, slotId: 'slot-overlap', paciente: 'Ana',
      date: '2026-08-05', time: '09:00', status: 'active', professionalId: 'prof-a',
    })

    const res = await request(app)
      .post(`/admin/${TENANT}/absences`)
      .send({ professionalId: 'prof-a', dateFrom: '2026-08-01', dateTo: '2026-08-10' })

    expect(res.status).toBe(201)
    expect(res.body.cancelledAppointments).toBe(1)

    const appt = await AppointmentModel.findOne({ tenantSlug: TENANT, slotId: 'slot-overlap' }).lean()
    expect(appt?.status).toBe('cancelled')
  })

  it('GET lists absences enriched with professionalName', async () => {
    await seedProfessionalCatalog(TENANT)
    await request(app)
      .post(`/admin/${TENANT}/absences`)
      .send({ professionalId: 'prof-a', dateFrom: '2026-08-01', dateTo: '2026-08-10' })

    const res = await request(app).get(`/admin/${TENANT}/absences`)

    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.absences[0]).toMatchObject({ professionalId: 'prof-a', professionalName: 'Dr. Profissional A' })
  })

  it('DELETE removes an absence and logs the audit entry', async () => {
    await seedProfessionalCatalog(TENANT)
    const created = await request(app)
      .post(`/admin/${TENANT}/absences`)
      .send({ professionalId: 'prof-a', dateFrom: '2026-08-01', dateTo: '2026-08-10' })
    const id = created.body.absence.id

    const res = await request(app).delete(`/admin/${TENANT}/absences/${id}`)

    expect(res.status).toBe(204)
    const list = await request(app).get(`/admin/${TENANT}/absences`)
    expect(list.body.total).toBe(0)

    const auditEntry = await AuditLogModel.findOne({ tenant: TENANT, action: 'professional_absence_deleted' }).lean()
    expect(auditEntry).not.toBeNull()
  })

  it('DELETE returns 404 for an unknown id', async () => {
    const res = await request(app).delete(`/admin/${TENANT}/absences/507f1f77bcf86cd799439011`)
    expect(res.status).toBe(404)
  })
})

describe('/admin/:tenant/absences — RBAC enforcement (knowledge_manager ou superior)', () => {
  const SECURED = 'secured-absences-rbac'

  beforeEach(() => {
    mockGetTenant.mockReset()
    mockGetTenant.mockResolvedValue(ok(makeSecuredConfig(SECURED)))
  })

  it('returns 403 when authenticated as tenant_editor', async () => {
    const { accessToken } = generateTokens(SECURED, 'tenant_editor')

    const res = await request(app)
      .get(`/admin/${SECURED}/absences`)
      .set('Authorization', `Bearer ${accessToken}`)

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('FORBIDDEN')
  })

  it('returns 200 when authenticated as knowledge_manager', async () => {
    const { accessToken } = generateTokens(SECURED, 'knowledge_manager')

    const res = await request(app)
      .get(`/admin/${SECURED}/absences`)
      .set('Authorization', `Bearer ${accessToken}`)

    expect(res.status).toBe(200)
  })
})

// ─── F3 — CRUD manual de consultas (offers, available-slots, POST, PATCH reschedule) ──

async function seedOfferCatalog(tenant: string): Promise<void> {
  await OperationalCatalogModel.create({
    tenantSlug: tenant,
    units: [{ id: 'unit-a', name: 'Unidade A', active: true }],
    specialties: [{ id: 'spec-a', name: 'Especialidade A', active: true }],
    professionals: [
      { id: 'prof-a', name: 'Dr. Profissional A', specialtyId: 'spec-a', unitIds: ['unit-a'], active: true },
      { id: 'prof-b', name: 'Dr. Profissional B', specialtyId: 'spec-a', unitIds: ['unit-a'], active: true },
    ],
    services: [{ id: 'svc-a', name: 'Consulta', active: true }],
    offers: [
      {
        id: 'offer-a', unitId: 'unit-a', specialtyId: 'spec-a', professionalId: 'prof-a', serviceId: 'svc-a',
        priceCents: 5000, eligibilityRequired: false, returnEligibilityRole: 'none', active: true,
      },
      {
        id: 'offer-b', unitId: 'unit-a', specialtyId: 'spec-a', professionalId: 'prof-b', serviceId: 'svc-a',
        priceCents: 5000, eligibilityRequired: false, returnEligibilityRole: 'none', active: true,
      },
    ],
    insuranceCoverages: [],
  })
}

const WEEKDAY = '2026-08-05' // Wednesday — clinic open

describe('GET /admin/:tenant/appointments/offers', () => {
  it('returns an empty list when no catalog exists', async () => {
    const res = await request(app).get(`/admin/${TENANT}/appointments/offers`)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ tenant: TENANT, total: 0, offers: [] })
  })

  it('returns the active offers enriched with unit/specialty/professional/service names', async () => {
    await seedOfferCatalog(TENANT)

    const res = await request(app).get(`/admin/${TENANT}/appointments/offers`)

    expect(res.status).toBe(200)
    expect(res.body.total).toBe(2)
    expect(res.body.offers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'offer-a', professionalName: 'Dr. Profissional A', unitName: 'Unidade A' }),
      ]),
    )
  })
})

describe('GET /admin/:tenant/appointments/available-slots', () => {
  it('returns 400 when professionalId or date is missing', async () => {
    const res = await request(app)
      .get(`/admin/${TENANT}/appointments/available-slots`)
      .query({ professionalId: 'prof-a' })

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })

  it('lists all open slots for a weekday with nothing booked', async () => {
    const res = await request(app)
      .get(`/admin/${TENANT}/appointments/available-slots`)
      .query({ professionalId: 'prof-a', date: WEEKDAY })

    expect(res.status).toBe(200)
    expect(res.body.slots).toContain('09:00')
    expect(res.body.slots.length).toBe(16)
  })

  it('excludes a slot already booked for that professional', async () => {
    await AppointmentModel.create({
      tenantSlug: TENANT, slotId: `slot-${WEEKDAY}-0900-prof-a`, paciente: 'Já Marcado',
      date: WEEKDAY, time: '09:00', status: 'active', professionalId: 'prof-a',
    })

    const res = await request(app)
      .get(`/admin/${TENANT}/appointments/available-slots`)
      .query({ professionalId: 'prof-a', date: WEEKDAY })

    expect(res.status).toBe(200)
    expect(res.body.slots).not.toContain('09:00')
  })

  it('returns an empty list on Sunday (clinic closed)', async () => {
    const res = await request(app)
      .get(`/admin/${TENANT}/appointments/available-slots`)
      .query({ professionalId: 'prof-a', date: '2026-08-09' })

    expect(res.status).toBe(200)
    expect(res.body.slots).toEqual([])
  })
})

describe('POST /admin/:tenant/appointments', () => {
  it('returns 400 for invalid body', async () => {
    const res = await request(app)
      .post(`/admin/${TENANT}/appointments`)
      .send({ offerId: 'offer-a', paciente: 'Ana', data: WEEKDAY, hora: 'not-a-time', notify: false })

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })

  it('returns 409 when the offer does not exist or is not active', async () => {
    const res = await request(app)
      .post(`/admin/${TENANT}/appointments`)
      .send({ offerId: 'offer-inexistente', paciente: 'Ana', data: WEEKDAY, hora: '09:00', notify: false })

    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('CONFLICT')
  })

  it('creates a manual appointment, returns 201 with id and logs the audit entry', async () => {
    await seedOfferCatalog(TENANT)

    const res = await request(app)
      .post(`/admin/${TENANT}/appointments`)
      .send({ offerId: 'offer-a', paciente: 'Ana', telefone: '+351900000001', data: WEEKDAY, hora: '09:00', notify: false })

    expect(res.status).toBe(201)
    expect(res.body.id).toBeDefined()

    const appt = await AppointmentModel.findById(res.body.id).lean()
    expect(appt).toMatchObject({ paciente: 'Ana', date: WEEKDAY, time: '09:00', professionalId: 'prof-a', status: 'active' })

    const auditEntry = await AuditLogModel.findOne({ tenant: TENANT, action: 'appointment_created_manual' }).lean()
    expect(auditEntry).not.toBeNull()
    expect(auditEntry?.source).toBe(`appointment:${res.body.id}`)
  })

  it('returns 409 when the slot is already booked', async () => {
    await seedOfferCatalog(TENANT)
    await AppointmentModel.create({
      tenantSlug: TENANT, slotId: `slot-${WEEKDAY}-0900-prof-a`, paciente: 'Já Marcado',
      date: WEEKDAY, time: '09:00', status: 'active', professionalId: 'prof-a',
    })

    const res = await request(app)
      .post(`/admin/${TENANT}/appointments`)
      .send({ offerId: 'offer-a', paciente: 'Ana', data: WEEKDAY, hora: '09:00', notify: false })

    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('CONFLICT')
  })
})

describe('PATCH /admin/:tenant/appointments/:id/reschedule', () => {
  it('returns 400 when no field is provided', async () => {
    const res = await request(app)
      .patch(`/admin/${TENANT}/appointments/507f1f77bcf86cd799439011/reschedule`)
      .send({ notify: false })

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })

  it('returns 404 for an unknown appointment id', async () => {
    const res = await request(app)
      .patch(`/admin/${TENANT}/appointments/507f1f77bcf86cd799439011/reschedule`)
      .send({ hora: '10:00', notify: false })

    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe('NOT_FOUND')
  })

  it('reschedules the time of an active appointment and logs the audit entry', async () => {
    await seedOfferCatalog(TENANT)
    const created = await AppointmentModel.create({
      tenantSlug: TENANT, slotId: `slot-${WEEKDAY}-0900-prof-a`, paciente: 'Ana',
      date: WEEKDAY, time: '09:00', status: 'active',
      unitId: 'unit-a', specialtyId: 'spec-a', professionalId: 'prof-a', serviceId: 'svc-a',
    })

    const res = await request(app)
      .patch(`/admin/${TENANT}/appointments/${created._id.toString()}/reschedule`)
      .send({ hora: '10:00', notify: false })

    expect(res.status).toBe(200)

    const updated = await AppointmentModel.findById(created._id).lean()
    expect(updated).toMatchObject({ time: '10:00', slotId: `slot-${WEEKDAY}-1000-prof-a` })

    const auditEntry = await AuditLogModel.findOne({ tenant: TENANT, action: 'appointment_rescheduled_manual' }).lean()
    expect(auditEntry).not.toBeNull()
  })

  it('returns 409 when nothing actually changes', async () => {
    await seedOfferCatalog(TENANT)
    const created = await AppointmentModel.create({
      tenantSlug: TENANT, slotId: `slot-${WEEKDAY}-0900-prof-a`, paciente: 'Ana',
      date: WEEKDAY, time: '09:00', status: 'active',
      unitId: 'unit-a', specialtyId: 'spec-a', professionalId: 'prof-a', serviceId: 'svc-a',
    })

    const res = await request(app)
      .patch(`/admin/${TENANT}/appointments/${created._id.toString()}/reschedule`)
      .send({ hora: '09:00', notify: false })

    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('CONFLICT')
  })

  it('returns 409 when the target slot is already booked by another appointment', async () => {
    await seedOfferCatalog(TENANT)
    const created = await AppointmentModel.create({
      tenantSlug: TENANT, slotId: `slot-${WEEKDAY}-0900-prof-a`, paciente: 'Ana',
      date: WEEKDAY, time: '09:00', status: 'active',
      unitId: 'unit-a', specialtyId: 'spec-a', professionalId: 'prof-a', serviceId: 'svc-a',
    })
    await AppointmentModel.create({
      tenantSlug: TENANT, slotId: `slot-${WEEKDAY}-1000-prof-a`, paciente: 'Outra Paciente',
      date: WEEKDAY, time: '10:00', status: 'active', professionalId: 'prof-a',
    })

    const res = await request(app)
      .patch(`/admin/${TENANT}/appointments/${created._id.toString()}/reschedule`)
      .send({ hora: '10:00', notify: false })

    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('CONFLICT')
  })

  it('re-quotes the offer when the professional changes', async () => {
    await seedOfferCatalog(TENANT)
    const created = await AppointmentModel.create({
      tenantSlug: TENANT, slotId: `slot-${WEEKDAY}-0900-prof-a`, paciente: 'Ana',
      date: WEEKDAY, time: '09:00', status: 'active',
      unitId: 'unit-a', specialtyId: 'spec-a', professionalId: 'prof-a', serviceId: 'svc-a',
      offerSnapshot: { unitName: 'Unidade A', specialtyName: 'Especialidade A', professionalName: 'Dr. Profissional A', serviceName: 'Consulta', eligibilityRequired: false, returnEligibilityRole: 'none' },
    })

    const res = await request(app)
      .patch(`/admin/${TENANT}/appointments/${created._id.toString()}/reschedule`)
      .send({ professionalId: 'prof-b', notify: false })

    expect(res.status).toBe(200)

    const updated = await AppointmentModel.findById(created._id).lean()
    expect(updated?.professionalId).toBe('prof-b')
    expect(updated?.offerSnapshot?.professionalName).toBe('Dr. Profissional B')
  })
})

describe('/admin/:tenant/appointments — CRUD manual (RBAC — tenant_editor ou superior)', () => {
  const SECURED = 'secured-appointments-crud-rbac'

  beforeEach(async () => {
    mockGetTenant.mockReset()
    mockGetTenant.mockResolvedValue(ok(makeSecuredConfig(SECURED)))
    await OperationalCatalogModel.deleteMany({ tenantSlug: SECURED })
  })

  it('returns 200 (not 403) when authenticated as tenant_editor', async () => {
    const { accessToken } = generateTokens(SECURED, 'tenant_editor')

    const res = await request(app)
      .get(`/admin/${SECURED}/appointments/offers`)
      .set('Authorization', `Bearer ${accessToken}`)

    expect(res.status).toBe(200)
  })
})

