import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Calendar, CalendarDays, CalendarClock, List } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@components/ui/select'
import { Card, CardContent, CardHeader, CardTitle } from '@components/ui/card'
import { Button } from '@components/ui/button'
import { fetchAppointments, type Appointment } from '@api/admin'
import type { DashboardWidgetProps } from './dashboardWidgetRegistry'
import {
  toISODate,
  parseISODate,
  getMonthBounds,
  getWeekBounds,
  getAgendaBounds,
  groupByDate,
} from './calendar/calendarUtils'
import { MonthView } from './calendar/MonthView'
import { WeekView } from './calendar/WeekView'
import { DayView } from './calendar/DayView'
import { AgendaView } from './calendar/AgendaView'
import { AppointmentDetailDialog } from './calendar/AppointmentDetailDialog'
import { MiniCalendar } from './calendar/MiniCalendar'

type ViewMode = 'month' | 'week' | 'day' | 'agenda'

const VIEW_ICONS = {
  month: Calendar,
  week: CalendarDays,
  day: CalendarClock,
  agenda: List,
} as const

/** Widget "Calendário de marcações" com vistas Mês / Semana / Dia / Agenda. */
export default function AppointmentsCalendar({
  tenant,
  locale,
  onCreateAppointment,
}: Readonly<DashboardWidgetProps>): JSX.Element {
  const { t } = useTranslation()
  const today = useMemo(() => new Date(), [])
  const todayIso = useMemo(() => toISODate(today), [today])

  const [viewMode, setViewMode] = useState<ViewMode>('month')
  const [cursor, setCursor] = useState<Date>(() => new Date(today))
  const [selectedDate, setSelectedDate] = useState(todayIso)
  const [selectedAppointment, setSelectedAppointment] = useState<Appointment | null>(null)
  const [appointments, setAppointments] = useState<Appointment[]>([])
  const [loading, setLoading] = useState(false)
  const [filterProfessional, setFilterProfessional] = useState('')
  const [filterUnit, setFilterUnit] = useState('')

  const dateRange = useMemo(() => {
    if (viewMode === 'month') return getMonthBounds(cursor.getFullYear(), cursor.getMonth())
    if (viewMode === 'week') return getWeekBounds(cursor)
    if (viewMode === 'day') { const iso = toISODate(cursor); return { from: iso, to: iso } }
    return getAgendaBounds(today)
  }, [viewMode, cursor, today])

  // Use string values as deps so a new object reference (same period) does not re-trigger a fetch
  const rangeFrom = dateRange.from
  const rangeTo = dateRange.to

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    async function loadAll(): Promise<Appointment[]> {
      const pageSize = 100
      const first = await fetchAppointments(tenant, { dateFrom: rangeFrom, dateTo: rangeTo }, { page: 1, limit: pageSize })
      const totalPages = Math.ceil((first.total ?? 0) / pageSize)
      const rest = await Promise.all(
        Array.from({ length: Math.max(0, totalPages - 1) }, (_, i) =>
          fetchAppointments(tenant, { dateFrom: rangeFrom, dateTo: rangeTo }, { page: i + 2, limit: pageSize }),
        ),
      )
      return [...first.appointments, ...rest.flatMap((p) => p.appointments)]
    }
    loadAll()
      .then((all) => { if (!cancelled) setAppointments(all) })
      .catch(() => { if (!cancelled) setAppointments([]) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [tenant, rangeFrom, rangeTo])

  const professionals = useMemo(() => {
    const names = new Set<string>()
    for (const a of appointments) {
      if (a.offerSnapshot?.professionalName) names.add(a.offerSnapshot.professionalName)
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b))
  }, [appointments])

  const units = useMemo(() => {
    const names = new Set<string>()
    for (const a of appointments) {
      if (a.unidade) names.add(a.unidade)
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b))
  }, [appointments])

  const filteredAppointments = useMemo(
    () => appointments.filter((a) => {
      if (filterProfessional && a.offerSnapshot?.professionalName !== filterProfessional) return false
      if (filterUnit && a.unidade !== filterUnit) return false
      return true
    }),
    [appointments, filterProfessional, filterUnit],
  )

  const byDate = useMemo(() => groupByDate(filteredAppointments), [filteredAppointments])

  function advance(delta: number): void {
    const next = new Date(cursor)
    if (viewMode === 'month') next.setMonth(cursor.getMonth() + delta)
    else if (viewMode === 'week') next.setDate(cursor.getDate() + delta * 7)
    else next.setDate(cursor.getDate() + delta)
    setCursor(next)
  }

  const periodLabel = useMemo(() => {
    if (viewMode === 'month') {
      return cursor.toLocaleDateString(locale, { month: 'long', year: 'numeric' })
    }
    if (viewMode === 'week') {
      const { from, to } = getWeekBounds(cursor)
      const f = parseISODate(from).toLocaleDateString(locale, { day: '2-digit', month: 'short' })
      const toStr = parseISODate(to).toLocaleDateString(locale, { day: '2-digit', month: 'short', year: 'numeric' })
      return `${f} – ${toStr}`
    }
    if (viewMode === 'day') {
      return cursor.toLocaleDateString(locale, { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })
    }
    return t('admin.dashboard.view_agenda')
  }, [viewMode, cursor, locale, t])

  const isCurrentPeriod = useMemo(() => toISODate(cursor) === todayIso, [cursor, todayIso])
  const showMiniCal = viewMode === 'week' || viewMode === 'day'

  function handleMiniCalSelect(iso: string): void {
    setSelectedDate(iso)
    setCursor(parseISODate(iso))
  }

  return (
    <Card>
      <CardHeader className="space-y-3">
        {/* Period label + view selector + navigation */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-sm font-medium capitalize truncate max-w-50">
            {periodLabel}
          </CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            {/* View selector */}
            <div className="flex overflow-hidden rounded-md border divide-x">
              {(['month', 'week', 'day', 'agenda'] as ViewMode[]).map((v) => {
                const Icon = VIEW_ICONS[v]
                return (
                  <Button
                    key={v}
                    variant="ghost"
                    size="sm"
                    aria-pressed={viewMode === v}
                    className={`rounded-none h-8 px-2 text-xs gap-1 ${viewMode === v ? 'bg-muted' : ''}`}
                    onClick={() => setViewMode(v)}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{t(`admin.dashboard.view_${v}`)}</span>
                  </Button>
                )
              })}
            </div>
            {/* Today + prev/next */}
            {viewMode !== 'agenda' && !isCurrentPeriod && (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 px-2 text-xs"
                onClick={() => { setCursor(new Date(today)); setSelectedDate(todayIso) }}
              >
                {t('admin.dashboard.today')}
              </Button>
            )}
            {viewMode !== 'agenda' && (
              <>
                <Button variant="outline" size="icon-sm" aria-label={t('admin.dashboard.prev_period')} onClick={() => advance(-1)}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="icon-sm" aria-label={t('admin.dashboard.next_period')} onClick={() => advance(1)}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </>
            )}
          </div>
        </div>

        {/* Filters — only shown when the loaded data has multiple professionals or units */}
        {(professionals.length > 1 || units.length > 1) && (
          <div className="flex flex-wrap gap-2">
            {professionals.length > 1 && (
              <Select
                value={filterProfessional || 'all'}
                onValueChange={(v) => setFilterProfessional(!v || v === 'all' ? '' : v)}
              >
                <SelectTrigger className="h-7 w-44 text-xs">
                  <SelectValue placeholder={t('admin.dashboard.all_professionals')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('admin.dashboard.all_professionals')}</SelectItem>
                  {professionals.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
            {units.length > 1 && (
              <Select
                value={filterUnit || 'all'}
                onValueChange={(v) => setFilterUnit(!v || v === 'all' ? '' : v)}
              >
                <SelectTrigger className="h-7 w-44 text-xs">
                  <SelectValue placeholder={t('admin.dashboard.all_units')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('admin.dashboard.all_units')}</SelectItem>
                  {units.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
          </div>
        )}
      </CardHeader>

      <CardContent>
        <div className={showMiniCal ? 'grid grid-cols-1 gap-4 lg:grid-cols-[1fr_160px]' : ''}>
          {/* Main view */}
          <div>
            {viewMode === 'month' && (
              <MonthView
                year={cursor.getFullYear()}
                month={cursor.getMonth()}
                byDate={byDate}
                selectedDate={selectedDate}
                todayIso={todayIso}
                locale={locale}
                loading={loading}
                onSelectDate={setSelectedDate}
                onSelectAppointment={setSelectedAppointment}
                onCreateSlot={onCreateAppointment}
              />
            )}
            {viewMode === 'week' && (
              <WeekView
                cursor={cursor}
                byDate={byDate}
                selectedDate={selectedDate}
                todayIso={todayIso}
                locale={locale}
                loading={loading}
                onSelectDate={(iso) => { setSelectedDate(iso); setCursor(parseISODate(iso)) }}
                onSelectAppointment={setSelectedAppointment}
                onCreateSlot={onCreateAppointment}
              />
            )}
            {viewMode === 'day' && (
              <DayView
                cursor={cursor}
                appointments={byDate.get(toISODate(cursor)) ?? []}
                locale={locale}
                loading={loading}
                onSelectAppointment={setSelectedAppointment}
                onCreateSlot={onCreateAppointment}
              />
            )}
            {viewMode === 'agenda' && (
              <AgendaView
                appointments={filteredAppointments}
                locale={locale}
                loading={loading}
                onSelectAppointment={setSelectedAppointment}
              />
            )}
          </div>

          {/* Mini-calendar shown for week/day views */}
          {showMiniCal && (
            <div className="hidden lg:block pt-1">
              <MiniCalendar
                cursor={cursor}
                selectedDate={selectedDate}
                todayIso={todayIso}
                byDate={byDate}
                locale={locale}
                onSelectDate={handleMiniCalSelect}
                onCursorChange={setCursor}
              />
            </div>
          )}
        </div>
      </CardContent>

      {selectedAppointment && (
        <AppointmentDetailDialog
          appointment={selectedAppointment}
          locale={locale}
          onClose={() => setSelectedAppointment(null)}
        />
      )}
    </Card>
  )
}

