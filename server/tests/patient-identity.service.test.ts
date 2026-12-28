import { describe, expect, it } from 'vitest'
import {
  extractPatientNameFromOtpTurn,
  extractStandalonePatientName,
  patientNamesMatch,
} from '../src/services/patient-identity.service'

describe('patient identity extraction', () => {
  it('extracts the name from the name+phone turn without exposing the phone', () => {
    expect(extractPatientNameFromOtpTurn('Ricardo Leandro +351 912 091 197')).toBe('Ricardo Leandro')
    expect(extractPatientNameFromOtpTurn('Meu nome é Ana Maria, +351 912091198')).toBe('Ana Maria')
  })

  it('does not infer a name from a phone-only, OTP, scheduling, or short confirmation turn', () => {
    expect(extractPatientNameFromOtpTurn('+351 912 091 197')).toBeNull()
    expect(extractPatientNameFromOtpTurn('dia 30 às 15:00')).toBeNull()
    expect(extractStandalonePatientName('322705')).toBeNull()
    expect(extractStandalonePatientName('prossiga')).toBeNull()
  })

  it('normalizes accents and case only for conflict comparison', () => {
    expect(patientNamesMatch('João da Silva', 'joao da silva')).toBe(true)
    expect(patientNamesMatch('Ricardo Leandro', 'Ricardo Oliveira')).toBe(false)
  })
})
