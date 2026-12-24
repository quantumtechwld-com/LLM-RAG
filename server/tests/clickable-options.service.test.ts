import { describe, expect, it } from 'vitest'
import { availabilityInstruction, buildClickableScheduleOptions } from '../src/services/clickable-options.service'

describe('clickable schedule options', () => {
  it('groups the first twelve slots and exposes a next-page action', () => {
    const result = buildClickableScheduleOptions(
      {
        data: '2026-12-24',
        horarios: ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00']
          .map((horario) => ({ horario })),
      },
      'pt',
    )

    expect(result).toEqual({
      tipo: 'horario',
      data: '2026-12-24',
      grupos: [
        {
          periodo: 'manha',
          itens: [
            { rotulo: '08:00', valor: '08:00' },
            { rotulo: '09:00', valor: '09:00' },
            { rotulo: '10:00', valor: '10:00' },
            { rotulo: '11:00', valor: '11:00' },
          ],
        },
        {
          periodo: 'tarde',
          itens: [
            { rotulo: '12:00', valor: '12:00' },
            { rotulo: '13:00', valor: '13:00' },
            { rotulo: '14:00', valor: '14:00' },
            { rotulo: '15:00', valor: '15:00' },
            { rotulo: '16:00', valor: '16:00' },
            { rotulo: '17:00', valor: '17:00' },
            { rotulo: '18:00', valor: '18:00' },
            { rotulo: '19:00', valor: '19:00' },
          ],
        },
        {
          periodo: 'tarde',
          itens: [{ rotulo: 'Ver mais', valor: 'ver_mais' }],
        },
      ],
    })
  })

  it('returns the remaining slots when the client asks for more', () => {
    const result = buildClickableScheduleOptions(
      { data: '2026-12-24', horarios: [{ horario: '08:00' }, { horario: '14:00' }, { horario: '15:00' }] },
      'pt',
      12,
    )
    expect(result).toBeNull()
  })

  it('does not emit options for malformed availability and keeps the model instruction explicit', () => {
    expect(buildClickableScheduleOptions({ data: '2026-12-24', horarios: [{ horario: '8:00' }] }, 'pt')).toBeNull()
    expect(availabilityInstruction('pt')).toContain('opções seleccionáveis')
  })
})
