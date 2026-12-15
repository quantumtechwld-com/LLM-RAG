import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { WaitlistHumanFollowUpIndicator } from './WaitlistHumanFollowUpIndicator'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

afterEach(() => {
  cleanup()
})

describe('WaitlistHumanFollowUpIndicator', () => {
  it('clearly marks entries that need human follow-up', () => {
    render(<WaitlistHumanFollowUpIndicator required />)

    expect(screen.getByText('admin.waitlist.human_follow_up_required')).toBeTruthy()
  })

  it('provides an accessible neutral state when human follow-up is not required', () => {
    render(<WaitlistHumanFollowUpIndicator required={false} />)

    expect(
      screen.getByLabelText('admin.waitlist.human_follow_up_not_required'),
    ).toBeTruthy()
  })
})
