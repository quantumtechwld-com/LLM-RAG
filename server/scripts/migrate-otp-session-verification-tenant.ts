#!/usr/bin/env tsx
import process from 'node:process'
import { connect, connection, disconnect } from 'mongoose'
import { ensureTenantScopedOtpSessionVerificationIndex } from '../src/services/otp-session-verification-index.service'

const collectionName = 'otpsessionverifications'

async function run(): Promise<void> {
  const direction = process.argv[2]
  if (direction !== 'up') {
    throw new Error('Esta migration e somente up e irreversivel por seguranca; informe: up.')
  }

  const mongoUri = process.env['MONGODB_URI']
  if (!mongoUri) throw new Error('MONGODB_URI deve estar configurada.')

  await connect(mongoUri)
  try {
    await ensureTenantScopedOtpSessionVerificationIndex(connection.collection(collectionName))
  } finally {
    await disconnect()
  }
}

run().catch((error: unknown) => {
  process.stderr.write(`Migration OTP falhou: ${error instanceof Error ? error.message : 'erro desconhecido'}\n`)
  process.exitCode = 1
})