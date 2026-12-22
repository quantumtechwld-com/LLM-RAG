import { describe, expect, it } from 'vitest'
import { buildCalendarEventBody } from '../src/services/google-calendar-sync.service'

const baseInput = {
  appointment: {
    _id: { toString: () => '507f1f77bcf86cd799439011' },
    tenantSlug: 'cmp',
    paciente: 'Alice Patient',
    telefone: '+351912345678',
    specialtyName: 'Cardiologia',
  },
  startDateTime: '2026-03-07T09:00:00.000Z',
  endDateTime: '2026-03-07T09:45:00.000Z',
  timezone: 'Europe/Lisbon',
  includePatientDetailsInDescription: false,
    includeClinicNameInTitle: false,
  includeSpecialtyInTitle: false,
  includePatientNameInTitle: false,
}

describe('Google Calendar event builder', () => {
  it('mantém o título privado por defeito e não inclui PII', () => {
    const body = buildCalendarEventBody(baseInput)

    expect(body.summary).toBe('Consulta')
    expect(body.description).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('Alice Patient')
    expect(JSON.stringify(body)).not.toContain('+351912345678')
  })

  it('inclui especialidade e nome quando ambas as flags estão activas', () => {
    const body = buildCalendarEventBody({
      ...baseInput,
      includeSpecialtyInTitle: true,
      includePatientNameInTitle: true,
    })

    expect(body.summary).toBe('Consulta — Cardiologia — Alice Patient')
  })

  it('inclui o nome da clínica antes da especialidade quando a flag está activa', () => {
    const body = buildCalendarEventBody({
      ...baseInput,
      appointment: { ...baseInput.appointment, clinicName: 'Unidade Central' },
      includeClinicNameInTitle: true,
      includeSpecialtyInTitle: true,
      includePatientNameInTitle: true,
    })

    expect(body.summary).toBe('Consulta — Unidade Central — Cardiologia — Alice Patient')
  })

  it('inclui apenas a especialidade quando só essa flag está activa', () => {
    const body = buildCalendarEventBody({ ...baseInput, includeSpecialtyInTitle: true })

    expect(body.summary).toBe('Consulta — Cardiologia')
    expect(body.summary).not.toContain('Alice Patient')
  })

  it('inclui apenas o nome quando só essa flag está activa', () => {
    const body = buildCalendarEventBody({ ...baseInput, includePatientNameInTitle: true })

    expect(body.summary).toBe('Consulta — Alice Patient')
    expect(body.summary).not.toContain('Cardiologia')
  })

  it('faz fallback limpo quando os trechos estão vazios ou ausentes', () => {
    const body = buildCalendarEventBody({
      ...baseInput,
      appointment: { ...baseInput.appointment, paciente: '   ', specialtyName: '   ' },
      includeSpecialtyInTitle: true,
      includePatientNameInTitle: true,
    })

    expect(body.summary).toBe('Consulta')
    expect(body.summary).not.toMatch(/—\s*$/u)
  })

  it('normaliza espaços e quebras de linha nos trechos do título', () => {
    const body = buildCalendarEventBody({
      ...baseInput,
      appointment: {
        ...baseInput.appointment,
        paciente: '  Alice\n  Patient  ',
        telefone: '+351 912 345 678',
        specialtyName: '  Cardiologia\tPediátrica  ',
      },
      includeSpecialtyInTitle: true,
      includePatientNameInTitle: true,
    })

    expect(body.summary).toBe('Consulta — Cardiologia Pediátrica — Alice Patient')
  })

  it('inclui especialidade, nome e telefone na descrição quando opt-in', () => {
    const body = buildCalendarEventBody({
      ...baseInput,
      includePatientDetailsInDescription: true,
    })

    expect(body.description).toBe(
      'Especialidade: Cardiologia\nPaciente: Alice Patient\nTelefone: +351912345678',
    )
  })

  it('preserva o mesmo padrão de título entre criação e reagendamento', () => {
    const createBody = buildCalendarEventBody({
      ...baseInput,
      includeSpecialtyInTitle: true,
      includePatientNameInTitle: true,
    })
    const updateBody = buildCalendarEventBody({
      ...baseInput,
      startDateTime: '2026-03-08T11:00:00.000Z',
      endDateTime: '2026-03-08T11:45:00.000Z',
      includeSpecialtyInTitle: true,
      includePatientNameInTitle: true,
    })

    expect(createBody.summary).toBe(updateBody.summary)
    expect(updateBody.start.dateTime).toBe('2026-03-08T11:00:00.000Z')
  })
})
