import { describe, it, expect } from 'vitest'
import path from 'path'
import {
  getTenant,
  TenantConfigSchema,
  findWhatsAppSenderCollisions,
  normalizeWhatsAppSender,
  isTenantWhatsAppActive,
} from '../src/services/tenant.service'
import { ErrorCode } from '../src/core/errors'

const REAL_CONFIGS = path.join(__dirname, '../../configs')
const TEST_FIXTURES = path.join(__dirname, 'fixtures/configs')

describe('getTenant', () => {
  it('returns Ok with full TenantConfig for existing tenant', async () => {
    const result = await getTenant('demo', REAL_CONFIGS)

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.value.slug).toBe('demo')
    expect(result.value.persona.name).toBe('Aria')
    expect(result.value.persona.systemPrompt).toBeTruthy()
    expect(result.value.llm.model).toBe('gpt-4o-mini')
    expect(result.value.llm.temperature).toBe(0.7)
    expect(result.value.llm.maxTokens).toBe(1024)
    expect(result.value.rag.topK).toBe(5)
    expect(result.value.rag.namespace).toBe('demo')
    expect(result.value.ui.displayName).toBe('Demo Assistant')
    expect(result.value.ui.primaryColor).toBeTruthy()
  })

  it('returns Err TENANT_NOT_FOUND for unknown slug', async () => {
    const result = await getTenant('does-not-exist', REAL_CONFIGS)

    expect(result.ok).toBe(false)
    if (result.ok) return

    expect(result.error.code).toBe(ErrorCode.TENANT_NOT_FOUND)
    expect(result.error.statusHttp).toBe(404)
    expect(result.error.message).toContain('does-not-exist')
  })

  it('returns Err TENANT_CONFIG_INVALID for malformed JSON', async () => {
    const result = await getTenant('bad-json', TEST_FIXTURES)

    expect(result.ok).toBe(false)
    if (result.ok) return

    expect(result.error.code).toBe(ErrorCode.TENANT_CONFIG_INVALID)
    expect(result.error.statusHttp).toBe(500)
    expect(result.error.message).toContain('not valid JSON')
  })

  it('returns Err TENANT_CONFIG_INVALID for structurally invalid config', async () => {
    const result = await getTenant('bad-schema', TEST_FIXTURES)

    expect(result.ok).toBe(false)
    if (result.ok) return

    expect(result.error.code).toBe(ErrorCode.TENANT_CONFIG_INVALID)
    expect(result.error.statusHttp).toBe(500)
    expect(result.error.message).toContain('invalid structure')
  })

  it('returns Err TENANT_CONFIG_INVALID when config.slug does not match the requested tenant', async () => {
    const result = await getTenant('slug-mismatch', TEST_FIXTURES)

    expect(result.ok).toBe(false)
    if (result.ok) return

    expect(result.error.code).toBe(ErrorCode.TENANT_CONFIG_INVALID)
    expect(result.error.statusHttp).toBe(500)
    expect(result.error.message).toContain('does not match')
  })

  it('uses env.CONFIGS_DIR as default when no configsDir is passed', async () => {
    // env.CONFIGS_DIR is set to the real configs path by global-setup.ts
    const result = await getTenant('demo')

    expect(result.ok).toBe(true)
  })

  it('accepts the orchestrator flag only under agent and rejects a root duplicate', async () => {
    const result = await getTenant('demo', REAL_CONFIGS)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const canonical = TenantConfigSchema.safeParse({
      ...result.value,
      agent: { enabled: true, ...(result.value.agent ?? {}), bookingOrchestratorEnabled: true },
    })
    expect(canonical.success, canonical.success ? undefined : JSON.stringify(canonical.error.issues)).toBe(true)
    expect(canonical.success && canonical.data.agent?.bookingOrchestratorEnabled).toBe(true)

    const rootFlag = TenantConfigSchema.safeParse({ ...result.value, bookingOrchestratorEnabled: true })
    expect(rootFlag.success).toBe(false)
  })

  it('validates the per-tenant Google Calendar patient-details opt-in', async () => {
    const result = await getTenant('demo', REAL_CONFIGS)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.value.googleCalendar).toBeUndefined()
    expect(
      TenantConfigSchema.safeParse({
        ...result.value,
        googleCalendar: { includePatientDetailsInDescription: true },
      }).success,
    ).toBe(true)
    expect(
      TenantConfigSchema.safeParse({
        ...result.value,
        googleCalendar: {
          includePatientDetailsInDescription: 'true',
          includeSpecialtyInTitle: true,
          includePatientNameInTitle: true,
        },
      }).success,
    ).toBe(false)
    expect(
      TenantConfigSchema.safeParse({
        ...result.value,
        googleCalendar: {
          includePatientDetailsInDescription: true,
          includeClinicNameInTitle: true,
          includeSpecialtyInTitle: true,
          includePatientNameInTitle: true,
        },
      }).success,
    ).toBe(true)
  })

  it('aceita apenas referências canónicas de variáveis Stripe e não devolve credenciais', async () => {
    const result = await getTenant('demo', REAL_CONFIGS)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const parsed = TenantConfigSchema.safeParse({
      ...result.value,
      slug: 'clinica-demo',
      payment: {
        enabled: true,
        provider: 'stripe',
        currency: 'BRL',
        methods: ['pix'],
        stripe: {
          secretKeyEnv: 'STRIPE_CLINICA_DEMO_SECRET_KEY',
          webhookSecretEnv: 'STRIPE_CLINICA_DEMO_WEBHOOK_SECRET',
          // A configuração nunca deve carregar o segredo; só a referência do env var.
          secretKey: 'sk_test_fixture_not_a_credential',
        },
      },
    })

    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    const stripeConfig = parsed.data.payment?.stripe as unknown as Record<string, unknown>
    expect(stripeConfig['secretKeyEnv']).toBe('STRIPE_CLINICA_DEMO_SECRET_KEY')
    expect(stripeConfig['webhookSecretEnv']).toBe('STRIPE_CLINICA_DEMO_WEBHOOK_SECRET')
    expect(stripeConfig).not.toHaveProperty('secretKey')
  })

  it('rejeita referências Stripe que não correspondem ao slug canónico do tenant', async () => {
    const result = await getTenant('demo', REAL_CONFIGS)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const parsed = TenantConfigSchema.safeParse({
      ...result.value,
      slug: 'clinica-demo',
      payment: {
        enabled: true,
        provider: 'stripe',
        currency: 'EUR',
        stripe: {
          secretKeyEnv: 'STRIPE_OTHER_TENANT_SECRET_KEY',
          webhookSecretEnv: 'STRIPE_CLINICA_DEMO_WEBHOOK_SECRET',
        },
      },
    })

    expect(parsed.success).toBe(false)
  })

  it('normaliza remetentes WhatsApp para whatsapp:+E164 e rejeita formatos inválidos', () => {
    expect(normalizeWhatsAppSender('+351210000000')).toBe('whatsapp:+351210000000')
    expect(normalizeWhatsAppSender(' whatsapp:+351210000000 ')).toBe('whatsapp:+351210000000')
    expect(normalizeWhatsAppSender('+351 210 000 000')).toBeNull()
    expect(normalizeWhatsAppSender('whatsapp:351210000000')).toBeNull()
  })

  it('mantém tenant sem WhatsApp inativo e aceita opt-in explícito', async () => {
    const result = await getTenant('demo', REAL_CONFIGS)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(isTenantWhatsAppActive(result.value)).toBe(false)
    expect(
      isTenantWhatsAppActive({
        ...result.value,
        whatsapp: { enabled: true, fromEnv: 'TWILIO_DEMO_WHATSAPP_FROM' },
      }),
    ).toBe(true)
    expect(
      isTenantWhatsAppActive({
        ...result.value,
        whatsapp: { enabled: false, fromEnv: 'TWILIO_DEMO_WHATSAPP_FROM' },
      }),
    ).toBe(false)
  })

  it('exige fallbackContact para activar handoff e rejeita o remetente WhatsApp como fallback', async () => {
    const result = await getTenant('demo', REAL_CONFIGS)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const base = {
      ...result.value,
      whatsapp: { enabled: true as const, fromEnv: 'TWILIO_DEMO_WHATSAPP_FROM' },
      agent: { ...(result.value.agent ?? {}), enabled: true, humanHandoff: { enabled: true } },
    }
    const missing = TenantConfigSchema.safeParse(base)
    expect(missing.success).toBe(false)

    const previous = process.env['TWILIO_DEMO_WHATSAPP_FROM']
    process.env['TWILIO_DEMO_WHATSAPP_FROM'] = '+351210000000'
    try {
      const sameSender = TenantConfigSchema.safeParse({
        ...base,
        agent: { ...base.agent, humanHandoff: { enabled: true, fallbackContact: 'whatsapp:+351210000000' } },
      })
      expect(sameSender.success).toBe(false)

      const valid = TenantConfigSchema.safeParse({
        ...base,
        agent: { ...base.agent, humanHandoff: { enabled: true, fallbackContact: 'contacto@clinica.pt' } },
      })
      expect(valid.success, valid.success ? undefined : JSON.stringify(valid.error.issues)).toBe(true)
    } finally {
      if (previous === undefined) delete process.env['TWILIO_DEMO_WHATSAPP_FROM']
      else process.env['TWILIO_DEMO_WHATSAPP_FROM'] = previous
    }
  })

  it('detecta colisão de remetente apenas entre tenants WhatsApp ativos', async () => {
    const result = await getTenant('demo', REAL_CONFIGS)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const first = {
      ...result.value,
      slug: 'first',
      whatsapp: { enabled: true, fromEnv: 'TWILIO_FIRST_WHATSAPP_FROM' },
    }
    const second = {
      ...result.value,
      slug: 'second',
      whatsapp: { enabled: true, fromEnv: 'TWILIO_SECOND_WHATSAPP_FROM' },
    }
    const inactive = {
      ...result.value,
      slug: 'inactive',
      whatsapp: { enabled: false, fromEnv: 'TWILIO_FIRST_WHATSAPP_FROM' },
    }
    const environment = {
      TWILIO_FIRST_WHATSAPP_FROM: '+351210000000',
      TWILIO_SECOND_WHATSAPP_FROM: '+351210000000',
    } as NodeJS.ProcessEnv

    expect(findWhatsAppSenderCollisions([first, second, inactive], environment)).toEqual([
      ['first', 'second'],
    ])
  })
})
