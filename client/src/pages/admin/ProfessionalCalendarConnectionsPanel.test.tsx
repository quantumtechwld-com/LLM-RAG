import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  fetchCatalogProfessionals,
  fetchProfessionalCalendarConnection,
  revokeProfessionalCalendarConnection,
  startProfessionalCalendarConnection,
} from '@api/admin'
import { ProfessionalCalendarConnectionsPanel } from './ProfessionalCalendarConnectionsPanel'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('@api/admin', () => ({
  fetchCatalogProfessionals: vi.fn(),
  fetchProfessionalCalendarConnection: vi.fn(),
  revokeProfessionalCalendarConnection: vi.fn(),
  startProfessionalCalendarConnection: vi.fn(),
}))

const mockedFetchProfessionals = vi.mocked(fetchCatalogProfessionals)
const mockedFetchConnection = vi.mocked(fetchProfessionalCalendarConnection)
const mockedRevoke = vi.mocked(revokeProfessionalCalendarConnection)
const mockedStart = vi.mocked(startProfessionalCalendarConnection)

afterEach(() => {
  cleanup()
})

describe('ProfessionalCalendarConnectionsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockedFetchProfessionals.mockResolvedValue([
      { id: 'professional-ana', name: 'Dra. Ana', active: true },
      { id: 'professional-bruno', name: 'Dr. Bruno', active: true },
    ])
    mockedFetchConnection.mockImplementation(async (_tenant, id) =>
      id === 'professional-ana'
        ? {
            connected: true,
            email: 'ana.calendar@example.com',
            emailVerified: true,
            connectedAt: '2026-12-01T10:00:00.000Z',
          }
        : null,
    )
    mockedRevoke.mockResolvedValue()
  })

  it('shows each professional, the verified Google email, and the privacy note', async () => {
    render(<ProfessionalCalendarConnectionsPanel tenant="tenant-one" />)

    expect(await screen.findByText('Dra. Ana')).toBeTruthy()
    expect(screen.getByText('Dr. Bruno')).toBeTruthy()
    expect(screen.getByText('ana.calendar@example.com')).toBeTruthy()
    expect(screen.getByText('admin.knowledge.calendar_email_verified')).toBeTruthy()
    expect(screen.getByText('admin.knowledge.calendar_privacy_note')).toBeTruthy()
    expect(screen.getByText('admin.knowledge.calendar_disconnected')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'admin.knowledge.calendar_connect' }).hasAttribute('disabled')).toBe(false)
  })

  it('keeps the connect action enabled when a status lookup fails', async () => {
    mockedFetchConnection.mockRejectedValue(new Error('status lookup failed'))
    render(<ProfessionalCalendarConnectionsPanel tenant="tenant-one" />)

    const connectButtons = await screen.findAllByRole('button', {
      name: 'admin.knowledge.calendar_connect',
    })
    expect(connectButtons).toHaveLength(2)
    expect(connectButtons[0].hasAttribute('disabled')).toBe(false)
    expect(screen.getAllByText('admin.knowledge.calendar_status_unavailable')).toHaveLength(2)
  })

  it('requires confirmation and displays pending remote revocation without claiming it is complete', async () => {
    const user = userEvent.setup()
    let anaStatusReads = 0
    mockedFetchConnection.mockImplementation(async (_tenant, id) => {
      if (id !== 'professional-ana') return null
      anaStatusReads += 1
      if (anaStatusReads > 1) return { status: 'revocation_pending', connected: false }
      return {
        connected: true,
        email: 'ana.calendar@example.com',
        emailVerified: true,
        connectedAt: '2026-12-01T10:00:00.000Z',
      }
    })
    render(<ProfessionalCalendarConnectionsPanel tenant="tenant-one" />)

    await user.click(await screen.findByRole('button', { name: 'admin.knowledge.calendar_revoke' }))
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'admin.knowledge.calendar_confirm_revoke' }))

    await waitFor(() => {
      expect(mockedRevoke).toHaveBeenCalledWith('tenant-one', 'professional-ana')
      expect(screen.getByText('admin.knowledge.calendar_revocation_pending')).toBeTruthy()
    })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByText('admin.knowledge.calendar_revocation_pending_help')).toBeTruthy()
    expect(screen.queryByText('ana.calendar@example.com')).toBeNull()
  })

  it('does not redirect to an untrusted OAuth URL', async () => {
    const user = userEvent.setup()
    mockedStart.mockResolvedValue({
      authorizationUrl: 'https://attacker.example/oauth',
      expiresAt: '2026-12-01T10:05:00.000Z',
    })
    render(<ProfessionalCalendarConnectionsPanel tenant="tenant-one" />)

    await user.click(await screen.findByRole('button', { name: 'admin.knowledge.calendar_connect' }))

    await waitFor(() => {
      expect(mockedStart).toHaveBeenCalledWith('tenant-one', 'professional-bruno')
      expect(screen.getByRole('alert').textContent).toContain('admin.knowledge.calendar_action_error')
    })
  })
})
