#!/usr/bin/env tsx
/**
 * Smoke test de produção — verifica auth + chat no servidor live.
 *
 * Uso: npx tsx --env-file=../.env scripts/smoke-test.ts <tenant> <secret>
 * Ex:  npx tsx --env-file=../.env scripts/smoke-test.ts cmp csp_live_3a025a44...
 */

import process from 'node:process'

const BASE_URL = 'https://demo.quantumtechwld.com'
const [, , tenant, secret] = process.argv

let passed = 0
let failed = 0

function ok(label: string, detail?: string): void {
  const suffix = detail ? ' — ' + detail : ''
  console.log('  ✅  ' + label + suffix)
  passed++
}

function fail(label: string, detail?: unknown): void {
  console.error(`  ❌  ${label}`, detail ?? '')
  failed++
}

function skip(label: string): void {
  console.log(`  ⏭   ${label}`)
}

async function checkHealth(): Promise<void> {
  console.log('1. Health check')
  try {
    const res = await fetch(`${BASE_URL}/api/health`)
    const body = (await res.json()) as { status: string; services: { db: string } }
    if (res.status === 200 && body.status === 'ok')
      ok('/api/health → 200', 'db: ' + body.services.db)
    else fail('/api/health resposta inesperada', body)
  } catch (e) {
    fail('/api/health falhou', e)
  }
}

async function loginWith(tenantSlug: string, key: string): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tenantSlug, secret: key }),
  })
  const body = (await res.json()) as { accessToken?: string; error?: { message: string } }
  if (res.status === 200 && body.accessToken) return body.accessToken
  throw Object.assign(new Error('Login failed'), { status: res.status, body })
}

async function checkAuth(tenantSlug: string, key: string): Promise<string> {
  console.log('\n2. Auth — key válida')
  try {
    const token = await loginWith(tenantSlug, key)
    ok('Login → 200', 'token: ' + token.slice(0, 24) + '...')
    return token
  } catch (e) {
    fail('Login falhou', e)
    return ''
  }
}

async function checkInvalidKey(tenantSlug: string): Promise<void> {
  console.log('\n3. Auth — key inválida (deve rejeitar)')
  try {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantSlug, secret: 'csp_live_INVALID_KEY_XXXXX' }),
    })
    if (res.status === 401) ok('Key inválida → 401 Unauthorized')
    else fail('Key inválida → esperava 401, recebeu ' + String(res.status))
  } catch (e) {
    fail('Pedido falhou', e)
  }
}

async function checkChat(tenantSlug: string, token: string): Promise<void> {
  console.log('\n4. Chat — com JWT válido')
  if (!token) { skip('Chat (sem token — passo 2 falhou)'); return }
  try {
    const res = await fetch(`${BASE_URL}/api/chat/${tenantSlug}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Olá' }] }),
    })
    if (res.status === 200) ok('Chat → 200, stream iniciado')
    else fail('Chat → esperava 200, recebeu ' + String(res.status), await res.json())
  } catch (e) {
    fail('Chat falhou', e)
  }
}

async function checkChatNoJwt(tenantSlug: string): Promise<void> {
  console.log('\n5. Chat — sem JWT (comportamento esperado: público)')
  try {
    const res = await fetch(`${BASE_URL}/api/chat/${tenantSlug}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'test' }] }),
    })
    // Chat endpoint is intentionally public — auth protects only the frontend page.
    // A 200 (stream started) or 400 (bad request) are both acceptable; 5xx is not.
    if (res.status < 500) ok('Chat público → ' + String(res.status) + ' (sem 5xx)')
    else fail('Chat → erro de servidor ' + String(res.status))
  } catch (e) {
    fail('Pedido falhou', e)
  }
}

async function checkRelogin(tenantSlug: string, key: string): Promise<void> {
  console.log('\n6. Re-login com mesma key (simula auto-retry cliente)')
  try {
    const token = await loginWith(tenantSlug, key)
    ok('Re-login → 200, novo token obtido', token.slice(0, 24) + '...')
  } catch (e) {
    fail('Re-login falhou', e)
  }
}

async function checkTenantConfig(tenantSlug: string): Promise<void> {
  console.log('\n7. Config pública do tenant')
  try {
    const res = await fetch(`${BASE_URL}/api/tenant/${tenantSlug}`)
    const body = (await res.json()) as { persona?: { name: string }; name?: string }
    if (res.status === 200 && (body.persona ?? body.name))
      ok('Config → 200', 'persona: ' + (body.persona?.name ?? body.name ?? '?'))
    else fail('Config → ' + String(res.status), body)
  } catch (e) {
    fail('Config falhou', e)
  }
}

async function run(): Promise<void> {
  console.log('\n🔍  Smoke test — ' + BASE_URL + '  (tenant: ' + (tenant ?? '—') + ')\n')

  await checkHealth()

  if (!tenant || !secret) {
    console.log('\n⚠   Sem tenant/secret — a saltar testes de autenticação.')
    console.log('    Uso: npx tsx scripts/smoke-test.ts <tenant> <secret>\n')
    printSummary()
    return
  }

  const token = await checkAuth(tenant, secret)
  await checkInvalidKey(tenant)
  await checkChat(tenant, token)
  await checkChatNoJwt(tenant)
  await checkRelogin(tenant, secret)
  await checkTenantConfig(tenant)

  printSummary()
}

function printSummary(): void {
  const line = '─'.repeat(52)
  console.log(`\n${line}`)
  const total = passed + failed
  console.log(`  Total: ${total}   ✅ ${passed}   ❌ ${failed}`)
  console.log(`${line}\n`)
  process.exit(failed > 0 ? 1 : 0)
}

run().catch((e: unknown) => {
  console.error(e)
  process.exit(1)
})
