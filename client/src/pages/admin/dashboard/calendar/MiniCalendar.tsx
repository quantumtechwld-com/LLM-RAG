import { useMemo } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@lib/utils'
import { Button } from '@components/ui/button'
import type { Appointment } from '@api/admin'
import { getMonthDays, getWeekdayLabels } from './calendarUtils'

interface MiniCalendarProps {
  cursor: Date
  selectedDate: string
  todayIso: string
  byDate: Map<string, Appointment[]>
  locale: string
  onSelectDate: (iso: string) => void
  onCursorChange: (d: Date) => void
}

export function MiniCalendar({
  cursor,
  selectedDate,
  todayIso,
  byDate,
  locale,
  onSelectDate,
  onCursorChange,
}: Readonly<MiniCalendarProps>): JSX.Element {
  const year = cursor.getFullYear()
  const month = cursor.getMonth()
  const days = useMemo(() => getMonthDays(year, month), [year, month])
  const weekdayLabels = useMemo(() => getWeekdayLabels(locale), [locale])
  const monthLabel = cursor.toLocaleDateString(locale, { month: 'short', year: 'numeric' })

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium capitalize">{monthLabel}</span>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-sm"
            className="h-6 w-6"
            onClick={() => onCursorChange(new Date(year, month - 1, 1))}
          >
            <ChevronLeft className="h-3 w-3" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="h-6 w-6"
            onClick={() => onCursorChange(new Date(year, month + 1, 1))}
          >
            <ChevronRight className="h-3 w-3" />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-7">
        {weekdayLabels.map((label, i) => (
          // eslint-disable-next-line react/no-array-index-key -- weekday labels are positional
          <div key={`wl-${i}`} className="py-0.5 text-center text-[9px] text-muted-foreground">
            {label}
          </div>
        ))}
        {days.map(({ date, iso, inMonth }) => {
          const hasAppt = (byDate.get(iso)?.length ?? 0) > 0
          const isSelected = iso === selectedDate
          const isToday = iso === todayIso
          return (
            <button
              key={iso}
              type="button"
              onClick={() => onSelectDate(iso)}
              className={cn(
                'relative mx-auto flex h-7 w-7 flex-col items-center justify-center rounded text-[11px] transition-colors',
                inMonth ? 'text-foreground' : 'text-muted-foreground/30',
                isSelected ? 'bg-primary text-primary-foreground font-semibold' : 'hover:bg-muted',
                isToday && !isSelected ? 'ring-1 ring-primary text-primary font-semibold' : '',
              )}
            >
              {date.getDate()}
              {hasAppt && !isSelected && (
                <span className="absolute bottom-0.5 h-1 w-1 rounded-full bg-primary/60" />
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
