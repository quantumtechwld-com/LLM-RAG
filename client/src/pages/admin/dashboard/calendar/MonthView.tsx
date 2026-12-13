import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@components/ui/badge'
import { cn } from '@lib/utils'
import type { Appointment } from '@api/admin'
import { getMonthDays, getWeekdayLabels, STATUS_DOT, parseISODate } from './calendarUtils'

interface MonthViewProps {
  year: number
  month: number
  byDate: Map<string, Appointment[]>
  selectedDate: string
  todayIso: string
  locale: string
  loading: boolean
  onSelectDate: (iso: string) => void
  onSelectAppointment: (appt: Appointment) => void
  onCreateSlot?: (date: string) => void
}

export function MonthView({
  year,
  month,
  byDate,
  selectedDate,
  todayIso,
  locale,
  loading,
  onSelectDate,
  onSelectAppointment,
  onCreateSlot,
}: Readonly<MonthViewProps>): JSX.Element {
  const { t } = useTranslation()
  const weekdayLabels = useMemo(() => getWeekdayLabels(locale), [locale])
  const days = useMemo(() => getMonthDays(year, month), [year, month])

  // Computed directly (no useMemo) so they always reflect the current selectedDate prop
  const selectedAppointments = (byDate.get(selectedDate) ?? [])
    .slice()
    .sort((a, b) => a.time.localeCompare(b.time))
  const selectedDateLabel = parseISODate(selectedDate).toLocaleDateString(locale, {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
  })

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_300px]">
      {/* Month grid */}
      <div>
        <div className="grid grid-cols-7 gap-1 text-center text-xs font-medium text-muted-foreground mb-1">
          {weekdayLabels.map((label, i) => (
            // eslint-disable-next-line react/no-array-index-key -- weekday labels are positional
            <div key={`${label}-${i}`} className="py-1">{label}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {days.map(({ date, iso, inMonth }) => {
            const dayAppts = byDate.get(iso) ?? []
            const isSelected = iso === selectedDate
            const isToday = iso === todayIso
            const firstTime = dayAppts.slice().sort((a, b) => a.time.localeCompare(b.time))[0]?.time
            return (
              <button
                key={iso}
                type="button"
                onClick={() => onSelectDate(iso)}
                onDoubleClick={() => onCreateSlot?.(iso)}
                title={onCreateSlot ? t('admin.dashboard.dbl_click_create') : undefined}
                className={cn(
                  'flex h-20 flex-col items-start justify-start gap-0.5 rounded-md border p-1.5 text-xs transition-colors',
                  inMonth ? 'text-foreground' : 'text-muted-foreground/40',
                  isSelected ? 'border-primary bg-primary/10' : 'border-transparent hover:bg-muted',
                  isToday && !isSelected ? 'border-muted-foreground/40' : '',
                )}
              >
                <span className={cn('font-semibold leading-none', isToday && 'text-primary')}>
                  {date.getDate()}
                </span>
                {firstTime && (
                  <span className="text-[10px] leading-none text-muted-foreground">{firstTime}</span>
                )}
                {dayAppts.length > 0 && (
                  <span className="mt-auto flex flex-wrap items-center gap-0.5">
                    {dayAppts.slice(0, 3).map((a) => (
                      <span key={a._id} className={cn('h-1.5 w-1.5 rounded-full', STATUS_DOT[a.status])} />
                    ))}
                    {dayAppts.length > 3 && (
                      <span className="text-[10px] text-muted-foreground">+{dayAppts.length - 3}</span>
                    )}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* Day detail panel */}
      <div className="rounded-md border p-4" data-testid="day-panel">
        <p className="mb-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {selectedDateLabel}
        </p>
        {loading && <p className="text-xs text-muted-foreground">{t('common.loading')}</p>}
        {!loading && selectedAppointments.length === 0 && (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">{t('admin.dashboard.no_appointments_day')}</p>
            {onCreateSlot && (
              <button
                type="button"
                onClick={() => onCreateSlot(selectedDate)}
                className="text-xs text-primary hover:underline"
              >
                + {t('admin.dashboard.create_slot')}
              </button>
            )}
          </div>
        )}
        {!loading && selectedAppointments.length > 0 && (
          <ul className="space-y-1">
            {selectedAppointments.map((a) => (
              <li key={a._id}>
                <button
                  type="button"
                  onClick={() => onSelectAppointment(a)}
                  className="w-full flex items-center justify-between gap-2 rounded px-1 py-1 text-xs hover:bg-muted text-left transition-colors"
                >
                  <span className="min-w-0 truncate font-medium">
                    {a.time} — {a.paciente}
                  </span>
                  <Badge variant="outline" className="shrink-0 text-[10px] capitalize">
                    {t(`admin.analytics.status_${a.status}`)}
                  </Badge>
                </button>
              </li>
            ))}
            {onCreateSlot && (
              <li className="pt-1">
                <button
                  type="button"
                  onClick={() => onCreateSlot(selectedDate)}
                  className="text-xs text-primary hover:underline"
                >
                  + {t('admin.dashboard.create_slot')}
                </button>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  )
}
