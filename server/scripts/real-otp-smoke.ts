#!/usr/bin/env tsx
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import {
  consumeHiddenOtpInput,
  runRealOtpSmoke,
  validateRealOtpSmokeCode,
} from '../src/services/real-otp-smoke.service'

async function readHiddenOtpCode(): Promise<string> {
  return new Promise((resolve, reject) => {
    let code = ''
    process.stdout.write('Informe o codigo OTP recebido: ')
    process.stdin.setRawMode(true)
    process.stdin.resume()

    const onData = (chunk: Buffer): void => {
      const input = consumeHiddenOtpInput(code, chunk.toString('utf8'))
      code = input.code
      if (input.cancelled) {
        cleanup()
        reject(new Error('Entrada de codigo OTP cancelada.'))
      } else if (input.completed) {
        cleanup()
        process.stdout.write('\n')
        resolve(code)
        return
      }
    }

    const cleanup = (): void => {
      process.stdin.off('data', onData)
      process.stdin.setRawMode(false)
      process.stdin.pause()
    }

    process.stdin.on('data', onData)
  })
}

async function getOtpCode(): Promise<string> {
  const environmentCode = process.env['REAL_OTP_SMOKE_CODE']
  delete process.env['REAL_OTP_SMOKE_CODE']
  if (environmentCode) return validateRealOtpSmokeCode(environmentCode)

  if (!process.stdin.isTTY) {
    throw new Error('Forneca REAL_OTP_SMOKE_CODE apenas para esta execucao quando nao houver terminal interativo.')
  }

  return validateRealOtpSmokeCode(await readHiddenOtpCode())
}

async function run(): Promise<void> {
  const [{ connect, disconnect }, { env }, { getTenant }, { clearOtpSessionVerifications, sendOtp, verifyOtp }] = await Promise.all([
    import('mongoose'),
    import('../src/env'),
    import('../src/services/tenant.service'),
    import('../src/services/otp.service'),
  ])
  await runRealOtpSmoke({
    environment: process.env,
    createSessionId: () => `real-otp-smoke-${randomUUID()}`,
    loadTenant: async (tenantSlug) => {
      const result = await getTenant(tenantSlug)
      if (!result.ok) throw result.error
      return result.value
    },
    connect: async () => connect(env.MONGODB_URI).then(() => undefined),
    disconnect,
    sendOtp,
    readOtpCode: getOtpCode,
    verifyOtp,
    clearOtpSessionVerifications,
  })
  process.stdout.write('Smoke OTP real concluido com sucesso.\n')
}

run().catch((error: unknown) => {
  process.stderr.write(`Smoke OTP real falhou: ${error instanceof Error ? error.message : 'erro desconhecido'}\n`)
  process.exitCode = 1
})