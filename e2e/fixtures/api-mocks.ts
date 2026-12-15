import type { Page } from '@playwright/test'
import {
  mockAppointments,
  mockWaitlist,
  mockAnalytics,
  mockFeedback,
  mockPriceTable,
  mockDocDrafts,
  mockActiveSources,
  mockPatients,
  mockTenantConfig,
  mockPayments,
} from './test-data'

/**
 * Demo Engine — API Mock Helpers
 *
 * Intercepts all /api/* calls via Playwright's page.route().
 * Tests run independently of Docker / server / MongoDB.
 *
 * Usage:
 *   test.beforeEach(async ({ page }) => {
 *     await setupAdminMocks(page, 'cmp')
 *   })
 *
 * Auth strategy:
 *   Injects jwt_admin_<tenant> into sessionStorage via addInitScript.
 *   AdminGate reads hasToken(tenant,'admin') → true → skips login screen.
 *   No real bcrypt hash needed in local config.
 */

const MOCK_JWT = 'e2e-mock-jwt-token'
const MOCK_ADMIN_JWTS = {
  knowledge_manager: 'e30.eyJyb2xlIjoia25vd2xlZGdlX21hbmFnZXIifQ.e2e',
  super_admin: 'e30.eyJyb2xlIjoic3VwZXJfYWRtaW4ifQ.e2e',
} as const

// ─── Auth injection ───────────────────────────────────────────────────────────

/**
 * Injects a fake JWT into sessionStorage BEFORE the page loads.
 * Keeps a localStorage copy for legacy E2E consumers.
 * Must be called before page.goto().
 */
export async function injectAdminToken(
  page: Page,
  tenant: string,
  role: keyof typeof MOCK_ADMIN_JWTS = 'knowledge_manager',
): Promise<void> {
  await page.addInitScript(
    ({ t, token }: { t: string; token: string }) => {
      sessionStorage.setItem(`jwt_admin_${t}`, token)
      localStorage.setItem(`jwt_admin_${t}`, token)
    },
    { t: tenant, token: MOCK_ADMIN_JWTS[role] },
  )
}

export async function injectChatToken(page: Page, tenant: string): Promise<void> {
  await page.addInitScript(
    ({ t, token }: { t: string; token: string }) => {
      sessionStorage.setItem(`jwt_chat_${t}`, token)
      localStorage.setItem(`jwt_chat_${t}`, token)
      // GDPR consent — required by ChatPage before first message (P1)
      localStorage.setItem(`consent_${t}`, '1')
    },
    { t: tenant, token: MOCK_JWT },
  )
}

// ─── Route mocks ─────────────────────────────────────────────────────────────

export async function setupAdminMocks(page: Page, tenant: string): Promise<void> {
  const t = tenant
  let calendarConnected = true

  // Tenant config — required by useTenantLocale hook (i18n locale + config)
  // mockTenantConfig sem ui.locale → i18n mantém 'pt' → strings PT nos testes
  await page.route(`**/tenant/${t}`, (route) =>
    route.fulfill({ status: 200, json: mockTenantConfig }),
  )

  // Auth
  await page.route(`**/auth/login`, (route) =>
    route.fulfill({ status: 200, json: { accessToken: MOCK_JWT } }),
  )
  await page.route(`**/auth/refresh`, (route) =>
    route.fulfill({ status: 200, json: { accessToken: MOCK_JWT } }),
  )
  // F1a — passwordless admin login (email + OTP)
  await page.route(`**/auth/admin/request-otp`, (route) => route.fulfill({ status: 204 }))
  await page.route(`**/auth/admin/verify-otp`, (route) =>
    route.fulfill({ status: 200, json: { accessToken: MOCK_JWT, refreshToken: MOCK_JWT } }),
  )

  // Appointments
  await page.route(`**/admin/${t}/appointments**`, (route) =>
    route.fulfill({ status: 200, json: { appointments: mockAppointments, total: mockAppointments.length, page: 1, limit: 100 } }),
  )
  await page.route(`**/admin/${t}/appointments/*`, (route) =>
    route.fulfill({ status: 200, json: { ok: true } }),
  )
  // F3 — more specific routes registered after the wildcard above take priority
  // (Playwright checks routes in reverse registration order)
  await page.route(`**/admin/${t}/appointments/offers`, (route) =>
    route.fulfill({ status: 200, json: { tenant: t, total: 0, offers: [] } }),
  )
  await page.route(`**/admin/${t}/appointments/available-slots**`, (route) =>
    route.fulfill({ status: 200, json: { slots: [] } }),
  )

  // Waitlist
  await page.route(`**/admin/${t}/waitlist**`, (route) =>
    route.fulfill({ status: 200, json: { entries: mockWaitlist } }),
  )

  // Analytics
  await page.route(`**/admin/${t}/analytics`, (route) =>
    route.fulfill({ status: 200, json: mockAnalytics }),
  )

  // Feedback
  await page.route(`**/feedback/${t}**`, (route) =>
    route.fulfill({ status: 200, json: { items: mockFeedback } }),
  )
  await page.route(`**/feedback/${t}/**/gap`, (route) =>
    route.fulfill({ status: 200, json: { ok: true } }),
  )

  // Knowledge — prices
  await page.route(`**/knowledge/${t}/prices`, (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ status: 200, json: { rows: mockPriceTable } })
    return route.fulfill({ status: 200, json: { rows: mockPriceTable, ragChunks: 3 } })
  })

  // Operational catalog offers
  await page.route(`**/knowledge/${t}/catalog/specialties`, (route) =>
    route.fulfill({
      status: 200,
      json: {
        tenant: t,
        specialties: [{ id: 'specialty-cardio', name: 'Cardiologia', active: true }],
      },
    }),
  )
  await page.route(`**/knowledge/${t}/catalog/offers`, (route) =>
    route.fulfill({
      status: 200,
      json: {
        tenant: t,
        offers: [{
          id: 'offer-cardio-first',
          unitId: 'unit-main',
          specialtyId: 'specialty-cardio',
          professionalId: 'professional-ana',
          serviceId: 'service-first',
          priceCents: 15000,
          eligibilityRequired: false,
          returnEligibilityRole: 'none',
          active: true,
        }],
        units: [{ id: 'unit-main', name: 'Unidade Centro', active: true }],
        specialties: [{ id: 'specialty-cardio', name: 'Cardiologia', active: true }],
        professionals: [{
          id: 'professional-ana',
          name: 'Dra. Ana',
          specialtyId: 'specialty-cardio',
          unitIds: ['unit-main'],
          active: true,
        }],
        services: [{ id: 'service-first', name: 'Primeira consulta', active: true }],
        currency: 'BRL',
        locale: 'pt-BR',
      },
    }),
  )
  await page.route(`**/knowledge/${t}/catalog/offers/*`, (route) =>
    route.fulfill({ status: 200, json: { tenant: t, ok: true } }),
  )
  await page.route(`**/knowledge/${t}/catalog/professionals`, (route) =>
    route.fulfill({
      status: 200,
      json: {
        professionals: [
          { id: 'professional-ana', name: 'Dra. Ana', active: true },
          { id: 'professional-bruno', name: 'Dr. Bruno', active: true },
        ],
      },
    }),
  )

  // Individual Google Calendar connections
  await page.route(`**/admin/${t}/calendar/professionals/**`, async (route) => {
    const request = route.request()
    const requestUrl = new URL(request.url())
    const pathSegments = requestUrl.pathname.split('/').filter(Boolean)
    const professionalId = pathSegments[pathSegments.length - 1]
    if (request.method() === 'POST' && professionalId === 'connect') {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
            expiresAt: '2026-12-15T12:00:00.000Z',
          },
          error: null,
        },
      })
    }
    if (request.method() === 'DELETE') {
      calendarConnected = false
      return route.fulfill({
        status: 200,
        json: { data: { disconnected: true, revocationStatus: 'pending' }, error: null },
      })
    }
    if (request.method() === 'GET' && professionalId === 'professional-ana' && calendarConnected) {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            connected: true,
            email: 'ana.calendar@example.com',
            emailVerified: true,
            connectedAt: '2026-12-01T10:00:00.000Z',
          },
          error: null,
        },
      })
    }
    return route.fulfill({
      status: 404,
      json: { data: null, error: { code: 'CALENDAR_NOT_CONNECTED' } },
    })
  })

  // Knowledge — docs
  await page.route(`**/knowledge/${t}/docs/drafts**`, (route) =>
    route.fulfill({
      status: 200,
      json: { drafts: mockDocDrafts, total: mockDocDrafts.length, page: 1, limit: 20 },
    }),
  )
  await page.route(`**/knowledge/${t}/docs/sources**`, (route) =>
    route.fulfill({
      status: 200,
      json: { sources: mockActiveSources, total: mockActiveSources.length, page: 1, limit: 20 },
    }),
  )
  await page.route(`**/knowledge/${t}/docs`, (route) =>
    route.fulfill({ status: 200, json: { source: 'test', chunkCount: 3 } }),
  )
  await page.route(`**/knowledge/${t}/docs/**/approve`, (route) =>
    route.fulfill({ status: 200, json: { ok: true } }),
  )
  await page.route(`**/knowledge/${t}/docs/**/reject`, (route) =>
    route.fulfill({ status: 200, json: { ok: true } }),
  )
  await page.route(`**/knowledge/${t}/docs/**/preview`, (route) =>
    route.fulfill({ status: 200, json: { chunks: [] } }),
  )

  // Patients
  await page.route(`**/admin/${t}/patients**`, (route) =>
    route.fulfill({ status: 200, json: { profiles: mockPatients } }),
  )
  await page.route(`**/admin/${t}/gdpr/**`, (route) =>
    route.fulfill({
      status: 200,
      json: { deleted: { appointments: 2, profile: 1, waitlist: 0, feedback: 1, sessions: 3 } },
    }),
  )

  // Payments (TASK-08)
  await page.route(`**/admin/${t}/payments**`, (route) =>
    route.fulfill({ status: 200, json: { data: mockPayments, total: mockPayments.length, page: 1, limit: 20 } }),
  )
  await page.route(`**/admin/${t}/payments/*/settle-balance`, (route) =>
    route.fulfill({ status: 200, json: { data: mockPayments[0] } }),
  )
}

// ─── Chat mocks ───────────────────────────────────────────────────────────────

export async function setupChatMocks(page: Page, tenant: string): Promise<void> {
  const t = tenant

  // Tenant config (public endpoint)
  await page.route(`**/tenant/${t}`, (route) =>
    route.fulfill({ status: 200, json: mockTenantConfig }),
  )

  // Auth
  await page.route(`**/auth/login`, (route) =>
    route.fulfill({ status: 200, json: { accessToken: MOCK_JWT } }),
  )

  // Chat stream — returns a minimal SSE response
  await page.route(`**/chat/${t}`, (route) =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'x-rag-sources': '' },
      body: 'data: {"delta":"Olá! Como posso ajudar?","done":false}\n\ndata: {"delta":"","done":true}\n\n',
    }),
  )

  // Feedback
  await page.route(`**/feedback/${t}`, (route) =>
    route.fulfill({ status: 200, json: { ok: true } }),
  )
}
