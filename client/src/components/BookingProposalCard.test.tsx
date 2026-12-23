import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { BookingProposalCard } from './BookingProposalCard'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

afterEach(() => cleanup())

describe('BookingProposalCard', () => {
  it('shows specialty, unit and address from the structured proposal', () => {
    render(
      <BookingProposalCard
        proposal={{
          id: 'proposal-1',
          resumo: {
            servico: 'Primeira consulta',
            profissional: 'Dr. Ricardo Oli',
            especialidade: 'Cardiologia',
            unidade: 'Unidade Central',
            morada: 'Rua Teste, 1',
            data: '2027-01-11',
            hora: '09:00',
          },
        }}
        locale="pt-PT"
        busy={false}
        expired={false}
        error={null}
        onConfirm={() => undefined}
        onAlter={() => undefined}
      />,
    )

    expect(screen.getByText('Cardiologia')).toBeTruthy()
    expect(screen.getByText('Unidade Central')).toBeTruthy()
    expect(screen.getByText('Rua Teste, 1')).toBeTruthy()
  })
})
