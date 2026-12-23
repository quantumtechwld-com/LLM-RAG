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
  E2E_FIXED_NOW,
  mockWhatsAppConversations,
  type MockWhatsAppConversation,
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

export async function setupAdminMocks(page: Page, tenant: string, options: { whatsappEnabled?: boolean } = {}): Promise<void> {
  const t = tenant
  let calendarConnected = true
  let whatsappEnabled = options.whatsappEnabled ?? true
  const payments = structuredClone(mockPayments) as Array<(typeof mockPayments)[number] & { balancePaidAt?: string }>
  const conversations: MockWhatsAppConversation[] = structuredClone(mockWhatsAppConversations)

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

  // Batch Google Calendar connections (catalog initial load)
  await page.route(`**/admin/${t}/calendar/professionals`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    return route.fulfill({
      status: 200,
      json: {
        data: calendarConnected
          ? [
              {
                professionalId: 'professional-ana',
                connected: true,
                email: 'ana.calendar@example.com',
                emailVerified: true,
                connectedAt: '2026-12-01T10:00:00.000Z',
              },
            ]
          : [],
        error: null,
      },
    })
  })

  // Individual Google Calendar connections
  await page.route(`**/admin/${t}/calendar/professionals/**`, async (route) => {
    const request = route.request()
    const requestUrl = new URL(request.url())
    const pathSegments = requestUrl.pathname.split('/').filter(Boolean)

    // The catalog loads all connection statuses in one request. Keep this
    // before the individual route handling so the batch URL is not treated as
    // a professional id.
    if (request.method() === 'GET' && pathSegments[pathSegments.length - 1] === 'professionals') {
      return route.fulfill({
        status: 200,
        json: {
          data: calendarConnected
            ? [
                {
                  professionalId: 'professional-ana',
                  connected: true,
                  email: 'ana.calendar@example.com',
                  emailVerified: true,
                  connectedAt: '2026-12-01T10:00:00.000Z',
                },
              ]
            : [],
          error: null,
        },
      })
    }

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
    route.fulfill({ status: 200, json: { data: payments, total: payments.length, page: 1, limit: 20 } }),
  )
  await page.route(`**/admin/${t}/payments/*/settle-balance`, async (route) => {
    const paymentPath = new URL(route.request().url()).pathname.split('/').filter(Boolean)
    const paymentId = paymentPath[paymentPath.length - 2]
    const payment = payments.find((item) => item._id === paymentId)
    if (!payment) return route.fulfill({ status: 404, json: { error: { message: 'Pagamento não encontrado' } } })
    payment.balancePaidAt = E2E_FIXED_NOW
    return route.fulfill({ status: 200, json: { data: payment } })
  })

  // P1.6 — WhatsApp human handoff. State is kept in the mock to exercise the
  // same master-detail transitions as the real API.
  await page.route(`**/admin/${t}/conversations`, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const filter = url.searchParams.get('status')
    const filtered = filter ? conversations.filter((item) => item.handoffStatus === filter) : conversations
    if (request.method() === 'GET') {
      return route.fulfill({ status: 200, json: { tenant: t, conversations: filtered, total: filtered.length, page: 1, limit: 20 } })
    }
    return route.fulfill({ status: 405, json: { error: { message: 'Método não suportado' } } })
  })
  await page.route(`**/admin/${t}/conversations/*`, async (route) => {
    const request = route.request()
    const segments = new URL(request.url()).pathname.split('/').filter(Boolean)
    const isDetailGet = request.method() === 'GET'
    const sessionId = decodeURIComponent(segments[segments.length - (isDetailGet ? 1 : 2)] ?? '')
    const action = isDetailGet ? '' : segments[segments.length - 1]
    // The fixture contains one conversation; keeping the lookup tolerant of URL
    // encoding differences makes the mock exercise the UI contract, not routing.
    const conversation = conversations.find((item) => item.sessionId === sessionId) ?? conversations[0]
    if (!conversation) return route.fulfill({ status: 404, json: { error: { message: 'Conversa não encontrada' } } })
    if (request.method() === 'GET') return route.fulfill({ status: 200, json: { tenant: t, conversation } })
    if (action === 'claim') {
      conversation.handoffStatus = 'human_active'
      conversation.handoffPausedUntil = '2026-12-18T18:00:00.000Z'
      return route.fulfill({ status: 200, json: { conversation } })
    }
    if (action === 'resume-bot') {
      conversation.handoffStatus = 'bot'
      delete conversation.handoffPausedUntil
      return route.fulfill({ status: 200, json: { conversation } })
    }
    if (action === 'messages') {
      if (!whatsappEnabled) return route.fulfill({ status: 502, json: { error: { message: 'WhatsApp está desactivado; nenhuma mensagem foi enviada' } } })
      const payload = request.postDataJSON() as { body: string }
      conversation.messages.push({ role: 'assistant', content: payload.body, senderType: 'human', actor: 'recepcao@e2e.test' })
      conversation.lastMessage = conversation.messages[conversation.messages.length - 1]
      return route.fulfill({ status: 201, json: { delivered: true, messageSids: ['SM-e2e-human'] } })
    }
    return route.fulfill({ status: 405, json: { error: { message: 'Método não suportado' } } })
  })
  // Explicit action routes keep the state-transition mocks independent from
  // URL encoding details in session IDs.
  await page.route(`**/admin/${t}/conversations/*/claim`, async (route) => {
    const conversation = conversations[0]
    conversation.handoffStatus = 'human_active'
    conversation.handoffPausedUntil = '2026-12-18T18:00:00.000Z'
    return route.fulfill({ status: 200, json: { conversation } })
  })
  await page.route(`**/admin/${t}/conversations/*/resume-bot`, async (route) => {
    const conversation = conversations[0]
    conversation.handoffStatus = 'bot'
    delete conversation.handoffPausedUntil
    return route.fulfill({ status: 200, json: { conversation } })
  })
  await page.route(`**/admin/${t}/conversations/*/messages`, async (route) => {
    if (!whatsappEnabled) return route.fulfill({ status: 502, json: { error: { message: 'WhatsApp está desactivado; nenhuma mensagem foi enviada' } } })
    const conversation = conversations[0]
    const payload = route.request().postDataJSON() as { body: string }
    conversation.messages.push({ role: 'assistant', content: payload.body, senderType: 'human', actor: 'recepcao@e2e.test' })
    conversation.lastMessage = conversation.messages[conversation.messages.length - 1]
    return route.fulfill({ status: 201, json: { delivered: true, messageSids: ['SM-e2e-human'] } })
  })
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
