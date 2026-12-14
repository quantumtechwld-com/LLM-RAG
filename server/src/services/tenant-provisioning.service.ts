import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { TenantConfig } from '@shared/types'
import { OperationalCatalogModel } from '@models/operational-catalog.model'
import { TenantConfigSchema } from './tenant.service'
import { logger } from '../logger'

const SupportedCurrencies = new Set(Intl.supportedValuesOf('currency'))

export const ProvisionTenantInputSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  displayName: z.string().trim().min(1).max(120),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .refine((value) => SupportedCurrencies.has(value), 'Deve ser um código ISO-4217 suportado.'),
  locale: z.string().regex(/^[a-z]{2}(?:-[A-Z]{2})?$/),
  phoneCountryCode: z.string().regex(/^\d{1,4}$/),
}).strict()

export type ProvisionTenantInput = z.infer<typeof ProvisionTenantInputSchema>

export async function provisionTenant(
  configsDir: string,
  rawInput: ProvisionTenantInput,
): Promise<{ config: TenantConfig; configPath: string; docsPath: string }> {
  const input = ProvisionTenantInputSchema.parse(rawInput)
  if (await OperationalCatalogModel.exists({ tenantSlug: input.slug })) {
    throw new Error(`Tenant '${input.slug}' já tem um catálogo operacional; não foi alterado.`)
  }

  const tenantDir = path.join(configsDir, input.slug)
  const docsPath = path.join(tenantDir, 'docs')
  const configPath = path.join(tenantDir, 'config.json')
  let createdTenantDirectory = false

  try {
    await mkdir(configsDir, { recursive: true })
    await mkdir(tenantDir)
    createdTenantDirectory = true
    await mkdir(docsPath)

    const config = TenantConfigSchema.parse({
      slug: input.slug,
      persona: {
        name: input.displayName,
        systemPrompt:
          'You are a virtual assistant for this tenant. Respond in the configured tenant language. Use only the tenant knowledge and active operational catalog. Never invent prices, coverage, availability, or appointments.',
      },
      llm: { model: 'gpt-4o-mini', temperature: 0.3, maxTokens: 1024 },
      rag: { topK: 5, namespace: input.slug },
      ui: {
        logo: '',
        primaryColor: '#2563eb',
        displayName: input.displayName,
        locale: input.locale,
      },
      tools: [],
      payment: { enabled: false, provider: 'stripe', currency: input.currency },
      phoneCountryCode: input.phoneCountryCode,
    }) as TenantConfig

    await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, {
      encoding: 'utf-8',
      flag: 'wx',
    })
    await OperationalCatalogModel.create({
      tenantSlug: input.slug,
      units: [],
      specialties: [],
      professionals: [],
      services: [],
      offers: [],
      insuranceCoverages: [],
    })
    return { config, configPath, docsPath }
  } catch (error) {
    if (createdTenantDirectory) {
      let catalogExists: boolean
      try {
        catalogExists = Boolean(await OperationalCatalogModel.exists({ tenantSlug: input.slug }))
      } catch (verificationError) {
        logger.error(
          { tenantSlug: input.slug, err: verificationError },
          'Não foi possível verificar o catálogo; diretório de configuração preservado para evitar inconsistência',
        )
        throw new Error(
          `Provisionamento de '${input.slug}' falhou e o estado do catálogo é incerto; configuração preservada em '${configPath}' para revisão.`,
          { cause: error },
        )
      }
      if (catalogExists) {
        logger.error(
          { tenantSlug: input.slug, err: error },
          'Provisionamento incompleto deixou catálogo persistido; configuração preservada para recuperação',
        )
        throw new Error(
          `Provisionamento de '${input.slug}' falhou após o catálogo persistir; configuração preservada em '${configPath}' para revisão.`,
          { cause: error },
        )
      }
      try {
        await rm(tenantDir, { recursive: true, force: true })
      } catch (cleanupError) {
        logger.error(
          { tenantSlug: input.slug, err: cleanupError },
          'Falha ao remover apenas o diretório criado durante provisionamento incompleto',
        )
        throw new Error(
          `Provisionamento de '${input.slug}' falhou e a limpeza de '${tenantDir}' também falhou: ${String(cleanupError)}`,
          { cause: error },
        )
      }
    }
    throw error
  }
}
