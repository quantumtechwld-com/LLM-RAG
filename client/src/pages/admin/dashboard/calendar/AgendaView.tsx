import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@components/ui/badge'
import { cn } from '@lib/utils'
import type { Appointment } from '@api/admin'
import { groupByDate, STATUS_DOT, parseISODate } from './calendarUtils'

interface AgendaViewProps {
  appointments: Appointment[]
  locale: string
  loading: boolean
  onSelectAppointment: (appt: Appointment) => void
}

export function AgendaView({
  appointments,
  locale,
  loading,
  onSelectAppointment,
}: Readonly<AgendaViewProps>): JSX.Element {
  const { t } = useTranslation()

  const sorted = useMemo(
    () => appointments.slice().sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`)),
    [appointments],
  )

  const byDate = useMemo(() => groupByDate(sorted), [sorted])

  const dates = useMemo(
    () => Array.from(new Set(sorted.map((a) => a.date))).sort((a, b) => a.localeCompare(b)),
    [sorted],
  )

  if (loading) {
    return <p className="py-4 text-xs text-muted-foreground">{t('common.loading')}</p>
  }

  if (dates.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        {t('admin.dashboard.no_appointments_agenda')}
      </p>
    )
  }

  return (
    <div className="space-y-4 overflow-y-auto pr-1" style={{ maxHeight: '600px' }}>
      {dates.map((dateIso) => {
        const dayAppts = (byDate.get(dateIso) ?? []).slice().sort((a, b) => a.time.localeCompare(b.time))
        const label = parseISODate(dateIso).toLocaleDateString(locale, {
          weekday: 'long',
          day: '2-digit',
          month: 'long',
        })
        return (
          <div key={dateIso}>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {label}
            </p>
            <ul className="space-y-1">
              {dayAppts.map((appt) => (
                <li key={appt._id}>
                  <button
                    type="button"
                    onClick={() => onSelectAppointment(appt)}
                    className="flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left text-sm transition-colors hover:bg-muted"
                  >
                    <span className={cn('h-2 w-2 shrink-0 rounded-full', STATUS_DOT[appt.status] ?? 'bg-gray-400')} />
                    <span className="w-12 shrink-0 font-medium tabular-nums">{appt.time}</span>
                    <span className="min-w-0 flex-1 truncate">{appt.paciente}</span>
                    {appt.unidade && (
                      <span className="shrink-0 text-xs text-muted-foreground">{appt.unidade}</span>
                    )}
                    <Badge variant="outline" className="shrink-0 text-[10px]">
                      {t(`admin.analytics.status_${appt.status}`)}
                    </Badge>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </div>
  )
}
