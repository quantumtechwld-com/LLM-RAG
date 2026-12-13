import { test, expect } from '../fixtures/test'
import { injectAdminToken, setupAdminMocks } from '../fixtures/api-mocks'

const TENANT = 'cmp'

test.describe('Admin — Calendar views (Dashboard)', () => {
  test.beforeEach(async ({ page }) => {
    await injectAdminToken(page, TENANT)
    await setupAdminMocks(page, TENANT)
    await page.goto(`/${TENANT}/admin`)
    // Wait for sidebar nav, then wait for the calendar view buttons to render
    await expect(page.getByRole('button', { name: 'Consultas' })).toBeVisible({ timeout: 25000 })
    await expect(page.getByRole('button', { name: /Mês/i }).first()).toBeVisible({ timeout: 10000 })
  })

  // ── View selector ───────────────────────────────────────────────────────────

  test('dashboard renders calendar with all 4 view buttons', async ({ page }) => {
    // View selector buttons must all be present
    await expect(page.getByRole('button', { name: /Mês/i }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: /Semana/i }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: /Dia/i }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: /Agenda/i }).first()).toBeVisible()

    await expect(page).toHaveScreenshot('calendar-month-view.png')
  })

  // ── Week view ───────────────────────────────────────────────────────────────

  test('week view shows time slots 08:00–20:00', async ({ page }) => {
    await page.getByRole('button', { name: /Semana/i }).first().click()
    await expect(page.getByText('08:00').first()).toBeVisible()
    await expect(page.getByText('20:00').first()).toBeVisible()

    await expect(page).toHaveScreenshot('calendar-week-view.png')
  })

  // ── Day view ────────────────────────────────────────────────────────────────

  test('day view shows time slots', async ({ page }) => {
    await page.getByRole('button', { name: /Dia/i }).first().click()
    await expect(page.getByText('08:00').first()).toBeVisible()

    await expect(page).toHaveScreenshot('calendar-day-view.png')
  })

  // ── Agenda view ─────────────────────────────────────────────────────────────

  test('agenda view shows appointment list', async ({ page }) => {
    await page.getByRole('button', { name: /Agenda/i }).first().click()
    // Fixture dates are anchored to the structural clock and stay inside the 30-day agenda window.
    await expect(page.getByText('Ana Teste').first()).toBeVisible()

    await expect(page).toHaveScreenshot('calendar-agenda-view.png')
  })

  // ── Detail dialog ───────────────────────────────────────────────────────────

  test('clicking appointment in agenda view opens detail dialog', async ({ page }) => {
    await page.getByRole('button', { name: /Agenda/i }).first().click()
    await expect(page.getByText('Ana Teste').first()).toBeVisible()

    // Click the row for Ana Teste
    await page.getByText('Ana Teste').first().click()

    // Dialog should appear with appointment detail title
    await expect(page.getByRole('alertdialog')).toBeVisible()
    await expect(page.getByText('Detalhe da marcação')).toBeVisible()
    await expect(page.getByText('+351 900 000 001')).toBeVisible()
  })

  // ── Navigation ──────────────────────────────────────────────────────────────

  test('prev/next month navigation works', async ({ page }) => {
    // Navigate forward one month via the next-period button (icon-only, matched by position)
    const nextBtn = page.getByRole('button', { name: /[Pp]er[ií]odo|[Pp]eriod|[Ss]iguiente|[Ss]eguinte/i }).last()
    await nextBtn.click()
    // Today button appears (we're no longer on current period)
    await expect(page.getByRole('button', { name: /Hoje|Today|Hoy/i })).toBeVisible()
    // Navigate back to today
    await page.getByRole('button', { name: /Hoje|Today|Hoy/i }).click()
    await expect(page.getByRole('button', { name: /Hoje|Today|Hoy/i })).not.toBeVisible()
  })
})
