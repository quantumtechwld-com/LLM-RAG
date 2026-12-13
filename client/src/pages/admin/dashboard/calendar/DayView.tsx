import { Fragment, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@lib/utils'
import type { Appointment } from '@api/admin'
import { HOUR_SLOTS, STATUS_BLOCK, isInHourSlot, toISODate } from './calendarUtils'

interface DayViewProps {
  cursor: Date
  appointments: Appointment[]
  locale: string
  loading: boolean
  onSelectAppointment: (appt: Appointment) => void
  onCreateSlot?: (date: string, time?: string) => void
}

export function DayView({
  cursor,
  appointments,
  locale,
  loading,
  onSelectAppointment,
  onCreateSlot,
}: Readonly<DayViewProps>): JSX.Element {
  const { t } = useTranslation()
  const iso = useMemo(() => toISODate(cursor), [cursor])
  const dateLabel = cursor.toLocaleDateString(locale, { weekday: 'long', day: '2-digit', month: 'long' })

  if (loading) {
    return <p className="py-4 text-xs text-muted-foreground">{t('common.loading')}</p>
  }

  return (
    <div className="overflow-auto rounded-md border" style={{ maxHeight: '600px' }}>
      <div className="grid" style={{ gridTemplateColumns: '56px 1fr' }}>
        {/* Header */}
        <div className="sticky top-0 z-10 border-b bg-background" />
        <div className="sticky top-0 z-10 border-b border-l bg-background py-2 text-center">
          <p className="text-xs font-medium capitalize">{dateLabel}</p>
        </div>

        {/* Hour rows */}
        {HOUR_SLOTS.map((hour) => {
          const appts = appointments.filter((a) => isInHourSlot(a.time, hour))
          return (
            <Fragment key={hour}>
              <div className="h-14 border-b pr-2 pt-1 text-right text-[10px] text-muted-foreground">
                {hour}
              </div>
              <button
                type="button"
                aria-label={onCreateSlot ? t('admin.dashboard.create_slot') : undefined}
                onClick={() => onCreateSlot?.(iso, hour)}
                className={cn(
                  'h-14 border-b border-l p-0.5 space-y-0.5 text-left',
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
            </Fragment>
          )
        })}
      </div>
    </div>
  )
}
