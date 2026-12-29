import { describe, expect, it } from 'vitest'
import { detectEmergency, emergencyResponse } from '../src/services/emergency.service'
import type { TenantConfig } from '../../shared/types'

const config = {
  slug: 'cmp',
  phoneCountryCode: '351',
  agent: { enabled: true, humanHandoff: {} },
} as TenantConfig

describe('detecção determinística de emergência antes do LLM', () => {
  const emergencies = [
    'Não consigo respirar agora',
    'Estou a ter um ataque cardíaco',
    'Estou tendo um ataque cardiaco agora',
    'Dor forte no peito agora',
    'Perdi a consciência',
    'Estou inconsciente',
    'Convulsão agora',
    'Hemorragia grave',
    'Acidente grave',
    'Overdose agora',
    'Vou me suicidar agora',
    'Vou suicidar-me agora',
    'NAO CONSIGO RESPIRAR!!!',
    'Estou a ter um ataque cardíaco!',
    'Há uma hemorragia grave aqui',
  ]

  it.each(emergencies)('detecta: %s', (message) => {
    expect(detectEmergency(config, message)).toBe('112')
  })

  const safe = [
    'Tive dor no peito na semana passada para um check-up',
    'Tenho histórico familiar de infarto',
    'Preciso de urgência no horário da consulta',
    'Quero marcar uma consulta de cardiologia',
    'Qual o preço de uma consulta?',
    'A minha consulta é amanhã',
    'Tenho tosse há três dias',
    'Pode ajudar com uma receita?',
    'Quero atendimento humano',
    'A unidade está aberta hoje?',
  ]

  it.each(safe)('não dispara para: %s', (message) => {
    expect(detectEmergency(config, message)).toBeNull()
  })

  it('usa o número do tenant quando configurado', () => {
    expect(
      detectEmergency(
        { ...config, agent: { enabled: true, humanHandoff: { emergencyNumber: '999' } } },
        'não consigo respirar',
      ),
    ).toBe('999')
  })

  it('usa 192 para tenant brasileiro', () => {
    expect(detectEmergency({ ...config, phoneCountryCode: '55' }, 'não consigo respirar')).toBe('192')
  })

  it('permite mensagem configurável com o número seguro', () => {
    expect(
      emergencyResponse(
        { ...config, agent: { enabled: true, humanHandoff: { emergencyMessage: 'Ligue {number}.' } } },
        '112',
      ),
    ).toBe('Ligue 112.')
  })
})
