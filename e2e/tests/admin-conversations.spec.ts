import { test, expect } from '../fixtures/test'
import { injectAdminToken, setupAdminMocks } from '../fixtures/api-mocks'

const TENANT = 'cmp'

test.describe('Admin — Atendimentos WhatsApp', () => {
  test('assume, mostra prazo, envia e encerra devolvendo ao assistente', async ({ page }) => {
    await injectAdminToken(page, TENANT, 'knowledge_manager')
    await setupAdminMocks(page, TENANT)
    await page.goto(`/${TENANT}/admin`)
    await page.getByRole('button', { name: 'Atendimentos' }).click()

    await expect(page.getByText('+351900000099')).toBeVisible()
    await expect(page.getByRole('button', { name: /A aguardar atendimento/ }).first()).toBeVisible()

    await page.getByRole('button', { name: /\+351900000099 A aguardar atendimento/ }).click()
    await expect(page.getByText('Áudio transcrito')).toBeVisible()
    await expect(page.getByText('Cardiologia')).toBeVisible()
    await page.getByRole('button', { name: 'Assumir atendimento' }).click()
    const activeStatus = page.locator('p').filter({ hasText: 'Atendimento humano' })
    await expect(activeStatus).toBeVisible()
    await expect(activeStatus).toContainText('até')

    await page.getByPlaceholder('Mensagem para o paciente').fill('A recepção confirma a sua consulta.')
    await page.getByRole('button', { name: 'Enviar' }).click()
    await expect(page.locator('.bg-blue-50').filter({ hasText: 'A recepção confirma a sua consulta.' })).toBeVisible()

    await page.getByRole('button', { name: 'Encerrar e devolver ao assistente' }).click()
    await expect(page.locator('p').filter({ hasText: 'Assistente' })).toBeVisible()
  })

  test('não confirma envio quando WHATSAPP_ENABLED=false', async ({ page }) => {
    await injectAdminToken(page, TENANT, 'knowledge_manager')
    await setupAdminMocks(page, TENANT, { whatsappEnabled: false })
    await page.goto(`/${TENANT}/admin`)
    await page.getByRole('button', { name: 'Atendimentos' }).click()
    await page.getByRole('button', { name: /\+351900000099 A aguardar atendimento/ }).click()
    await page.getByRole('button', { name: 'Assumir atendimento' }).click()
    await page.getByPlaceholder('Mensagem para o paciente').fill('Não deve ser enviada.')
    await page.getByRole('button', { name: 'Enviar' }).click()
    await expect(page.getByText(/WhatsApp está desactivado/)).toBeVisible()
    await expect(page.locator('.bg-blue-50').filter({ hasText: 'Não deve ser enviada.' })).toHaveCount(0)
  })
})
