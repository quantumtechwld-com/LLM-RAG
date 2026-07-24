/**
 * RBAC regression tests — verifies that the role upgrade
 * (tenant_editor → knowledge_manager for admin/knowledge routes) is enforced.
 *
 * Gap protected: if someone reverts admin.route.ts or knowledge.route.ts
 * back to requireRole('tenant_editor'), these tests will catch the regression.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import request from 'supertest'
import bcrypt from 'bcryptjs'
import { RefreshTokenModel } from '../src/models/refresh-token.model'
import type { TenantConfig } from '../../shared/types'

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

const app = createApp()
const TENANT = 'rbac-test-tenant'
const EDITOR_PASS = 'editor-secret'
const KM_PASS = 'km-secret'
let editorHash: string
let kmHash: string

function makeConfig(): TenantConfig {
  return {
    slug: TENANT,
    persona: { name: 'Bot', systemPrompt: 'test' },
    llm: { model: 'gpt-4o-mini', temperature: 0, maxTokens: 100 },
    rag: { topK: 5, namespace: TENANT },
    ui: { logo: '/l.svg', primaryColor: '#000', placeholder: '?', displayName: 'Bot' },
    secretHash: editorHash,
    roleSecretHashes: { knowledge_manager: kmHash },
  }
}

beforeAll(async () => {
  editorHash = await bcrypt.hash(EDITOR_PASS, 1)
  kmHash = await bcrypt.hash(KM_PASS, 1)
})

beforeEach(async () => {
  await RefreshTokenModel.deleteMany({ tenantSlug: TENANT })
  mockGetTenant.mockReset()
  mockGetTenant.mockResolvedValue(ok(makeConfig()))
})

// ─── Helper: login and return accessToken ────────────────────────────────────

// ─── Helper: login and return accessToken ────────────────────────────────────
// F1a: /auth/login only ever issues tenant_editor tokens now (roleSecretHashes deprecated).
// knowledge_manager tokens are generated directly here, mirroring how the real
// passwordless email+OTP flow (user-auth.service.ts) issues them via issueTokenPair().
async function loginAs(role: 'tenant_editor' | 'knowledge_manager'): Promise<string> {
  if (role === 'knowledge_manager') {
    return generateTokens(TENANT, 'knowledge_manager').accessToken
  }

  const res = await request(app).post('/auth/login').send({ tenantSlug: TENANT, secret: EDITOR_PASS })
  expect(res.status).toBe(200)
  return res.body.accessToken as string
}

// ─── Admin routes — requireRole('knowledge_manager') ─────────────────────────

describe('Admin routes — RBAC enforcement', () => {
  it('blocks tenant_editor from GET /admin/:tenant/appointments (403)', async () => {
    const token = await loginAs('tenant_editor')
    const res = await request(app)
      .get(`/admin/${TENANT}/appointments`)
      .set('Authorization', `Bearer ${token}`)

    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('FORBIDDEN')
  })

  it('allows knowledge_manager to GET /admin/:tenant/appointments (200)', async () => {
    const token = await loginAs('knowledge_manager')
    const res = await request(app)
      .get(`/admin/${TENANT}/appointments`)
      .set('Authorization', `Bearer ${token}`)

    expect(res.status).toBe(200)
  })

  it('blocks tenant_editor from GET /admin/:tenant/analytics (403)', async () => {
    const token = await loginAs('tenant_editor')
    const res = await request(app)
      .get(`/admin/${TENANT}/analytics`)
      .set('Authorization', `Bearer ${token}`)

    expect(res.status).toBe(403)
  })

  it('blocks tenant_editor from GET /admin/:tenant/waitlist (403)', async () => {
    const token = await loginAs('tenant_editor')
    const res = await request(app)
      .get(`/admin/${TENANT}/waitlist`)
      .set('Authorization', `Bearer ${token}`)

    expect(res.status).toBe(403)
  })
})

// ─── Knowledge routes — requireRole('knowledge_manager') ─────────────────────

describe('Knowledge routes — RBAC enforcement', () => {
  it('blocks tenant_editor from GET /knowledge/:tenant/prices (403)', async () => {
    const token = await loginAs('tenant_editor')
    const res = await request(app)
      .get(`/knowledge/${TENANT}/prices`)
      .set('Authorization', `Bearer ${token}`)

    expect(res.status).toBe(403)
  })

  it('allows knowledge_manager to GET /knowledge/:tenant/prices (200)', async () => {
    const token = await loginAs('knowledge_manager')
    const res = await request(app)
      .get(`/knowledge/${TENANT}/prices`)
      .set('Authorization', `Bearer ${token}`)

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ rows: [] })
  })

  it('blocks tenant_editor from PUT /knowledge/:tenant/prices (403)', async () => {
    const token = await loginAs('tenant_editor')
    const res = await request(app)
      .put(`/knowledge/${TENANT}/prices`)
      .set('Authorization', `Bearer ${token}`)
      .send({ rows: [] })

    expect(res.status).toBe(403)
  })

  it('blocks tenant_editor from POST /knowledge/:tenant/docs (403)', async () => {
    const token = await loginAs('tenant_editor')
    const res = await request(app)
      .post(`/knowledge/${TENANT}/docs`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Test', content: 'Content text here minimum chars.' })

    expect(res.status).toBe(403)
  })
})
