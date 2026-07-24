import { getPatientHistory } from '@repositories/appointment.repository'

export interface NoShowScore {
  score: number
  risk: 'low' | 'medium' | 'high'
  factors: string[]
}

export async function scorePatient(
  paciente: string,
  tenantSlug: string,
  appointmentData: { date: string; time: string },
): Promise<NoShowScore> {
  const history = await getPatientHistory(paciente, tenantSlug)
  const factors: string[] = []
  let score = 0

  // Factor 1: Historical no-show rate (weight: 50pts)
  if (history.total >= 2) {
    const rate = history.noShows / history.total
    score += Math.round(rate * 50)
    if (history.noShows > 0) {
      factors.push(
        `Histórico: ${history.noShows} de ${history.total} consultas anteriores sem comparecimento`,
      )
    }
  } else {
    score += 10
    factors.push('Histórico insuficiente — risco base aplicado')
  }

  // Factor 2: Time of day (weight: 20pts)
  const hour = parseInt(appointmentData.time.split(':')[0] ?? '12', 10)
  if (hour <= 9) {
    score += 20
    factors.push('Horário de risco: consultas cedo da manhã têm maior taxa de falta')
  } else if (hour >= 17) {
    score += 15
    factors.push('Horário de risco: consultas no fim do dia têm maior taxa de falta')
  }

  // Factor 3: Day of week (weight: 15pts)
  const weekday = new Date(`${appointmentData.date}T12:00:00Z`).getUTCDay()
  if (weekday === 1 || weekday === 5) {
    score += 15
    factors.push('Dia de risco: segundas e sextas têm maior taxa de ausência')
  }

  // Factor 4: Recent cancellations (weight: 15pts)
  if (history.recentCancellations >= 2) {
    score += 15
    factors.push(`${history.recentCancellations} cancelamentos nos últimos 30 dias`)
  } else if (history.recentCancellations === 1) {
    score += 7
    factors.push('1 cancelamento nos últimos 30 dias')
  }

  score = Math.min(100, score)
  const risk: 'low' | 'medium' | 'high' = score < 30 ? 'low' : score < 60 ? 'medium' : 'high'

  if (factors.length === 0) factors.push('Sem fatores de risco identificados')

  return { score, risk, factors }
}
