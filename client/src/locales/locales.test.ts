import { describe, expect, it } from 'vitest'
import pt from './pt.json'
import en from './en.json'
import es from './es.json'

/**
 * F1.5 — fundação i18n de 3 idiomas.
 *
 * Os ficheiros JSON de tradução não têm qualquer validação de tipos que impeça
 * uma chave de ser esquecida numa língua (ao contrário do dicionário do widget,
 * que é tipado via `Record<WidgetLang, WidgetStrings>` e por isso já é validado
 * pelo compilador). Este teste garante que pt/en/es nunca divergem em silêncio —
 * falha imediatamente se uma chave for adicionada/removida apenas numa língua.
 */

type JsonObject = { [key: string]: unknown }

function flattenKeys(obj: JsonObject, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return flattenKeys(value as JsonObject, path)
    }
    return [path]
  })
}

describe('locale key parity', () => {
  const locales: Record<string, JsonObject> = {
    pt: pt as JsonObject,
    en: en as JsonObject,
    es: es as JsonObject,
  }

  const keysByLocale = Object.fromEntries(
    Object.entries(locales).map(([lang, dict]) => [lang, flattenKeys(dict).sort()]),
  )

  it('pt.json is not empty (sanity check for the reference locale)', () => {
    expect(keysByLocale['pt'].length).toBeGreaterThan(0)
  })

  it.each(['en', 'es'])('%s.json has exactly the same keys as pt.json', (lang) => {
    const reference = keysByLocale['pt']
    const target = keysByLocale[lang]

    const missing = reference.filter((key) => !target.includes(key))
    const extra = target.filter((key) => !reference.includes(key))

    expect(missing, `chaves em falta em ${lang}.json: ${missing.join(', ')}`).toEqual([])
    expect(extra, `chaves a mais em ${lang}.json (não existem em pt.json): ${extra.join(', ')}`).toEqual([])
  })

  it('every translated string is non-empty', () => {
    for (const [lang, dict] of Object.entries(locales)) {
      const keys = flattenKeys(dict)
      for (const key of keys) {
        const value = key.split('.').reduce<unknown>((acc, part) => (acc as JsonObject)[part], dict)
        expect(typeof value, `${lang}.json → ${key}`).toBe('string')
        expect((value as string).length, `${lang}.json → ${key} está vazio`).toBeGreaterThan(0)
      }
    }
  })
})
