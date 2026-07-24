import { config } from 'dotenv'
config({ quiet: true })
import { randomBytes } from 'crypto'
import { readFile, writeFile } from 'fs/promises'
import path from 'path'
import bcrypt from 'bcryptjs'
import { connectDatabase } from '../src/db'
import { evictTenantCache } from '../src/services/tenant.service'
import { revokeAllForTenant } from '../src/services/auth.service'

const BCRYPT_ROUNDS = 12

async function main(): Promise<void> {
  const [tenantSlug, flag] = process.argv.slice(2)
  const rotate = flag === '--rotate'

  if (!tenantSlug) {
    console.error('Usage:  npm run tenant:secret -- <tenant-slug>')
    console.error('Rotate: npm run tenant:secret -- <tenant-slug> --rotate')
    process.exit(1)
  }

  const configPath = path.resolve(__dirname, `../../configs/${tenantSlug}/config.json`)

  let raw: string
  try {
    raw = await readFile(configPath, 'utf-8')
  } catch {
    console.error(`Config not found: ${configPath}`)
    process.exit(1)
  }

  let config: Record<string, unknown>
  try {
    config = JSON.parse(raw) as Record<string, unknown>
  } catch {
    console.error('config.json is not valid JSON')
    process.exit(1)
  }

  if (config['secretHash'] && !rotate) {
    console.error(`Tenant '${tenantSlug}' already has a secret.`)
    console.error('Use --rotate to generate a new one and revoke all existing tokens.')
    process.exit(1)
  }

  // Generate secret: csp_live_<64 hex chars = 32 random bytes>
  const env = process.env['NODE_ENV'] === 'production' ? 'live' : 'test'
  const secret = `csp_${env}_${randomBytes(32).toString('hex')}`

  console.log('\nHashing secret (bcrypt rounds=12) — this takes a moment...')
  const secretHash = await bcrypt.hash(secret, BCRYPT_ROUNDS)

  config['secretHash'] = secretHash
  await writeFile(configPath, JSON.stringify(config, null, 2) + '\n', 'utf-8')

  if (rotate) {
    await connectDatabase()
    await revokeAllForTenant(tenantSlug)
    evictTenantCache(tenantSlug)
    console.log('All existing refresh tokens revoked.')
  }

  console.log('\n─────────────────────────────────────────────────────────')
  console.log(`Tenant:  ${tenantSlug}`)
  console.log(`Secret:  ${secret}`)
  console.log('─────────────────────────────────────────────────────────')
  console.log('\n⚠  Copy this secret now — it will NOT be shown again.')
  console.log('   Send it to the tenant via a secure channel.')
  console.log('   The hash has been saved to config.json.\n')

  process.exit(0)
}

main().catch((err: unknown) => {
  console.error('Unexpected error:', err)
  process.exit(1)
})
