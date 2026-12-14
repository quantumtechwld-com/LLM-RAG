import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OperationalCatalogModel } from '../src/models/operational-catalog.model'
import {
  ProvisionTenantInputSchema,
  provisionTenant,
} from '../src/services/tenant-provisioning.service'

const SLUG = 'provisioning-test-tenant'
let configsDir: string

afterEach(async () => {
  await OperationalCatalogModel.deleteMany({ tenantSlug: SLUG })
  if (configsDir) await rm(configsDir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

async function newConfigsDirectory(): Promise<string> {
  configsDir = await mkdtemp(path.join(os.tmpdir(), 'demo-engine-tenant-'))
  return configsDir
}

describe('tenant provisioning', () => {
  it('validates input and creates a schema-valid BRL tenant with disabled payment and empty catalog', async () => {
    expect(
      ProvisionTenantInputSchema.safeParse({
        slug: SLUG,
        displayName: 'Tenant',
        currency: 'BRL',
      }).success,
    ).toBe(false)
    expect(
      ProvisionTenantInputSchema.safeParse({
        slug: 'Invalid_Slug',
        displayName: 'Tenant',
        currency: 'BRL',
        locale: 'pt-BR',
        phoneCountryCode: '55',
      }).success,
    ).toBe(false)
    expect(
      ProvisionTenantInputSchema.safeParse({
        slug: SLUG,
        displayName: 'Tenant',
        currency: 'ZZZ',
        locale: 'pt-BR',
        phoneCountryCode: '55',
      }).success,
    ).toBe(false)

    const root = await newConfigsDirectory()
    const result = await provisionTenant(root, {
      slug: SLUG,
      displayName: 'Clínica Nova',
      currency: 'BRL',
      locale: 'pt-BR',
      phoneCountryCode: '55',
    })
    const persistedConfig: unknown = JSON.parse(await readFile(result.configPath, 'utf-8'))
    expect(persistedConfig).toMatchObject({
      slug: SLUG,
      ui: { displayName: 'Clínica Nova', locale: 'pt-BR' },
      phoneCountryCode: '55',
      payment: { enabled: false, currency: 'BRL' },
    })
    expect(result.config.payment?.enabled).toBe(false)
    expect(await readFile(path.join(result.docsPath, '..', 'config.json'), 'utf-8')).toContain('"BRL"')

    const catalog = await OperationalCatalogModel.findOne({ tenantSlug: SLUG }).lean().exec()
    expect(catalog).toMatchObject({
      units: [],
      specialties: [],
      professionals: [],
      services: [],
      offers: [],
      insuranceCoverages: [],
    })
    expect(catalog?.tenantSlug).toBe(SLUG)
  })

  it('does not overwrite an existing tenant configuration', async () => {
    const root = await newConfigsDirectory()
    const tenantDirectory = path.join(root, SLUG)
    await mkdir(tenantDirectory)
    const configPath = path.join(tenantDirectory, 'config.json')
    await writeFile(configPath, '{"sentinel":"keep"}', 'utf-8')

    await expect(
      provisionTenant(root, {
        slug: SLUG,
        displayName: 'Must not overwrite',
        currency: 'EUR',
        locale: 'pt-PT',
        phoneCountryCode: '351',
      }),
    ).rejects.toThrow()
    await expect(readFile(configPath, 'utf-8')).resolves.toBe('{"sentinel":"keep"}')
  })

  it('refuses to create files when an operational catalog already exists', async () => {
    const root = await newConfigsDirectory()
    await OperationalCatalogModel.create({
      tenantSlug: SLUG,
      units: [],
      specialties: [],
      professionals: [],
      services: [],
      offers: [],
      insuranceCoverages: [],
    })

    await expect(
      provisionTenant(root, {
        slug: SLUG,
        displayName: 'Must not overwrite',
        currency: 'EUR',
        locale: 'pt-PT',
        phoneCountryCode: '351',
      }),
    ).rejects.toThrow(/catálogo operacional/)
    await expect(readFile(path.join(root, SLUG))).rejects.toThrow()
  })

  it('cleans up only the newly-created tenant directory after catalog creation fails', async () => {
    const root = await newConfigsDirectory()
    vi.spyOn(OperationalCatalogModel, 'create').mockRejectedValue(new Error('database unavailable'))

    await expect(
      provisionTenant(root, {
        slug: SLUG,
        displayName: 'Partial',
        currency: 'EUR',
        locale: 'pt-PT',
        phoneCountryCode: '351',
      }),
    ).rejects.toThrow('database unavailable')
    await expect(readFile(path.join(root, SLUG, 'config.json'))).rejects.toThrow()
    await expect(OperationalCatalogModel.exists({ tenantSlug: SLUG })).resolves.toBeNull()
  })

  it('preserves the config if catalog creation may have committed before returning an error', async () => {
    const root = await newConfigsDirectory()
    vi.spyOn(OperationalCatalogModel, 'create').mockImplementationOnce(async () => {
      await OperationalCatalogModel.collection.insertOne({
        tenantSlug: SLUG,
        units: [],
        specialties: [],
        professionals: [],
        services: [],
        offers: [],
        insuranceCoverages: [],
      })
      throw new Error('write acknowledgement lost')
    })

    await expect(
      provisionTenant(root, {
        slug: SLUG,
        displayName: 'Partial',
        currency: 'BRL',
        locale: 'pt-BR',
        phoneCountryCode: '55',
      }),
    ).rejects.toThrow(/após o catálogo persistir/)
    await expect(readFile(path.join(root, SLUG, 'config.json'), 'utf-8')).resolves.toContain(
      '"BRL"',
    )
    await expect(OperationalCatalogModel.exists({ tenantSlug: SLUG })).resolves.not.toBeNull()
  })
})
