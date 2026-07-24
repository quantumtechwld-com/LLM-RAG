import { useTranslation } from 'react-i18next'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@components/ui/select'
import { getUserLanguage, setUserLanguage, type SupportedLocale } from '../i18n'

const LANGUAGE_LABELS: Record<SupportedLocale, string> = {
  pt: 'PT',
  en: 'EN',
  es: 'ES',
}

/**
 * Selector manual de idioma (PT/EN/ES) para o Admin. A escolha do utilizador
 * é persistida em localStorage e passa a ter prioridade sobre o `ui.locale`
 * configurado no tenant (ver `setUserLanguage`/`setTenantLanguage` em `i18n.ts`).
 */
export function LanguageSwitcher({ className }: Readonly<{ className?: string }>): JSX.Element {
  const { i18n } = useTranslation()
  const current = getUserLanguage()

  return (
    <Select
      value={current}
      onValueChange={(value) => {
        if (value) setUserLanguage(value as SupportedLocale)
      }}
    >
      <SelectTrigger size="sm" className={className ?? 'w-20'} aria-label={i18n.t('common.language')}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {(Object.keys(LANGUAGE_LABELS) as SupportedLocale[]).map((lang) => (
          <SelectItem key={lang} value={lang}>
            {LANGUAGE_LABELS[lang]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
