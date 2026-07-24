import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import pt from './locales/pt.json'
import en from './locales/en.json'
import es from './locales/es.json'

export const SUPPORTED_LOCALES = ['pt', 'en', 'es'] as const
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number]

const LOCALE_STORAGE_KEY = 'de.locale'

function readStoredLocale(): SupportedLocale | null {
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY)
    return stored && (SUPPORTED_LOCALES as readonly string[]).includes(stored) ? (stored as SupportedLocale) : null
  } catch {
    return null
  }
}

if (!i18n.isInitialized) {
  void i18n
    .use(initReactI18next)
    .init({
      lng: readStoredLocale() ?? 'pt',
      fallbackLng: 'pt',
      interpolation: { escapeValue: false },
      resources: {
        pt: { translation: pt },
        en: { translation: en },
        es: { translation: es },
      },
    })
}

/** Aplica o locale do tenant — só quando o utilizador não escolheu manualmente um idioma. */
export function setTenantLanguage(bcp47?: string): void {
  if (readStoredLocale()) return
  const lang = bcp47?.split('-')[0] ?? 'pt'
  const resolved = (SUPPORTED_LOCALES as readonly string[]).includes(lang) ? (lang as SupportedLocale) : 'pt'
  if (i18n.language !== resolved) {
    void i18n.changeLanguage(resolved)
  }
}

/** Escolha manual e persistente do utilizador — tem sempre prioridade sobre o locale do tenant. */
export function setUserLanguage(locale: SupportedLocale): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale)
  } catch {
    // localStorage indisponível (modo privado/quota) — a mudança de idioma continua a aplicar-se na sessão actual
  }
  void i18n.changeLanguage(locale)
}

export function getUserLanguage(): SupportedLocale {
  const stored = readStoredLocale()
  if (stored) return stored
  return (SUPPORTED_LOCALES as readonly string[]).includes(i18n.language) ? (i18n.language as SupportedLocale) : 'pt'
}

/** BCP-47 completo (para Intl.DateTimeFormat/toLocaleDateString) por idioma suportado. */
const DATE_LOCALE_MAP: Record<SupportedLocale, string> = {
  pt: 'pt-PT',
  en: 'en-GB',
  es: 'es-ES',
}

/**
 * Locale BCP-47 completo derivado do idioma i18next actualmente activo — usar em qualquer
 * formatação de data/hora (Intl.DateTimeFormat, toLocaleDateString/toLocaleString) para que o
 * calendário e as datas exibidas sigam sempre o mesmo idioma dos textos da UI (incl. trocas
 * manuais via LanguageSwitcher), em vez do `config.ui.locale` do tenant (que não reflecte
 * escolhas manuais do utilizador).
 */
export function getDateLocale(): string {
  return DATE_LOCALE_MAP[getUserLanguage()]
}

export default i18n
