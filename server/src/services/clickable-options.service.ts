import type { DetectedLanguage } from './language.service'

export interface ClickableScheduleOptions {
  tipo: 'horario'
  data: string
  scheduleOfferId?: string
  grupos: Array<{
    periodo: 'manha' | 'tarde'
    itens: Array<{ rotulo: string; valor: string }>
  }>
}

interface AvailabilityResult {
  data?: unknown
  horarios?: unknown
}

function isTime(value: unknown): value is string {
  return typeof value === 'string' && /^\d{2}:\d{2}$/.test(value)
}

export function buildClickableScheduleOptions(
  result: AvailabilityResult,
  language: DetectedLanguage | undefined,
  offset = 0,
  scheduleOfferId?: string,
): ClickableScheduleOptions | null {
  if (typeof result.data !== 'string' || !Array.isArray(result.horarios)) return null
  const times = result.horarios
    .map((item) =>
      item && typeof item === 'object' ? (item as Record<string, unknown>).horario : null,
    )
    .filter(isTime)
  const visible = times.slice(offset, offset + (offset === 0 ? 12 : times.length))
  if (visible.length === 0) return null
  const groups = new Map<'manha' | 'tarde', string[]>()
  for (const time of visible) {
    const period = Number(time.slice(0, 2)) < 12 ? 'manha' : 'tarde'
    groups.set(period, [...(groups.get(period) ?? []), time])
  }
  const grupo = (periodo: 'manha' | 'tarde'): ClickableScheduleOptions['grupos'] => {
    const items = groups.get(periodo)
    return items && items.length > 0
      ? [{ periodo, itens: items.map((valor) => ({ rotulo: valor, valor })) }]
      : []
  }
  const opcoes: ClickableScheduleOptions = {
    tipo: 'horario',
    data: result.data,
    ...(scheduleOfferId ? { scheduleOfferId } : {}),
    grupos: [...grupo('manha'), ...grupo('tarde')],
  }
  if (offset === 0 && times.length > 12) {
    opcoes.grupos.push({
      periodo: 'tarde',
      itens: [
        {
          rotulo: language === 'en' ? 'See more' : 'Ver mais',
          valor: 'ver_mais',
        },
      ],
    })
  }
  return opcoes
}

export function availabilityInstruction(language: DetectedLanguage | undefined): string {
  return language === 'en'
    ? 'Availability was returned as selectable options. Do not repeat the list; ask the patient to choose one of the displayed times.'
    : 'A disponibilidade foi apresentada como opções seleccionáveis. Não repita a lista; peça ao paciente que escolha um dos horários apresentados.'
}
