import { lazy, type LazyExoticComponent } from 'react'
import type { AnalyticsData } from '@api/admin'

export type DashboardWidgetSize = 'full' | 'half'

/**
 * Props recebidas por qualquer widget do dashboard. Cada widget lê apenas
 * o subconjunto de que precisa — não é obrigatório usar todos os campos.
 */
export interface DashboardWidgetProps {
  tenant: string
  locale: string
  analytics: AnalyticsData
  /** Optional: called when user clicks a calendar slot or "create" button. Pre-fills date/time in the AdminPage form. */
  onCreateAppointment?: (date: string, time?: string) => void
}

/**
 * Contrato de um widget do dashboard (ADR-010). Novas funcionalidades devem
 * registar-se aqui — nunca editar directamente o layout do DashboardTab.
 */
export interface DashboardWidget {
  id: string
  title: string
  size: DashboardWidgetSize
  component: LazyExoticComponent<(props: DashboardWidgetProps) => JSX.Element>
  /** Nome de feature-flag opcional em configs/<slug>/config.json para activação condicional futura. */
  requiredFeature?: string
}

/**
 * Registo por omissão dos widgets do dashboard, na ordem em que são
 * renderizados. Activação por tenant via `dashboard.widgets` em
 * configs/<slug>/config.json ainda não está ligada ao schema do servidor —
 * por agora todos os widgets abaixo são exibidos para todos os tenants.
 */
export const DASHBOARD_WIDGETS: DashboardWidget[] = [
  {
    id: 'appointments-calendar',
    title: 'Calendário de marcações',
    size: 'full',
    component: lazy(() => import('./AppointmentsCalendar')),
  },
]
