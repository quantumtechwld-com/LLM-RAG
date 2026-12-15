import { expect, test } from '../fixtures/test'
import { injectAdminToken, setupAdminMocks } from '../fixtures/api-mocks'

const TENANT = 'cmp'

test.describe('Admin — Google Calendar connections', () => {
  test('handles the OAuth callback safely, refreshes statuses, and revokes an individual connection', async ({ page }) => {
    await injectAdminToken(page, TENANT)
    await setupAdminMocks(page, TENANT)
    await page.goto(`/${TENANT}/admin?googleCalendar=connected&keep=1`)

    await expect(page.getByText('Google Calendar por profissional')).toBeVisible()
    await expect(page.getByText('ana.calendar@example.com')).toBeVisible()
    await expect(page.getByText('Email Google verificado')).toBeVisible()
    await expect(page.getByText(/Por padrão, os eventos usam o título genérico/i)).toBeVisible()
    await expect(page).not.toHaveURL(/\?/)

    await page.getByRole('button', { name: 'Revogar' }).click()
    await expect(page.getByRole('alertdialog')).toBeVisible()
    await page.getByRole('button', { name: 'Revogar ligação' }).click()

    const anaRow = page.getByRole('row').filter({ hasText: 'Dra. Ana' })
    await expect(anaRow.getByText('Desligado')).toBeVisible()
    await expect(page.getByText('ana.calendar@example.com')).not.toBeVisible()
  })
})
