import { config } from 'dotenv'
config({ quiet: true })
import { connectDatabase, disconnectDatabase } from '../src/db'
import { env } from '../src/env'
import { logger } from '../src/logger'
import {
  ProvisionTenantInputSchema,
  provisionTenant,
} from '../src/services/tenant-provisioning.service'

function parseArguments(args: string[]): Record<string, string> {
  const parsed: Record<string, string> = {}
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]
    const value = args[index + 1]
    if (!key?.startsWith('--') || !value || value.startsWith('--')) {
      throw new Error('Uso: npm run tenant:provision -- --slug <slug> --display-name <nome> --currency <ISO-4217> --locale <locale> --phone-country-code <código>')
    }
    const field = key.slice(2)
    if (!['slug', 'display-name', 'currency', 'locale', 'phone-country-code'].includes(field)) {
      throw new Error(`Argumento não suportado: ${key}`)
    }
    if (parsed[field]) throw new Error(`Argumento duplicado: ${key}`)
    parsed[field] = value
  }
  return parsed
}

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2))
  const validated = ProvisionTenantInputSchema.parse({
    slug: args['slug'],
    displayName: args['display-name'],
    currency: args['currency'],
    locale: args['locale'],
    phoneCountryCode: args['phone-country-code'],
  })

  await connectDatabase()
  try {
    const result = await provisionTenant(env.CONFIGS_DIR, validated)
    logger.info(
      { tenantSlug: validated.slug, configPath: result.configPath, docsPath: result.docsPath },
      'Tenant provisionado sem credenciais e com catálogo vazio; payment.enabled=false',
    )
  } finally {
    await disconnectDatabase()
  }
}

main().catch((error: unknown) => {
  logger.error({ error }, 'Provisionamento do tenant falhou')
  process.exitCode = 1
})
