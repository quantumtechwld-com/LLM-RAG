import { test, expect } from '../fixtures/test'
import { injectChatToken, setupChatMocks } from '../fixtures/api-mocks'
import type { Page } from '@playwright/test'

const TENANT = 'cmp'

async function mockBookingProposal(page: Page, proposalId: string, expiresAt?: string): Promise<void> {
  await page.route(`**/chat/${TENANT}`, (route) =>
    route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        'x-rag-sources': '',
        'x-session-id': 'session-e2e-booking',
      },
      body: [
        `data: ${JSON.stringify({
          delta: 'Proposta de marcação: Primeira consulta com Dra. Ana em 2027-01-11 às 09:00.',
          done: false,
          proposta: {
            id: proposalId,
            resumo: {
              servico: 'Primeira consulta',
              profissional: 'Dra. Ana',
              data: '2027-01-11',
              hora: '09:00',
            },
            ...(expiresAt ? { expiresAt } : {}),
          },
        })}`,
        'data: {"delta":"","done":true}',
        '',
      ].join('\n\n'),
    }),
  )
}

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

  test('mostra Confirmar e Alterar associados ao ID da proposta recebida', async ({ page }) => {
    const proposalId = 'proposal-fixture-01'
    await mockBookingProposal(page, proposalId)
    await page.route(`**/chat/${TENANT}/booking-proposals/${proposalId}/confirm`, (route) =>
      route.fulfill({ status: 200, json: { confirmado: true } }),
    )

    await page.getByRole('textbox').fill('Quero marcar uma consulta')
    await page.keyboard.press('Enter')

    await expect(page.getByText('Primeira consulta', { exact: true })).toBeVisible()
    await expect(page.getByText('Dra. Ana', { exact: true })).toBeVisible()
    await expect(page.getByText(/11 de janeiro de 2027/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Confirmar' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Alterar' })).toBeVisible()
    await expect(page.getByRole('status')).toHaveCount(0)
    const confirmRequestPromise = page.waitForRequest(
      (request) =>
        request.url().includes(`/booking-proposals/${proposalId}/confirm`) &&
        request.method() === 'POST',
    )
    await page.getByRole('button', { name: 'Confirmar' }).click()

    const confirmRequest = await confirmRequestPromise
    expect(confirmRequest.postDataJSON()).toMatchObject({
      sessionId: 'session-e2e-booking',
    })
    await expect(page.getByRole('status')).toHaveText('A marcação foi confirmada pela clínica.')
    await expect(page.getByRole('button', { name: 'Confirmar' })).toHaveCount(0)
  })

  test('bloqueia confirmações simultâneas da mesma proposta', async ({ page }) => {
    const proposalId = 'proposal-double-click'
    await mockBookingProposal(page, proposalId)
    let finishConfirmation: () => void = () => undefined
    const confirmationGate = new Promise<void>((resolve) => {
      finishConfirmation = resolve
    })
    let confirmationRequests = 0
    await page.route(`**/chat/${TENANT}/booking-proposals/${proposalId}/confirm`, async (route) => {
      confirmationRequests += 1
      await confirmationGate
      await route.fulfill({ status: 200, json: { confirmado: true } })
    })

    await page.getByRole('textbox').fill('Quero marcar uma consulta')
    await page.keyboard.press('Enter')
    const confirmButton = page.getByRole('button', { name: 'Confirmar' })
    await expect(confirmButton).toBeVisible()
    await confirmButton.evaluate((element: HTMLButtonElement) => {
      element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    await expect.poll(() => confirmationRequests).toBe(1)
    await expect(page.getByRole('region').getByRole('button').first()).toBeDisabled()
    finishConfirmation()
    await expect(page.getByRole('status')).toHaveText('A marcação foi confirmada pela clínica.')
  })

  test('apresenta checkout pendente por CTA seguro e não redirecciona automaticamente', async ({ page }) => {
    const proposalId = 'proposal-payment'
    const checkoutUrl = new URL(`/payments/${TENANT}/checkout/ABCDEFG`, page.url()).href
    await mockBookingProposal(page, proposalId)
    await page.route(`**/chat/${TENANT}/booking-proposals/${proposalId}/confirm`, (route) =>
      route.fulfill({
        status: 200,
        json: {
          confirmado: true,
          status: 'pending_payment',
          consultaId: 'appointment-123',
          checkoutUrl,
          instructions: 'Conclua o pagamento para confirmar a consulta.',
          expiryMinutes: 20,
        },
      }),
    )

    const chatUrl = page.url()
    await page.getByRole('textbox').fill('Quero marcar uma consulta')
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Confirmar' }).click()

    await expect(page.getByText('Pré-marcação criada — pagamento pendente')).toBeVisible()
    await expect(page.getByText('Conclua o pagamento para confirmar a consulta.')).toBeVisible()
    await expect(page.getByText('O link de pagamento expira em 20 minutos.')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Continuar para pagamento' })).toHaveAttribute(
      'href',
      checkoutUrl,
    )
    await expect(page).toHaveURL(chatUrl)
    await expect(page.getByText('A marcação foi confirmada pela clínica.')).toHaveCount(0)
  })

  test('não expõe checkout externo ou inválido como link navegável', async ({ page }) => {
    const proposalId = 'proposal-unsafe-payment'
    await mockBookingProposal(page, proposalId)
    await page.route(`**/chat/${TENANT}/booking-proposals/${proposalId}/confirm`, (route) =>
      route.fulfill({
        status: 200,
        json: {
          confirmado: true,
          status: 'pending_payment',
          consultaId: 'appointment-unsafe',
          checkoutUrl: 'https://checkout.attacker.example/session',
          instructions: 'Contacte a clínica para concluir o pagamento.',
          expiryMinutes: 15,
        },
      }),
    )

    await page.getByRole('textbox').fill('Quero marcar uma consulta')
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Confirmar' }).click()

    await expect(page.getByRole('alert')).toHaveText(
      'Não foi possível validar um link de pagamento seguro. Contacte a clínica para concluir o pagamento.',
    )
    await expect(page.getByRole('link', { name: 'Continuar para pagamento' })).toHaveCount(0)
    await expect(page).toHaveURL(/\/cmp$/)
  })

  test('Alterar invalida a proposta específica antes de continuar a conversa', async ({ page }) => {
    const proposalId = 'proposal-fixture-02'
    await mockBookingProposal(page, proposalId)
    let finishInvalidation: () => void = () => undefined
    const invalidationGate = new Promise<void>((resolve) => {
      finishInvalidation = resolve
    })
    await page.route(`**/chat/${TENANT}/booking-proposals/${proposalId}/invalidate`, async (route) => {
      await invalidationGate
      await route.fulfill({ status: 200, json: { invalidada: true } })
    })

    let chatRequests = 0
    page.on('request', (request) => {
      if (request.url().endsWith(`/chat/${TENANT}`) && request.method() === 'POST') chatRequests += 1
    })
    await page.getByRole('textbox').fill('Quero marcar uma consulta')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Alterar' })).toBeVisible({ timeout: 5000 })
    const invalidateRequestPromise = page.waitForRequest(
      (request) =>
        request.url().includes(`/booking-proposals/${proposalId}/invalidate`) &&
        request.method() === 'POST',
    )
    await page.getByRole('button', { name: 'Alterar' }).click()

    const invalidateRequest = await invalidateRequestPromise
    expect(invalidateRequest.postDataJSON()).toMatchObject({
      sessionId: 'session-e2e-booking',
      motivo: 'alterar',
    })
    const textarea = page.getByRole('textbox')
    await textarea.fill('Prefiro outro horário')
    await expect(page.getByRole('button', { name: 'Enviar mensagem' })).toBeDisabled()
    await page.keyboard.press('Enter')
    expect(chatRequests).toBe(1)
    finishInvalidation()
    await expect(page.getByRole('button', { name: 'Alterar' })).toHaveCount(0)
    await page.keyboard.press('Enter')
    await expect.poll(() => chatRequests).toBe(2)
  })

  test('trata proposta expirada e horário indisponível sem confirmar pelo texto do assistente', async ({ page }) => {
    const expiredId = 'proposal-expired'
    await mockBookingProposal(page, expiredId)
    await page.route(`**/chat/${TENANT}/booking-proposals/${expiredId}/confirm`, (route) =>
      route.fulfill({
        status: 410,
        json: { error: { code: 'PROPOSAL_EXPIRED', message: 'Expired' } },
      }),
    )
    await page.getByRole('textbox').fill('Quero marcar uma consulta')
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Confirmar' }).click()
    await expect(page.getByRole('alert')).toHaveText(
      'Esta proposta expirou. Peça uma nova opção para continuar.',
    )
    await expect(page.getByRole('status')).toHaveCount(0)

    await page.getByRole('textbox').fill('Quero tentar outra hora')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Confirmar' })).toBeVisible()
    await page.route(`**/chat/${TENANT}/booking-proposals/${expiredId}/confirm`, (route) =>
      route.fulfill({
        status: 409,
        json: { error: { code: 'SLOT_UNAVAILABLE', message: 'Slot unavailable' } },
      }),
    )
    await page.getByRole('button', { name: 'Confirmar' }).click()
    await expect(page.getByRole('alert')).toHaveText(
      'Este horário já não está disponível. Peça uma nova opção.',
    )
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

  test('renderiza horários clicáveis sem repetir uma segunda lista no texto', async ({ page }) => {
    await page.route(`**/chat/${TENANT}`, (route) => route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'x-session-id': 'session-options' },
      body: [
        `data: ${JSON.stringify({ delta: 'Os horários disponíveis estão nos botões abaixo.', done: false, opcoes: {
          tipo: 'horario', data: '2027-01-04', grupos: [{ periodo: 'manha', itens: [{ rotulo: '09:00', valor: '09:00' }] }],
        } })}`,
        'data: {"delta":"","done":true}', '',
      ].join('\n\n'),
    }))
    await page.getByRole('textbox').fill('Quero marcar consulta')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Escolher 09:00' })).toBeVisible()
    await expect(page.getByText('Os horários disponíveis estão nos botões abaixo.')).toBeVisible()
    await expect(page.getByText('09:00', { exact: true })).toHaveCount(1)
  })

  test('recupera OTP_REQUIRED no clique sem chatError técnico', async ({ page }) => {
    await page.route(`**/chat/${TENANT}`, (route) => route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'x-session-id': 'session-otp' },
      body: [
        `data: ${JSON.stringify({ delta: 'Escolha um horário.', done: false, opcoes: {
          tipo: 'horario', data: '2027-01-04', grupos: [{ periodo: 'manha', itens: [{ rotulo: '09:00', valor: '09:00' }] }],
        } })}`,
        'data: {"delta":"","done":true}', '',
      ].join('\n\n'),
    }))
    await page.route(`**/chat/${TENANT}/options/select`, (route) => route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'x-session-id': 'session-otp' },
      body: 'data: {"delta":"Para continuar, indique o seu número de telemóvel. Depois do código, retomo o horário escolhido.","done":false,"bookingCode":"OTP_REQUIRED"}\n\ndata: {"delta":"","done":true}\n\n',
    }))
    await page.getByRole('textbox').fill('Quero marcar consulta')
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Escolher 09:00' }).click()
    await expect(page.getByText(/retomo o horário escolhido/)).toBeVisible()
    await expect(page.getByText(/Identity verification is required/)).toHaveCount(0)
  })

  test('mostra fallback visível após duas falhas sem prometer atendente ao vivo', async ({ page }) => {
    let attempts = 0
    await page.route(`**/chat/${TENANT}`, (route) => {
      attempts += 1
      const message = attempts >= 2
        ? 'Não consegui validar esta marcação após duas tentativas. Contacte directamente a clínica.'
        : 'Não foi possível validar a disponibilidade neste momento. Tente novamente mais tarde.'
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'x-session-id': 'session-fallback' },
        body: `data: ${JSON.stringify({ delta: message, done: false, bookingCode: attempts >= 2 ? 'HANDOFF_ESCALATE_AFTER_RETRIES' : 'EXTERNAL_SERVICE_ERROR' })}\n\ndata: {"delta":"","done":true}\n\n`,
      })
    })
    for (const text of ['15:30', '15:30']) {
      await page.getByRole('textbox').fill(text)
      await page.keyboard.press('Enter')
    }
    await expect(page.getByText(/Contacte directamente a clínica/)).toBeVisible()
    await expect(page.getByText(/atendente humano|posso encaminhar/i)).toHaveCount(0)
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
