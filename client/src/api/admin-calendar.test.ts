import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiFetch } from './http'
import {
  fetchProfessionalCalendarConnections,
  fetchProfessionalCalendarConnection,
  revokeProfessionalCalendarConnection,
  startProfessionalCalendarConnection,
  setProfessionalCalendarAvailability,
} from './admin'

vi.mock('./http', () => ({
  apiFetch: vi.fn(),
  readJsonResponse: async (response: Response) => {
    const text = await response.text()
    if (!text.trim()) return null
    try {
      return JSON.parse(text) as unknown
    } catch {
      return null
    }
  },
}))

const mockedApiFetch = vi.mocked(apiFetch)
const tenant = 'tenant-one'
const professionalId = 'professional-1'
const status = {
  connected: true,
  email: 'calendar@example.com',
  emailVerified: true,
  connectedAt: '2026-12-01T10:00:00.000Z',
}

describe('professional Google Calendar API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('loads all Calendar statuses through one batch request', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response(JSON.stringify({ data: [{ professionalId, ...status }], error: null }), {
        status: 200,
      }),
    )

    await expect(fetchProfessionalCalendarConnections(tenant)).resolves.toEqual([
      { professionalId, ...status },
    ])
    expect(mockedApiFetch).toHaveBeenCalledWith(
      tenant,
      `/api/admin/${tenant}/calendar/professionals`,
      'admin',
    )
  })

  it('does not throw JSON syntax errors for empty or HTML error bodies', async () => {
    mockedApiFetch.mockResolvedValue(new Response('<html>503</html>', { status: 503 }))

    await expect(fetchProfessionalCalendarConnections(tenant)).rejects.toThrow(
      'Erro ao carregar ligações ao Google Calendar: 503',
    )
  })

  it('treats a 404 status response as disconnected', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: null,
          error: {
            code: 'CALENDAR_NOT_CONNECTED',
            message: 'Calendar não ligado para este profissional.',
          },
        }),
        { status: 404, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    await expect(fetchProfessionalCalendarConnection(tenant, professionalId)).resolves.toBeNull()
    expect(mockedApiFetch).toHaveBeenCalledWith(
      tenant,
      `/api/admin/${tenant}/calendar/professionals/${professionalId}`,
      'admin',
    )
  })

  it('loads the verified Google account from the envelope', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response(JSON.stringify({ data: status, error: null }), { status: 200 }),
    )

    await expect(fetchProfessionalCalendarConnection(tenant, professionalId)).resolves.toEqual(status)
  })

  it('starts an individual OAuth flow with POST', async () => {
    const data = {
      authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      expiresAt: '2026-12-01T10:05:00.000Z',
    }
    mockedApiFetch.mockResolvedValue(new Response(JSON.stringify({ data, error: null }), { status: 200 }))

    await expect(startProfessionalCalendarConnection(tenant, professionalId)).resolves.toEqual(data)
    expect(mockedApiFetch).toHaveBeenCalledWith(
      tenant,
      `/api/admin/${tenant}/calendar/professionals/${professionalId}/connect`,
      'admin',
      { method: 'POST' },
    )
  })

  it('revokes an individual connection with DELETE', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response(JSON.stringify({ data: { revoked: true }, error: null }), { status: 200 }),
    )

    await expect(revokeProfessionalCalendarConnection(tenant, professionalId)).resolves.toBeUndefined()
    expect(mockedApiFetch).toHaveBeenCalledWith(
      tenant,
      `/api/admin/${tenant}/calendar/professionals/${professionalId}`,
      'admin',
      { method: 'DELETE' },
    )
  })

  it('toggles external availability with an explicit PATCH', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response(JSON.stringify({ data: { enabled: true }, error: null }), { status: 200 }),
    )

    await expect(setProfessionalCalendarAvailability(tenant, professionalId, true)).resolves.toEqual({
      enabled: true,
    })
    expect(mockedApiFetch).toHaveBeenCalledWith(
      tenant,
      `/api/admin/${tenant}/calendar/professionals/${professionalId}/availability`,
      'admin',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      },
    )
  })
})
