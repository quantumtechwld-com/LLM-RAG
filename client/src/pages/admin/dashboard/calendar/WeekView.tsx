import { Fragment, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@lib/utils'
import type { Appointment } from '@api/admin'
import { getWeekDays, HOUR_SLOTS, STATUS_BLOCK, isInHourSlot } from './calendarUtils'

interface WeekViewProps {
  cursor: Date
  byDate: Map<string, Appointment[]>
  selectedDate: string
  todayIso: string
  locale: string
  loading: boolean
  onSelectDate: (iso: string) => void
  onSelectAppointment: (appt: Appointment) => void
  onCreateSlot?: (date: string, time?: string) => void
}

export function WeekView({
  cursor,
  byDate,
  selectedDate,
  todayIso,
  locale,
  loading,
  onSelectDate,
  onSelectAppointment,
  onCreateSlot,
}: Readonly<WeekViewProps>): JSX.Element {
  const { t } = useTranslation()
  const weekDays = useMemo(() => getWeekDays(cursor), [cursor])

  if (loading) {
    return <p className="py-4 text-xs text-muted-foreground">{t('common.loading')}</p>
  }

  return (
    <div className="overflow-auto rounded-md border" style={{ maxHeight: '600px' }}>
      {/* grid: 56px time column + 7 equal day columns */}
      <div className="grid min-w-120" style={{ gridTemplateColumns: '56px repeat(7, 1fr)' }}>

        {/* Header row */}
        <div className="sticky top-0 z-10 border-b bg-background" />
        {weekDays.map(({ date, iso }) => {
          const isToday = iso === todayIso
          const isSelected = iso === selectedDate
          return (
            <button
              key={iso}
              type="button"
              onClick={() => onSelectDate(iso)}
              className="sticky top-0 z-10 border-b border-l bg-background py-2 text-center hover:bg-muted transition-colors"
            >
              <div className="text-[10px] uppercase text-muted-foreground">
                {date.toLocaleDateString(locale, { weekday: 'narrow' })}
              </div>
              <div className={cn(
                'mx-auto flex h-7 w-7 items-center justify-center rounded-full text-sm font-medium',
                isToday ? 'bg-primary text-primary-foreground' : '',
                isSelected && !isToday ? 'ring-1 ring-primary text-primary' : '',
              )}>
                {date.getDate()}
              </div>
            </button>
          )
        })}

        {/* Hour rows */}
        {HOUR_SLOTS.map((hour) => (
          <Fragment key={hour}>
            <div className="h-14 border-b pr-2 pt-1 text-right text-[10px] text-muted-foreground">
              {hour}
            </div>
            {weekDays.map(({ iso }) => {
              const appts = (byDate.get(iso) ?? []).filter((a) => isInHourSlot(a.time, hour))
              return (
                <button
                  key={`${hour}-${iso}`}
                  type="button"
                  aria-label={onCreateSlot ? t('admin.dashboard.create_slot') : undefined}
                  onClick={() => onCreateSlot?.(iso, hour)}
                  className={cn(
                    'h-14 border-b border-l p-0.5 space-y-0.5 text-left',
                    iso === todayIso ? 'bg-blue-50/40' : '',
                    onCreateSlot ? 'cursor-pointer hover:bg-muted/50' : 'cursor-default',
                  )}
                >
                  {appts.map((appt) => (
                    <button
                      key={appt._id}
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onSelectAppointment(appt) }}
                      className={cn(
                        'w-full truncate rounded border px-1 py-0.5 text-left text-[10px] hover:opacity-80',
                        STATUS_BLOCK[appt.status] ?? STATUS_BLOCK.active,
                      )}
                    >
                      <span className="font-semibold">{appt.time}</span>{' '}
                      {appt.paciente}
                    </button>
                  ))}
                </button>
              )
            })}
          </Fragment>
        ))}
      </div>
    </div>
  )
}
