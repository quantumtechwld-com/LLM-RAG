import { readFile } from 'fs/promises'
import path from 'path'
import { z } from 'zod'
import { env } from '../env'
import { AppError, ErrorCode } from '@core/errors'
import { ok, err, type Result } from '@core/result'
import type { TenantConfig } from '@shared/types'
import { isValidIanaTimezone } from '@utils/iana-timezone'

const cache = new Map<string, TenantConfig>()
const TenantSlugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)

export const TenantConfigSchema = z
  .object({
    // The flag is intentionally only accepted under agent. Reject a legacy/ambiguous
    // root-level copy instead of silently stripping it and leaving operators misled.
    bookingOrchestratorEnabled: z.never().optional(),
    slug: z.string().min(1),
    timezone: z
      .string()
      .min(1)
      .refine(isValidIanaTimezone, 'timezone must be a valid IANA timezone')
      .optional(),
    googleCalendar: z
      .object({
        includePatientDetailsInDescription: z.boolean().optional(),
        includeClinicNameInTitle: z.boolean().optional(),
        includeSpecialtyInTitle: z.boolean().optional(),
        includePatientNameInTitle: z.boolean().optional(),
      })
      .optional(),
    persona: z.object({
      name: z.string().min(1),
      systemPrompt: z.string().min(1),
    }),
    llm: z.object({
      model: z.string().min(1),
      temperature: z.number().min(0).max(2),
      maxTokens: z.number().int().positive(),
    }),
    rag: z.object({
      topK: z.number().int().positive(),
      namespace: z.string().min(1),
      minScore: z.number().min(0).max(1).optional(),
      priceSource: z.string().min(1).optional(),
    }),
    ui: z.object({
      logo: z.string(),
      primaryColor: z.string(),
      // Opcional — ver TenantUI em shared/types.ts para o racional do fallback i18n.
      placeholder: z.string().optional(),
      displayName: z.string().min(1),
      locale: z
        .string()
        .regex(/^[a-z]{2}(-[A-Z]{2})?$/)
        .optional(), // BCP-47, e.g. 'pt-PT', 'en-GB'
    }),
    tools: z.array(z.string()).optional(),
    agent: z
      .object({
        enabled: z.boolean(),
        escalationPhone: z.string().optional(),
        confidenceThreshold: z.number().min(0).max(1).optional(),
        memoryMaxTokens: z.number().int().positive().optional(),
        triagePrompt: z.string().optional(),
        triageModel: z.string().min(1).optional(),
        intents: z
          .array(z.object({ name: z.string().min(1), description: z.string().min(1) }))
          .optional(),
        specialistOverlays: z.record(z.string(), z.string()).optional(),
        escalationIntent: z.string().optional(),
        fallbackIntent: z.string().optional(),
        toolIntents: z.array(z.string()).optional(),
        clickableOptions: z.boolean().optional(),
        bookingOrchestratorEnabled: z.boolean().optional(),
        humanHandoff: z
          .object({
            enabled: z.boolean().optional(),
            slaMinutes: z
              .number()
              .int()
              .positive()
              .max(24 * 60)
              .optional(),
            fallbackPhone: z.string().optional(),
            fallbackContact: z.string().trim().min(1).max(320).optional(),
            waitingMessage: z.string().max(1000).optional(),
            outsideHoursMessage: z.string().max(1000).optional(),
            closedMessage: z.string().max(1000).optional(),
            emailEnv: z
              .string()
              .regex(/^[A-Z][A-Z0-9_]*$/)
              .optional(),
            emailAlertsEnabled: z.boolean().optional(),
            humanActiveMinutes: z
              .number()
              .int()
              .positive()
              .max(24 * 60)
              .optional(),
            holidays: z
              .array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/))
              .max(100)
              .optional(),
            businessHours: z
              .record(
                z.string(),
                z.object({
                  open: z.string().regex(/^\d{2}:\d{2}$/),
                  close: z.string().regex(/^\d{2}:\d{2}$/),
                }),
              )
              .optional(),
            emergencyNumber: z.string().min(1).max(32).optional(),
            emergencyMessage: z.string().max(1000).optional(),
            emergencyPhrases: z.array(z.string().min(2).max(200)).max(100).optional(),
          })
          .optional(),
      })
      .optional(),
    whatsapp: z
      .object({
        enabled: z.boolean().optional(),
        fromEnv: z
          .string()
          .regex(/^TWILIO_[A-Z0-9_]+_WHATSAPP_FROM$/)
          .optional(),
      })
      .optional(),
    notifications: z
      .object({
        appointmentConfirmed: z.string().optional(),
        slotAvailable: z.string().optional(),
        escalationAlert: z.string().optional(),
      })
      .optional(),
    payment: z
      .object({
        enabled: z.boolean().optional(),
        mandatory: z.boolean().optional(),
        provider: z.string().optional(),
        currency: z.string().optional(),
        methods: z.array(z.string()).optional(),
        expiryMinutes: z.number().int().positive().optional(),
        returnUrl: z.string().url().optional(),
        refund: z.object({ autoSupported: z.boolean().optional() }).optional(),
        stripe: z
          .object({
            amountIncludesIof: z.enum(['never', 'always']).optional(),
            secretKeyEnv: z.string().optional(),
            webhookSecretEnv: z.string().optional(),
          })
          .optional(),
      })
      .optional(),
    secretHash: z.string().optional(),
    roleSecretHashes: z
      .object({
        knowledge_manager: z.string().optional(),
        super_admin: z.string().optional(),
      })
      .optional(),
    phoneCountryCode: z
      .string()
      .regex(/^\d{1,4}$/)
      .optional(),
    publicChat: z.boolean().optional(),
    catalogLabels: z
      .object({
        entity: z.string().optional(),
        provider: z.string().optional(),
        unit: z.string().optional(),
      })
      .optional(),
    allowedOrigins: z.array(z.string().url()).optional(),
  })
  .superRefine((tenant, context) => {
    const payment = tenant.payment
    const stripe = payment?.stripe
    const referencesPresent = Boolean(stripe?.secretKeyEnv || stripe?.webhookSecretEnv)
    const whatsappFromEnv = tenant.whatsapp?.fromEnv
    if (whatsappFromEnv) {
      const whatsappSuffix = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tenant.slug)
        ? tenant.slug.toUpperCase().replace(/-/g, '_')
        : ''
      const expectedWhatsAppEnv = whatsappSuffix ? `TWILIO_${whatsappSuffix}_WHATSAPP_FROM` : ''
      if (whatsappFromEnv !== expectedWhatsAppEnv) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['whatsapp', 'fromEnv'],
          message: 'Must reference the tenant-specific WhatsApp sender variable',
        })
      }
    }
    if (tenant.agent?.humanHandoff?.businessHours && !tenant.timezone) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['timezone'],
        message: 'timezone is required when human handoff businessHours are configured',
      })
    }
    if (tenant.agent?.humanHandoff?.enabled === true) {
      const fallbackContact = tenant.agent.humanHandoff.fallbackContact?.trim()
      if (!fallbackContact) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['agent', 'humanHandoff', 'fallbackContact'],
          message: 'fallbackContact is required when human handoff is enabled',
        })
      } else {
        const configuredSender = tenant.whatsapp?.fromEnv
          ? normalizeWhatsAppSender(process.env[tenant.whatsapp.fromEnv])
          : null
        const fallbackSender = normalizeWhatsAppSender(fallbackContact)
        if (configuredSender && fallbackSender === configuredSender) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['agent', 'humanHandoff', 'fallbackContact'],
            message: 'fallbackContact must differ from the WhatsApp sender',
          })
        }
      }
    }
    if (!referencesPresent) return

    const suffix = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tenant.slug)
      ? tenant.slug.toUpperCase().replace(/-/g, '_')
      : ''
    const expectedSecretEnv = suffix ? `STRIPE_${suffix}_SECRET_KEY` : ''
    const expectedWebhookEnv = suffix ? `STRIPE_${suffix}_WEBHOOK_SECRET` : ''
    if (stripe?.secretKeyEnv !== expectedSecretEnv) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['payment', 'stripe', 'secretKeyEnv'],
        message: 'Must reference the tenant-specific Stripe secret key variable',
      })
    }
    if (stripe?.webhookSecretEnv !== expectedWebhookEnv) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['payment', 'stripe', 'webhookSecretEnv'],
        message: 'Must reference the tenant-specific Stripe webhook variable',
      })
    }
  })

export function evictTenantCache(slug: string): void {
  cache.delete(slug)
}

export async function getTenant(
  slug: string,
  configsDir: string = env.CONFIGS_DIR,
): Promise<Result<TenantConfig, AppError>> {
  if (!TenantSlugSchema.safeParse(slug).success) {
    return err(
      new AppError(ErrorCode.TENANT_NOT_FOUND, `Tenant '${slug}' not found`, 404, { slug }),
    )
  }

  const cached = cache.get(slug)
  if (cached) return ok(cached)

  const filePath = path.join(configsDir, slug, 'config.json')

  let raw: string
  try {
    raw = await readFile(filePath, 'utf-8')
  } catch {
    return err(
      new AppError(ErrorCode.TENANT_NOT_FOUND, `Tenant '${slug}' not found`, 404, { slug }),
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return err(
      new AppError(
        ErrorCode.TENANT_CONFIG_INVALID,
        `Tenant '${slug}' config.json is not valid JSON`,
        500,
        { slug },
      ),
    )
  }

  const validation = TenantConfigSchema.safeParse(parsed)
  if (!validation.success) {
    return err(
      new AppError(
        ErrorCode.TENANT_CONFIG_INVALID,
        `Tenant '${slug}' config.json has invalid structure`,
        500,
        { slug, issues: validation.error.flatten() },
      ),
    )
  }

  const config = validation.data as TenantConfig
  if (config.slug !== slug) {
    return err(
      new AppError(
        ErrorCode.TENANT_CONFIG_INVALID,
        `Tenant '${slug}' config.json slug does not match its directory`,
        500,
        { slug, configSlug: config.slug },
      ),
    )
  }
  cache.set(slug, config)
  return ok(config)
}

/**
 * Returns configs for ALL tenants found in configsDir.
 * Used by proactive.agent.ts to iterate over tenants for daily reminders.
 * Silently skips invalid/missing tenant configs.
 */
export async function loadAllTenantConfigs(
  configsDir: string = env.CONFIGS_DIR,
): Promise<TenantConfig[]> {
  const { readdir } = await import('node:fs/promises')
  let slugs: string[]
  try {
    const entries = await readdir(configsDir, { withFileTypes: true })
    slugs = entries.filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return []
  }

  const configs: TenantConfig[] = []
  for (const slug of slugs) {
    const result = await getTenant(slug, configsDir)
    if (result.ok) configs.push(result.value)
  }
  return configs
}

const WhatsAppSenderSchema = z.string().regex(/^\+[1-9]\d{7,14}$/)

export type WhatsAppConfigRejectionCode =
  | 'whatsapp_globally_disabled'
  | 'tenant_whatsapp_disabled'
  | 'tenant_whatsapp_config_invalid'
  | 'whatsapp_to_missing_or_malformed'
  | 'whatsapp_to_mismatch'
  | 'whatsapp_sender_collision'

export type WhatsAppWebhookTargetValidation =
  | { ok: true; tenant: TenantConfig; sender: string }
  | { ok: false; reasonCode: WhatsAppConfigRejectionCode }

/**
 * Converts Twilio's sender representation to the one canonical representation
 * used for comparisons. The env var may remain in the historical E.164 form;
 * the returned value is always `whatsapp:+E164`.
 */
export function normalizeWhatsAppSender(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  const phone = trimmed.replace(/^whatsapp:/i, '')
  const parsed = WhatsAppSenderSchema.safeParse(phone)
  return parsed.success ? `whatsapp:${parsed.data}` : null
}

/**
 * Explicit false disables a tenant. A legacy config with only fromEnv remains
 * active so this security hardening does not silently break existing tenants.
 */
export function isTenantWhatsAppActive(config: TenantConfig): boolean {
  return (
    config.whatsapp?.enabled === true ||
    (config.whatsapp?.enabled === undefined && Boolean(config.whatsapp?.fromEnv))
  )
}

export function findWhatsAppSenderCollisions(
  configs: TenantConfig[],
  environment: NodeJS.ProcessEnv = process.env,
): string[][] {
  const bySender = new Map<string, string[]>()
  for (const config of configs) {
    if (!isTenantWhatsAppActive(config)) continue
    const fromEnv = config.whatsapp?.fromEnv
    const sender = fromEnv ? normalizeWhatsAppSender(environment[fromEnv]) : null
    if (!sender) continue
    const tenants = bySender.get(sender) ?? []
    tenants.push(config.slug)
    bySender.set(sender, tenants)
  }
  return [...bySender.values()].filter((tenants) => tenants.length > 1)
}

/**
 * Fail-closed gate used before receipt claiming or session creation. It is
 * deliberately independent from the LLM and does not log any inbound PII.
 */
export async function validateWhatsAppWebhookTarget(
  tenantSlug: string,
  to: unknown,
  configsDir: string = env.CONFIGS_DIR,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<WhatsAppWebhookTargetValidation> {
  if (!env.WHATSAPP_ENABLED) return { ok: false, reasonCode: 'whatsapp_globally_disabled' }

  const tenantResult = await getTenant(tenantSlug, configsDir)
  if (!tenantResult.ok) return { ok: false, reasonCode: 'tenant_whatsapp_config_invalid' }
  const tenant = tenantResult.value
  if (!isTenantWhatsAppActive(tenant)) {
    return { ok: false, reasonCode: 'tenant_whatsapp_disabled' }
  }

  const configs = await loadAllTenantConfigs(configsDir)
  const collisions = findWhatsAppSenderCollisions(configs, environment)
  if (collisions.some((slugs) => slugs.includes(tenantSlug))) {
    return { ok: false, reasonCode: 'whatsapp_sender_collision' }
  }

  const fromEnv = tenant.whatsapp?.fromEnv
  const sender = fromEnv ? normalizeWhatsAppSender(environment[fromEnv]) : null
  if (!sender) return { ok: false, reasonCode: 'tenant_whatsapp_config_invalid' }

  const normalizedTo = normalizeWhatsAppSender(to)
  if (!normalizedTo) return { ok: false, reasonCode: 'whatsapp_to_missing_or_malformed' }
  if (normalizedTo !== sender) return { ok: false, reasonCode: 'whatsapp_to_mismatch' }
  return { ok: true, tenant, sender }
}
