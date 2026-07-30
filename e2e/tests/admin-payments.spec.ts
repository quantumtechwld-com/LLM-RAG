import { test, expect } from '../fixtures/test'
import { injectAdminToken, setupAdminMocks } from '../fixtures/api-mocks'

const TENANT = 'cmp'

/**
 * Admin — Tab Pagamentos (TASK-08) structural tests.
 * All API calls are mocked — no Docker required.
 */
test.describe('Admin — Tab Pagamentos', () => {
  test.beforeEach(async ({ page }) => {
    await injectAdminToken(page, TENANT)
    await setupAdminMocks(page, TENANT)
    await page.goto(`/${TENANT}/admin`)
    await expect(page.getByRole('button', { name: 'Consultas' })).toBeVisible({ timeout: 25000 })
  })

  test('tab Pagamentos — aparece na sidebar e renderiza tabela', async ({ page }) => {
    await page.getByRole('button', { name: 'Pagamentos' }).click()

    // Tabela com colunas esperadas
    await expect(page.getByRole('columnheader', { name: 'Data' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'Método' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'Valor' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'Estado' })).toBeVisible()

    // Fixture data — 3 pagamentos mockados
    await expect(page.getByText('€50,00')).toBeVisible()
    await expect(page.getByText('€25,00')).toBeVisible()
    await expect(page.getByText('€45,00')).toBeVisible()

    // Status badges
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: 'paid' })).toBeVisible()
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: 'pending' })).toBeVisible()
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: 'failed' })).toBeVisible()

    await expect(page).toHaveScreenshot('tab-pagamentos.png')
  })

  test('tab Pagamentos — filtro de estado presente', async ({ page }) => {
    await page.getByRole('button', { name: 'Pagamentos' }).click()
    // The status filter select is visible
    await expect(page.getByText('Todos')).toBeVisible()
  })

  test('tab Pagamentos — botão liquidar saldo abre AlertDialog e confirma', async ({ page }) => {
    await page.getByRole('button', { name: 'Pagamentos' }).click()

    // pay-004 is a paid deposit — button should be visible
    await expect(page.getByRole('button', { name: 'Marcar como liquidado' })).toBeVisible()

    // Click the trigger button to open the AlertDialog
    await page.getByRole('button', { name: 'Marcar como liquidado' }).click()

    // AlertDialog should appear with confirmation text
    await expect(page.getByText('Confirmar liquidação')).toBeVisible()
    await expect(page.getByText('Confirma que o saldo em dívida')).toBeVisible()

    // Confirm the action
    await page.getByRole('button', { name: 'Confirmar liquidação' }).click()

    // After settle, the success message should appear
    await expect(page.getByText('Saldo marcado como liquidado.')).toBeVisible({ timeout: 5000 })
  })
})
