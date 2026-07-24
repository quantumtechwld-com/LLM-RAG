import { Pie, PieChart } from 'recharts'
import { useTranslation } from 'react-i18next'
import { Card, CardContent, CardHeader, CardTitle } from '@components/ui/card'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@components/ui/chart'
import type { DashboardWidgetProps } from './dashboardWidgetRegistry'

/** Widget "Marcações por estado" — Recharts PieChart (donut) com os tokens --chart-* do tema. */
export default function AppointmentsStatusChart({ analytics }: Readonly<DashboardWidgetProps>): JSX.Element {
  const { t } = useTranslation()
  const STATUS_LABEL: Record<string, string> = {
    active: t('admin.analytics.status_active'),
    attended: t('admin.analytics.status_attended'),
    no_show: t('admin.analytics.status_no_show'),
    cancelled: t('admin.analytics.status_cancelled'),
  }

  const chartConfig = {
    active: { label: STATUS_LABEL['active'], color: 'var(--chart-1)' },
    attended: { label: STATUS_LABEL['attended'], color: 'var(--chart-2)' },
    no_show: { label: STATUS_LABEL['no_show'], color: 'var(--chart-3)' },
    cancelled: { label: STATUS_LABEL['cancelled'], color: 'var(--chart-4)' },
  } satisfies ChartConfig

  const data = (['active', 'attended', 'no_show', 'cancelled'] as const)
    .map((status) => ({
      status,
      label: STATUS_LABEL[status],
      value: analytics.appointments[status] ?? 0,
      fill: `var(--color-${status})`,
    }))
    .filter((d) => d.value > 0)

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">{t('admin.analytics.by_status')}</CardTitle>
      </CardHeader>
      <CardContent>
        {data.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">{t('admin.dashboard.no_appointments_chart')}</p>
        ) : (
          <ChartContainer config={chartConfig} className="mx-auto aspect-square h-56">
            <PieChart>
              <ChartTooltip content={<ChartTooltipContent nameKey="status" hideLabel />} />
              <Pie data={data} dataKey="value" nameKey="status" innerRadius={50} strokeWidth={4} />
            </PieChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  )
}
