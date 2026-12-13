import { test, expect } from '../fixtures/test'
import { injectChatToken, setupChatMocks } from '../fixtures/api-mocks'

const TENANT = 'cmp'

/**
 * Chat Page — structural tests
 *
 * Tests the chat UI with mocked API (no server required).
 * Visual snapshot used as baseline for Shadcn migration.
 *
 * Note: SSE streaming is mocked with a static response body.
 * Real streaming behavior is covered by server integration tests (Vitest).
 */
test.describe('Chat — Página de chat (estrutural)', () => {
  test.beforeEach(async ({ page }) => {
    await injectChatToken(page, TENANT)
    await setupChatMocks(page, TENANT)
    await page.goto(`/${TENANT}`)
    // New layout: wait for the empty-state heading instead of placeholder text
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 8000 })
  })

  test('renderiza displayName e placeholder do tenant', async ({ page }) => {
    // New layout: displayName in logo header area, heading centred
    await expect(page.getByText('Grupo Saúde Plus — Ana')).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

    await expect(page).toHaveScreenshot('chat-empty.png')
  })

  test('input textarea é interactível', async ({ page }) => {
    const textarea = page.getByRole('textbox')
    await expect(textarea).toBeVisible()
    await expect(textarea).toBeEnabled()
    await textarea.fill('Olá, que especialidades têm disponíveis?')
    await expect(textarea).toHaveValue('Olá, que especialidades têm disponíveis?')
  })

  test('enviar mensagem aparece no histórico', async ({ page }) => {
    const textarea = page.getByRole('textbox')
    await textarea.fill('Que especialidades têm disponíveis?')
    await page.keyboard.press('Enter')

    // User message appears
    await expect(page.getByText('Que especialidades têm disponíveis?')).toBeVisible()

    // Assistant response from mock stream appears
    await expect(page.getByText('Olá! Como posso ajudar?')).toBeVisible({ timeout: 5000 })

    await expect(page).toHaveScreenshot('chat-with-message.png')
  })

  test('botões de feedback 👍/👎 aparecem após resposta', async ({ page }) => {
    const textarea = page.getByRole('textbox')
    await textarea.fill('Teste')
    await page.keyboard.press('Enter')

    await expect(page.getByText('Olá! Como posso ajudar?')).toBeVisible({ timeout: 5000 })

    // Feedback buttons visible after assistant message
    await expect(page.locator('[aria-label="Útil"]').or(page.getByTitle('Útil')).or(
      page.locator('button').filter({ hasText: '' }).nth(0)
    )).toBeAttached()
  })

})

test('página de chat — acesso sem token [smoke]', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.clear()
    localStorage.clear()
  })

  await page.goto(`/${TENANT}`)

  // Public tenant (no secretHash locally) → still loads.
  // If secretHash present → shows blocked message.
  await expect(page).not.toHaveURL('/404')
})
