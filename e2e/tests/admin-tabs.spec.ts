import { test, expect } from '../fixtures/test'
import { injectAdminToken, setupAdminMocks } from '../fixtures/api-mocks'

const TENANT = 'cmp'

/**
 * Admin Dashboard — Sidebar nav tests
 *
 * All nav items tested with mocked API (no Docker required).
 * Visual snapshots generated on first run → used as baseline for Shadcn migration.
 *
 * To regenerate all baselines after an intentional UI change:
 *   npx playwright test --update-snapshots
 *
 * To regenerate a specific test:
 *   npx playwright test admin-tabs --update-snapshots
 */
test.describe('Admin — Dashboard tabs', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    const superAdminTests = new Set([
      'tab Conhecimento — sub-tab Rascunhos carrega',
      'tab Conhecimento — sub-tab Fontes Activas carrega',
    ])
    const role = superAdminTests.has(testInfo.title) ? 'super_admin' : 'knowledge_manager'
    await injectAdminToken(page, TENANT, role)
    await setupAdminMocks(page, TENANT)
    await page.goto(`/${TENANT}/admin`)
    // Wait for Vite to finish pre-bundling new modules on first load (can take >8s)
    // then wait for the sidebar nav to be visible
    await expect(page.getByRole('button', { name: 'Consultas' })).toBeVisible({ timeout: 25000 })
  })

  // ── Tab: Consultas ──────────────────────────────────────────────────────────

  test('tab Consultas — colunas e badges de status', async ({ page }) => {
    // Dashboard é a tab por defeito — navegar explicitamente para Consultas
    await page.getByRole('button', { name: 'Consultas' }).click()
    await expect(page.getByRole('columnheader', { name: 'Paciente' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'Data/Hora' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'Profissional' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'Unidade' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'Status' })).toBeVisible()

    // Fixture data visible
    await expect(page.getByText('Ana Teste')).toBeVisible()
    await expect(page.getByText('Bruno Teste')).toBeVisible()
    await expect(page.getByText('Carla Teste')).toBeVisible()
    await expect(page.getByText('David Teste')).toBeVisible()

    // All 4 status badges rendered — target badge spans, not action buttons
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: 'Agendada' })).toBeVisible()
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: 'Atendida' })).toBeVisible()
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: 'Falta' })).toBeVisible()
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: 'Cancelada' })).toBeVisible()

    // NoShow risk badges
    await expect(page.getByText('Risco Médio')).toBeVisible()
    await expect(page.getByText('Alto').first()).toBeVisible()

    await expect(page).toHaveScreenshot('tab-consultas.png')
  })

  test('tab Consultas — botão Actualizar presente', async ({ page }) => {
    await page.getByRole('button', { name: 'Consultas' }).click()
    await expect(page.getByRole('button', { name: 'Actualizar' })).toBeVisible()
  })

  // ── Tab: Lista de Espera ────────────────────────────────────────────────────

  test('tab Lista de Espera — dados e badges de estado', async ({ page }) => {
    await page.getByRole('button', { name: 'Lista de Espera' }).click()
    await expect(page.getByText('Eva Teste')).toBeVisible()
    await expect(page.getByText('Fernando Teste')).toBeVisible()
    await expect(page.getByText('Gisela Teste')).toBeVisible()

    // Waitlist status badges
    await expect(page.getByText('À espera')).toBeVisible()
    await expect(page.getByText('Notificado')).toBeVisible()
    await expect(page.getByText('Marcado')).toBeVisible()
    await expect(page.getByText('Requer acompanhamento humano')).toBeVisible()

    await expect(page).toHaveScreenshot('tab-espera.png')
  })

  // ── Tab: Analytics ──────────────────────────────────────────────────────────

  test('tab Analytics — métricas visíveis', async ({ page }) => {
    await page.getByRole('button', { name: 'Analytics' }).click()
    // Numbers from mockAnalytics — use exact match to avoid ambiguity
    await expect(page.getByText('45', { exact: true })).toBeVisible()  // attended count
    await expect(page.getByText('7', { exact: true })).toBeVisible()   // waitlistCount

    await expect(page).toHaveScreenshot('tab-analytics.png')
  })

  // ── Tab: Feedback ───────────────────────────────────────────────────────────

  test('tab Feedback — items e filtro de gaps', async ({ page }) => {
    await page.getByRole('button', { name: 'Feedback' }).click()

    await expect(page.getByText('Qual o horário de funcionamento?')).toBeVisible()
    await expect(page.getByText('Têm consultas de alergologia?')).toBeVisible()

    // Gap indicator on second item (use first() to avoid strict mode on parent elements)
    await expect(page.getByText('Gap').first()).toBeVisible()

    await expect(page).toHaveScreenshot('tab-feedback.png')
  })

  // ── Tab: Base de Conhecimento ───────────────────────────────────────────────

  test('tab Conhecimento — tabela de preços carrega', async ({ page }) => {
    await page.getByRole('button', { name: 'Base de Conhecimento' }).click()

    // Price table — data is in <input value="..."> elements
    await expect(page.locator('input[value="Cardiologia"]')).toBeVisible()
    await expect(page.locator('input[value="Dermatologia"]')).toBeVisible()
    await expect(page.locator('input[value="80€"]')).toBeVisible()

    await expect(page).toHaveScreenshot('tab-conhecimento-precos.png')
  })

  test('tab Conhecimento — sub-tab Rascunhos carrega', async ({ page }) => {
    await page.getByRole('button', { name: 'Base de Conhecimento' }).click()
    await page.getByRole('button', { name: 'Rascunhos' }).click()

    await expect(page.getByText('Protocolo de Triagem 2026')).toBeVisible()

    await expect(page).toHaveScreenshot('tab-conhecimento-rascunhos.png')
  })

  test('tab Conhecimento — sub-tab Fontes Activas carrega', async ({ page }) => {
    await page.getByRole('button', { name: 'Base de Conhecimento' }).click()
    await page.getByRole('button', { name: 'Fontes Activas' }).click()

    await expect(page.getByText('Horários das Unidades')).toBeVisible()
    await expect(page.getByText('Especialidades Disponíveis')).toBeVisible()

    await expect(page).toHaveScreenshot('tab-conhecimento-fontes.png')
  })

  test('tab Conhecimento — Catálogo mostra ofertas na moeda do tenant', async ({ page }) => {
    await page.getByRole('button', { name: 'Base de Conhecimento' }).click()
    await page.getByRole('button', { name: 'Catálogo' }).click()

    await expect(page.getByText('Ofertas de serviços')).toBeVisible()
    await expect(page.getByText('Primeira consulta')).toBeVisible()
    await expect(page.getByText(/150,00/)).toBeVisible()
  })

  // ── Tab: Pacientes ──────────────────────────────────────────────────────────

  test('tab Pacientes — lista carrega e botão GDPR visível', async ({ page }) => {
    await page.getByRole('button', { name: 'Pacientes' }).click()

    await expect(page.getByText('Ana Teste')).toBeVisible()
    await expect(page.getByText('Bruno Teste')).toBeVisible()

    // GDPR delete button
    const deleteButtons = page.getByRole('button', { name: /Apagar dados/i })
    await expect(deleteButtons.first()).toBeVisible()

    await expect(page).toHaveScreenshot('tab-pacientes.png')
  })

  // ── Navegação completa ──────────────────────────────────────────────────────

  test('navegar por todas as tabs sem crash', async ({ page }) => {
    const tabs = [
      'Lista de Espera',
      'Analytics',
      'Feedback',
      'Base de Conhecimento',
      'Pacientes',
      'Consultas',
    ]
    for (const tab of tabs) {
      await page.getByRole('button', { name: tab }).click()
      // No error boundary / error message shown
      await expect(page.locator('text=Erro inesperado')).not.toBeVisible()
      await expect(page.locator('text=Something went wrong')).not.toBeVisible()
    }
  })
})
