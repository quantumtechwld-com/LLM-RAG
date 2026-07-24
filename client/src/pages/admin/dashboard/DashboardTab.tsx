import { Suspense } from 'react'
import { Skeleton } from '@components/ui/skeleton'
import { DASHBOARD_WIDGETS, type DashboardWidgetProps } from './dashboardWidgetRegistry'

/**
 * Aba "Dashboard" do painel admin (ADR-010). Renderiza os widgets registados
 * em dashboardWidgetRegistry.ts numa grid responsiva, com lazy-loading e
 * fallback de esqueleto por widget. Aditivo à aba "Analytics" existente —
 * não a substitui.
 */
export function DashboardTab(props: Readonly<DashboardWidgetProps>): JSX.Element {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {DASHBOARD_WIDGETS.map((widget) => {
        const Widget = widget.component
        return (
          <div key={widget.id} className={widget.size === 'full' ? 'lg:col-span-2' : ''}>
            <Suspense fallback={<Skeleton className="h-56 w-full rounded-lg" />}>
              <Widget {...props} />
            </Suspense>
          </div>
        )
      })}
    </div>
  )
}
