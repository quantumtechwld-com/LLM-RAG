/**
 * Admin payment routes integration tests — TASK-07.
 * Covers: GET /admin/:tenant/payments, GET /:id, PATCH /:id/settle-balance.
 * Uses supertest + in-memory MongoDB (same setup as admin.route.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import { PaymentModel } from '../src/models/payment.model'
import { AppointmentModel } from '../src/models/appointment.model'
import { AuditLogModel } from '../src/models/audit-log.model'

const mockGetTenant = vi.hoisted(() => vi.fn())
vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    embeddings: { create: vi.fn() },
    chat: { completions: { create: vi.fn() } },
  })),
}))
vi.mock('../src/services/tenant.service', () => ({ getTenant: mockGetTenant, evictTenantCache: vi.fn() }))

import { createApp } from '../src/app'
import { ok } from '../src/core/result'
import { generateTokens } from '../src/services/auth.service'
import type { TenantConfig } from '../../shared/types'

const app = createApp()
const TENANT = 'admin-payments-route-test'

function makePublicTenant(): TenantConfig {
  return {
    slug: TENANT,
    persona: { name: 'Bot', systemPrompt: 'test' },
    llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
    rag: { topK: 5, namespace: TENANT },
    ui: { logo: '/l.svg', primaryColor: '#000', displayName: 'Bot' },
    // no secretHash → super_admin in test env
  }
}

async function adminToken(): Promise<string> {
  const { accessToken } = await generateTokens(TENANT, 'super_admin')
  return `Bearer ${accessToken}`
}

async function seedPayment(overrides: Partial<Record<string, unknown>> = {}) {
  return PaymentModel.create({
    tenantSlug: TENANT,
    appointmentId: `appt-${Date.now()}`,
    provider: 'stub',
    method: 'card',
    providerRef: `cs_stub_${Date.now()}`,
    amountCents: 5000,
    currency: 'EUR',
    status: 'paid',
    paidAt: new Date(),
    ...overrides,
  })
}

beforeEach(async () => {
  await PaymentModel.deleteMany({ tenantSlug: TENANT })
  await AppointmentModel.deleteMany({ tenantSlug: { $in: [TENANT, 'other-payment-tenant'] } })
  await AuditLogModel.deleteMany({ tenant: TENANT })
  mockGetTenant.mockReset()
  mockGetTenant.mockResolvedValue(ok(makePublicTenant()))
})

// ─── GET /admin/:tenant/payments ─────────────────────────────────────────────

describe('GET /admin/:tenant/payments', () => {
  it('returns empty list when no payments exist', async () => {
    const res = await request(app)
      .get(`/admin/${TENANT}/payments`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(0)
    expect(res.body.data).toHaveLength(0)
  })

  it('returns paginated payments ordered by createdAt desc', async () => {
    await seedPayment({ status: 'paid' })
    await seedPayment({ status: 'failed' })
    const res = await request(app)
      .get(`/admin/${TENANT}/payments`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(2)
    expect(res.body.data).toHaveLength(2)
  })

  it('serializes expiresAt for pending payments in the JSON response', async () => {
    const expiresAt = new Date('2026-12-20T12:00:00.000Z')
    await seedPayment({ status: 'pending', expiresAt })

    const res = await request(app)
      .get(`/admin/${TENANT}/payments`)
      .set('Authorization', await adminToken())

    expect(res.status).toBe(200)
    expect(res.body.data[0].expiresAt).toBe(expiresAt.toISOString())
  })

  it('does not populate a linked appointment from another tenant', async () => {
    const foreignAppointment = await AppointmentModel.create({
      tenantSlug: 'other-payment-tenant',
      slotId: `foreign-slot-${Date.now()}`,
      paciente: 'Foreign Tenant Patient',
      date: '2026-07-01',
      time: '09:00',
      status: 'active',
    })
    await seedPayment({ appointmentId: foreignAppointment._id.toString() })

    const res = await request(app)
      .get(`/admin/${TENANT}/payments`)
      .set('Authorization', await adminToken())

    expect(res.status).toBe(200)
    expect(res.body.data[0].appointment).toBeUndefined()
    expect(JSON.stringify(res.body)).not.toContain('Foreign Tenant Patient')
  })

  it('filters by status', async () => {
    await seedPayment({ status: 'paid' })
    await seedPayment({ status: 'failed' })
    const res = await request(app)
      .get(`/admin/${TENANT}/payments?status=paid`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.data[0].status).toBe('paid')
  })

  it('returns 400 for invalid status filter', async () => {
    const res = await request(app)
      .get(`/admin/${TENANT}/payments?status=invalid_status`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(400)
  })

  it('returns 400 for non-ISO dateFrom', async () => {
    const res = await request(app)
      .get(`/admin/${TENANT}/payments?dateFrom=not-a-date`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(400)
  })

  it('filters by ISO date range', async () => {
    await seedPayment({ status: 'paid' })
    const res = await request(app)
      .get(`/admin/${TENANT}/payments?dateFrom=2020-01-01T00:00:00Z&dateTo=2099-12-31T23:59:59Z`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
  })
})

// ─── GET /admin/:tenant/payments/:id ─────────────────────────────────────────

describe('GET /admin/:tenant/payments/:id', () => {
  it('returns payment by id', async () => {
    const payment = await seedPayment()
    const res = await request(app)
      .get(`/admin/${TENANT}/payments/${payment._id}`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(200)
    expect(res.body.data.providerRef).toBe(payment.providerRef)
  })

  it('returns 404 for unknown id', async () => {
    const res = await request(app)
      .get(`/admin/${TENANT}/payments/507f1f77bcf86cd799439011`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(404)
  })

  it('returns 404 for invalid ObjectId', async () => {
    const res = await request(app)
      .get(`/admin/${TENANT}/payments/not-an-id`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(404)
  })
})

// ─── PATCH /admin/:tenant/payments/:id/settle-balance ────────────────────────

describe('PATCH /admin/:tenant/payments/:id/settle-balance', () => {
  it('settles the balance and records audit log', async () => {
    const payment = await seedPayment({
      isDeposit: true,
      totalAmountCents: 5000,
      balanceDueCents: 2500,
    })
    const res = await request(app)
      .patch(`/admin/${TENANT}/payments/${payment._id}/settle-balance`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(200)
    expect(res.body.data.balancePaidAt).toBeTruthy()
    expect(res.body.data.balanceDueCents).toBe(0)

    const audit = await AuditLogModel.findOne({ tenant: TENANT, action: 'payment_balance_settled' })
    expect(audit).not.toBeNull()
  })

  it('returns 422 when payment is not a deposit', async () => {
    const payment = await seedPayment({ isDeposit: false })
    const res = await request(app)
      .patch(`/admin/${TENANT}/payments/${payment._id}/settle-balance`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(422)
    expect(res.body.error.code).toBe('NOT_A_DEPOSIT')
  })

  it('returns 409 when balance already settled (idempotency)', async () => {
    const payment = await seedPayment({
      isDeposit: true,
      totalAmountCents: 5000,
      balanceDueCents: 0,
      balancePaidAt: new Date(),
      balancePaidBy: 'admin',
    })
    const res = await request(app)
      .patch(`/admin/${TENANT}/payments/${payment._id}/settle-balance`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('ALREADY_SETTLED')
  })

  it('returns 404 for unknown payment', async () => {
    const res = await request(app)
      .patch(`/admin/${TENANT}/payments/507f1f77bcf86cd799439011/settle-balance`)
      .set('Authorization', await adminToken())
    expect(res.status).toBe(404)
  })
})
