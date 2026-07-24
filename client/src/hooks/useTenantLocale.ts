import { useEffect, useState } from 'react'
import { fetchTenantConfig, type TenantPublicConfig } from '@api/tenant'
import i18n, { getDateLocale, setTenantLanguage } from '../i18n'

interface TenantLocaleResult {
  config: TenantPublicConfig | null
  configError: string | null
  locale: string
}

export function useTenantLocale(tenant: string): TenantLocaleResult {
  const [config, setConfig] = useState<TenantPublicConfig | null>(null)
  const [configError, setConfigError] = useState<string | null>(null)
  // Deriva sempre do idioma i18next activo (getDateLocale) em vez do config.ui.locale bruto —
  // garante que datas/calendário seguem sempre o mesmo idioma da UI, incluindo trocas manuais
  // via LanguageSwitcher, que o config.ui.locale sozinho nunca reflectiria.
  const [locale, setLocale] = useState(getDateLocale())

  useEffect(() => {
    fetchTenantConfig(tenant)
      .then((cfg) => {
        setConfig(cfg)
        if (cfg.ui.locale) {
          setTenantLanguage(cfg.ui.locale)
        }
      })
      .catch((err: unknown) => {
        setConfigError(err instanceof Error ? err.message : 'Failed to load tenant config')
      })
  }, [tenant])

  useEffect(() => {
    const handleLanguageChanged = (): void => setLocale(getDateLocale())
    i18n.on('languageChanged', handleLanguageChanged)
    return () => {
      i18n.off('languageChanged', handleLanguageChanged)
    }
  }, [])

  return { config, configError, locale }
}
