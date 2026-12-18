import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiFetch } from './http'
import {
  fetchProfessionalCalendarConnection,
  revokeProfessionalCalendarConnection,
  startProfessionalCalendarConnection,
} from './admin'

vi.mock('./http', () => ({ apiFetch: vi.fn() }))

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
})
