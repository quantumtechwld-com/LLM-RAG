import { test, expect } from '@playwright/test'
import { setupAdminMocks } from '../fixtures/api-mocks'

const TENANT = 'cmp'

/**
 * Admin Login — structural tests
 *
 * Tests the passwordless email+OTP login form (F1a) WITHOUT a valid server.
 * Verifies that the UI renders correctly and handles interaction.
 * No real auth — mocks intercept /auth/admin/request-otp and /auth/admin/verify-otp.
 */
test.describe('Admin — Login form', () => {
  test('renders login page with all expected elements', async ({ page }) => {
    // No token injected — should show login form (email step)
    await setupAdminMocks(page, TENANT)
    await page.goto(`/${TENANT}/admin`)

    await expect(page.getByText('Painel de Administração')).toBeVisible()
    await expect(page.getByText('Introduza o seu email para receber um código de acesso.')).toBeVisible()
    await expect(page.getByLabel('Email')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Enviar código' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Enviar código' })).toBeDisabled()

    await expect(page).toHaveScreenshot('login-form.png')
  })

  test('enables submit button when email is typed', async ({ page }) => {
    await setupAdminMocks(page, TENANT)
    await page.goto(`/${TENANT}/admin`)

    await page.getByLabel('Email').fill('admin@example.com')
    await expect(page.getByRole('button', { name: 'Enviar código' })).toBeEnabled()
  })

  test('login success navigates to admin dashboard', async ({ page }) => {
    await setupAdminMocks(page, TENANT)
    await page.goto(`/${TENANT}/admin`)

    await page.getByLabel('Email').fill('admin@example.com')
    await page.getByRole('button', { name: 'Enviar código' }).click()

    // After requesting the code, the form advances to the code step
    await expect(page.getByLabel('Código de acesso')).toBeVisible({ timeout: 5000 })

    await page.getByLabel('Código de acesso').fill('123456')
    await page.getByRole('button', { name: 'Verificar' }).click()

    // After mock verification, admin dashboard sidebar nav should appear
    await expect(page.getByRole('button', { name: 'Consultas' })).toBeVisible({ timeout: 5000 })
  })

  test('login error shows message on failed auth [smoke]', async ({ page }) => {
    // [smoke] — requires real server; skip in structural mode
    await page.goto(`/${TENANT}/admin`)
    await page.getByLabel('Email').fill('admin@example.com')
    await page.getByRole('button', { name: 'Enviar código' }).click()

    await expect(page.getByLabel('Código de acesso')).toBeVisible({ timeout: 5000 })
    await page.getByLabel('Código de acesso').fill('000000')
    await page.getByRole('button', { name: 'Verificar' }).click()

    await expect(page.getByText('Código inválido ou expirado. Solicite um novo código.')).toBeVisible({ timeout: 5000 })
  })
})
