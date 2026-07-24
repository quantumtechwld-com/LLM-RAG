import type ptTranslations from './locales/pt.json'

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation'
    resources: {
      translation: typeof ptTranslations
    }
  }
}
