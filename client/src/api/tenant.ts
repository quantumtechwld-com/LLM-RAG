import type { TenantUI } from '@shared/types'

export interface TenantPublicConfig {
  slug: string
  ui: TenantUI
}

export async function fetchTenantConfig(slug: string): Promise<TenantPublicConfig> {
  const res = await fetch(`/api/tenant/${slug}`)
  if (!res.ok) {
    const body = (await res.json()) as { error: { message: string } }
    throw new Error(body.error.message)
  }
  return res.json() as Promise<TenantPublicConfig>
}
