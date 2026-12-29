import type { TenantConfig } from '@shared/types'

const DEFAULT_PHRASES = [
  'nao consigo respirar',
  'não consigo respirar',
  'estou a ter um ataque cardiaco',
  'estou tendo um ataque cardiaco',
  'dor forte no peito agora',
  'perdi a consciencia',
  'estou inconsciente',
  'convulsao agora',
  'hemorragia grave',
  'acidente grave',
  'overdose agora',
  'vou me suicidar agora',
  'vou suicidar-me agora',
]

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-PT')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function emergencyNumber(config: TenantConfig): string {
  const configured = config.agent?.humanHandoff?.emergencyNumber
  if (configured) return configured
  return config.phoneCountryCode === '55' ? '192' : '112'
}

export function detectEmergency(config: TenantConfig, text: string): string | null {
  const normalized = normalize(text)
  if (!normalized) return null
  const configured = config.agent?.humanHandoff?.emergencyPhrases ?? []
  const phrases = [...DEFAULT_PHRASES.map(normalize), ...configured.map(normalize)].filter(Boolean)
  const matched = phrases.some((phrase) => normalized.includes(phrase))
  return matched ? emergencyNumber(config) : null
}

export function emergencyResponse(config: TenantConfig, number: string): string {
  const template = config.agent?.humanHandoff?.emergencyMessage
  return (
    template?.replace('{number}', number) ??
    `Se está perante uma emergência, ligue imediatamente para ${number}. Não posso substituir os serviços de emergência.`
  )
}
