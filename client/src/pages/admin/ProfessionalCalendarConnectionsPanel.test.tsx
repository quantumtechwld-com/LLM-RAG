import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  fetchCatalogProfessionals,
  fetchProfessionalCalendarConnections,
  fetchProfessionalCalendarConnection,
  revokeProfessionalCalendarConnection,
  startProfessionalCalendarConnection,
  setProfessionalCalendarAvailability,
} from '@api/admin'
import { ProfessionalCalendarConnectionsPanel } from './ProfessionalCalendarConnectionsPanel'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('@api/admin', () => ({
  fetchCatalogProfessionals: vi.fn(),
  fetchProfessionalCalendarConnections: vi.fn(),
  fetchProfessionalCalendarConnection: vi.fn(),
  revokeProfessionalCalendarConnection: vi.fn(),
  startProfessionalCalendarConnection: vi.fn(),
  setProfessionalCalendarAvailability: vi.fn(),
}))

const mockedFetchProfessionals = vi.mocked(fetchCatalogProfessionals)
const mockedFetchConnections = vi.mocked(fetchProfessionalCalendarConnections)
const mockedFetchConnection = vi.mocked(fetchProfessionalCalendarConnection)
const mockedRevoke = vi.mocked(revokeProfessionalCalendarConnection)
const mockedStart = vi.mocked(startProfessionalCalendarConnection)
const mockedToggleAvailability = vi.mocked(setProfessionalCalendarAvailability)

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
    mockedFetchConnections.mockResolvedValue([
      {
        professionalId: 'professional-ana',
        connected: true,
        email: 'ana.calendar@example.com',
        emailVerified: true,
        connectedAt: '2026-12-01T10:00:00.000Z',
      },
    ])
    mockedFetchConnection.mockResolvedValue(null)
    mockedRevoke.mockResolvedValue()
    mockedToggleAvailability.mockResolvedValue({ enabled: true })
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
    expect(mockedFetchConnections).toHaveBeenCalledTimes(1)
    expect(mockedFetchConnection).not.toHaveBeenCalled()
  })

  it('keeps the connect action enabled when a status lookup fails', async () => {
    mockedFetchConnections.mockRejectedValue(new Error('status lookup failed'))
    render(<ProfessionalCalendarConnectionsPanel tenant="tenant-one" />)

    const connectButtons = await screen.findAllByRole('button', {
      name: 'admin.knowledge.calendar_connect',
    })
    expect(connectButtons).toHaveLength(2)
    expect(connectButtons[0].hasAttribute('disabled')).toBe(false)
    expect(screen.getAllByText('admin.knowledge.calendar_status_unavailable')).toHaveLength(2)
  })

  it('allows enabling Calendar availability per connected professional', async () => {
    const user = userEvent.setup()
    render(<ProfessionalCalendarConnectionsPanel tenant="tenant-one" />)

    await user.click(await screen.findByRole('button', {
      name: 'admin.knowledge.calendar_availability_enable',
    }))

    expect(mockedToggleAvailability).toHaveBeenCalledWith('tenant-one', 'professional-ana', true)
  })

  it('requires confirmation and displays pending remote revocation without claiming it is complete', async () => {
    const user = userEvent.setup()
    mockedRevoke.mockImplementation(async () => {
      mockedFetchConnection.mockResolvedValue({ status: 'revocation_pending', connected: false })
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
