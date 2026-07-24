import { AlertTriangle, CalendarCheck, CheckCircle2, MessageSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { KpiCard } from './KpiCard'
import type { DashboardWidgetProps } from './dashboardWidgetRegistry'

/** Widget "Indicadores" — reaproveita o mesmo cálculo já usado na tab Analytics. */
export default function KpiRow({ analytics }: Readonly<DashboardWidgetProps>): JSX.Element {
  const { t } = useTranslation()
  const apptTotal = Object.values(analytics.appointments).reduce((sum, v) => sum + v, 0)
  const attended = analytics.appointments['attended'] ?? 0
  const noShow = analytics.appointments['no_show'] ?? 0
  const attendanceRate = apptTotal > 0 ? Math.round((attended / apptTotal) * 100) : 0
  const noShowRate = apptTotal > 0 ? Math.round((noShow / apptTotal) * 100) : 0

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <KpiCard
        label={t('admin.analytics.total_sessions')}
        value={analytics.sessions.total}
        sub={t('admin.analytics.total_sessions_sub')}
        icon={MessageSquare}
      />
      <KpiCard
        label={t('admin.analytics.appointments')}
        value={apptTotal}
        sub={t('admin.analytics.appointments_sub')}
        icon={CalendarCheck}
      />
      <KpiCard
        label={t('admin.analytics.attendance_rate')}
        value={`${attendanceRate}%`}
        sub={t('admin.analytics.attendance_rate_sub', { count: attended })}
        icon={CheckCircle2}
      />
      <KpiCard
        label={t('admin.analytics.no_show_rate')}
        value={`${noShowRate}%`}
        sub={t('admin.analytics.no_show_rate_sub', { count: noShow })}
        icon={AlertTriangle}
      />
    </div>
  )
}
