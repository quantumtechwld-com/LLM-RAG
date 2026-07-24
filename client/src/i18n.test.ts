import { describe, expect, it, beforeEach } from 'vitest'
import i18n, { getDateLocale, getUserLanguage, setUserLanguage, setTenantLanguage } from './i18n'

/**
 * Bug corrigido: as datas do calendário/admin usavam `config.ui.locale` do tenant em vez do
 * idioma efectivamente escolhido pelo utilizador (i18next), fazendo com que trocar o idioma na
 * UI (LanguageSwitcher) não afectasse a formatação de datas. `getDateLocale()` deve reflectir
 * sempre o idioma activo, incluindo depois de uma troca manual.
 */
describe('getDateLocale', () => {
  beforeEach(() => {
    window.localStorage.removeItem('de.locale')
  })

  it('maps each supported i18next language to its full BCP-47 date locale', () => {
    setUserLanguage('pt')
    expect(getDateLocale()).toBe('pt-PT')

    setUserLanguage('en')
    expect(getDateLocale()).toBe('en-GB')

    setUserLanguage('es')
    expect(getDateLocale()).toBe('es-ES')
  })

  it('reflects a manual language switch even after a tenant locale was previously applied', () => {
    setTenantLanguage('pt-PT')
    expect(getUserLanguage()).toBe('pt')
    expect(getDateLocale()).toBe('pt-PT')

    setUserLanguage('en')
    expect(getUserLanguage()).toBe('en')
    expect(getDateLocale()).toBe('en-GB')

    // Uma vez escolhido manualmente, o locale do tenant não deve reverter a escolha do utilizador
    setTenantLanguage('pt-PT')
    expect(getUserLanguage()).toBe('en')
    expect(getDateLocale()).toBe('en-GB')
  })

  it('stays in sync with i18n.language after changeLanguage is called directly', async () => {
    await i18n.changeLanguage('es')
    expect(getDateLocale()).toBe('es-ES')
  })
})
