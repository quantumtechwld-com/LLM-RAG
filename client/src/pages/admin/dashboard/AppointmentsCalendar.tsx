import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Card, CardContent, CardHeader, CardTitle } from '@components/ui/card'
import { Button } from '@components/ui/button'
import { Badge } from '@components/ui/badge'
import { cn } from '@lib/utils'
import { fetchAppointments, type Appointment } from '@api/admin'
import type { DashboardWidgetProps } from './dashboardWidgetRegistry'

const STATUS_DOT: Record<string, string> = {
  active: 'bg-blue-500',
  attended: 'bg-green-500',
  no_show: 'bg-red-500',
  cancelled: 'bg-gray-400',
}

/** Iniciais dos dias da semana (D/S/T…) calculadas dinamicamente para o locale do tenant — evita hardcode em português. */
function getWeekdayLabels(locale: string): string[] {
  const formatter = new Intl.DateTimeFormat(locale, { weekday: 'narrow' })
  // 2024-01-07 é um domingo — usado apenas como referência para gerar a semana completa.
  return Array.from({ length: 7 }, (_, i) => formatter.format(new Date(2024, 0, 7 + i)))
}

function toISODate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function parseISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1)
}

/** Widget "Calendário de marcações" — grelha mensal + painel de detalhe do dia seleccionado. */
export default function AppointmentsCalendar({ tenant, locale }: Readonly<DashboardWidgetProps>): JSX.Element {
  const { t } = useTranslation()
  const weekdayLabels = useMemo(() => getWeekdayLabels(locale), [locale])
  const today = useMemo(() => new Date(), [])
  const [cursor, setCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1))
  const [selectedDate, setSelectedDate] = useState(() => toISODate(today))
  const [appointments, setAppointments] = useState<Appointment[]>([])
  const [loading, setLoading] = useState(false)

  const year = cursor.getFullYear()
  const month = cursor.getMonth()

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    const from = toISODate(new Date(year, month, 1))
    const to = toISODate(new Date(year, month + 1, 0))

    // O endpoint limita `limit` a 100 por página — um mês com mais marcações do que isso
    // precisa de ser reunido em múltiplas páginas (a grelha do calendário precisa de TODAS
    // as marcações do mês, não de uma página só).
    async function loadAllAppointmentsForMonth(): Promise<Appointment[]> {
      const pageSize = 100
      const first = await fetchAppointments(tenant, { dateFrom: from, dateTo: to }, { page: 1, limit: pageSize })
      const totalPages = Math.ceil(first.total / pageSize)
      const remainingPages = await Promise.all(
        Array.from({ length: Math.max(0, totalPages - 1) }, (_, i) =>
          fetchAppointments(tenant, { dateFrom: from, dateTo: to }, { page: i + 2, limit: pageSize }),
        ),
      )
      return [...first.appointments, ...remainingPages.flatMap((p) => p.appointments)]
    }

    loadAllAppointmentsForMonth()
      .then((all) => {
        if (!cancelled) setAppointments(all)
      })
      .catch(() => {
        if (!cancelled) setAppointments([])
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [tenant, year, month])

  const byDate = useMemo(() => {
    const map = new Map<string, Appointment[]>()
    for (const appt of appointments) {
      const list = map.get(appt.date) ?? []
      list.push(appt)
      map.set(appt.date, list)
    }
    return map
  }, [appointments])

  const days = useMemo(() => {
    const first = new Date(year, month, 1)
    const last = new Date(year, month + 1, 0)
    const gridStart = new Date(first)
    gridStart.setDate(gridStart.getDate() - first.getDay())
    const gridEnd = new Date(last)
    gridEnd.setDate(gridEnd.getDate() + (6 - last.getDay()))

    const cells: Array<{ date: Date; iso: string; inMonth: boolean }> = []
    for (const d = new Date(gridStart); d <= gridEnd; d.setDate(d.getDate() + 1)) {
      cells.push({ date: new Date(d), iso: toISODate(d), inMonth: d.getMonth() === month })
    }
    return cells
  }, [year, month])

  const selectedAppointments = byDate.get(selectedDate) ?? []
  const monthLabel = cursor.toLocaleDateString(locale, { month: 'long', year: 'numeric' })
  const todayIso = toISODate(today)

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-sm font-medium capitalize">{monthLabel}</CardTitle>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('admin.dashboard.prev_month')}
            onClick={() => setCursor(new Date(year, month - 1, 1))}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('admin.dashboard.next_month')}
            onClick={() => setCursor(new Date(year, month + 1, 1))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_260px]">
          <div>
            <div className="grid grid-cols-7 gap-1 text-center text-xs font-medium text-muted-foreground">
              {weekdayLabels.map((label, i) => (
                // eslint-disable-next-line react/no-array-index-key -- rótulos calculados por posição na semana, sem re-ordenação
                <div key={`${label}-${i}`} className="py-1">{label}</div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {days.map(({ date, iso, inMonth }) => {
                const dayAppointments = byDate.get(iso) ?? []
                const isSelected = iso === selectedDate
                const isToday = iso === todayIso
                return (
                  <button
                    key={iso}
                    type="button"
                    onClick={() => setSelectedDate(iso)}
                    className={cn(
                      'flex h-16 flex-col items-center justify-start gap-1 rounded-md border p-1 text-xs transition-colors',
                      inMonth ? 'text-foreground' : 'text-muted-foreground/50',
                      isSelected ? 'border-primary bg-primary/10' : 'border-transparent hover:bg-muted',
                      isToday && !isSelected ? 'border-muted-foreground/40' : '',
                    )}
                  >
                    <span className={cn('font-medium', isToday && 'text-primary')}>{date.getDate()}</span>
                    {dayAppointments.length > 0 && (
                      <span className="flex items-center gap-0.5">
                        {dayAppointments.slice(0, 3).map((a) => (
                          <span key={a._id} className={cn('h-1.5 w-1.5 rounded-full', STATUS_DOT[a.status])} />
                        ))}
                        {dayAppointments.length > 3 && (
                          <span className="text-[10px] text-muted-foreground">+{dayAppointments.length - 3}</span>
                        )}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="rounded-md border p-3">
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {parseISODate(selectedDate).toLocaleDateString(locale, { day: '2-digit', month: 'long' })}
            </p>
            <DayPanelContent loading={loading} appointments={selectedAppointments} />
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

interface DayPanelContentProps {
  loading: boolean
  appointments: Appointment[]
}

function DayPanelContent({ loading, appointments }: Readonly<DayPanelContentProps>): JSX.Element {
  const { t } = useTranslation()
  if (loading) {
    return <p className="text-xs text-muted-foreground">{t('common.loading')}</p>
  }
  if (appointments.length === 0) {
    return <p className="text-xs text-muted-foreground">{t('admin.dashboard.no_appointments_day')}</p>
  }
  return (
    <ul className="space-y-2">
      {appointments
        .slice()
        .sort((a, b) => a.time.localeCompare(b.time))
        .map((a) => (
          <li key={a._id} className="flex items-center justify-between gap-2 text-xs">
            <p className="min-w-0 truncate font-medium text-foreground">{a.time} — {a.paciente}</p>
            <Badge variant="outline" className="shrink-0 capitalize">{t(`admin.analytics.status_${a.status}`)}</Badge>
          </li>
        ))}
    </ul>
  )
}
