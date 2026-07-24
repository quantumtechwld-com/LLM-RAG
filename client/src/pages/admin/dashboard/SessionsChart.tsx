import { Area, AreaChart, CartesianGrid, XAxis } from 'recharts'
import { useTranslation } from 'react-i18next'
import { Card, CardContent, CardHeader, CardTitle } from '@components/ui/card'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@components/ui/chart'
import type { DashboardWidgetProps } from './dashboardWidgetRegistry'

/** Widget "Sessões de chat (7 dias)" — Recharts AreaChart lendo os tokens --chart-* do tema. */
export default function SessionsChart({ analytics }: Readonly<DashboardWidgetProps>): JSX.Element {
  const { t } = useTranslation()
  const chartConfig = {
    count: { label: t('admin.dashboard.sessions_label'), color: 'var(--chart-1)' },
  } satisfies ChartConfig

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">{t('admin.analytics.last_7_days')}</CardTitle>
      </CardHeader>
      <CardContent>
        <ChartContainer config={chartConfig} className="aspect-auto h-56 w-full">
          <AreaChart data={analytics.sessions.last7days} margin={{ left: 4, right: 4 }}>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="date"
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              tickFormatter={(value: string) => value.slice(5)}
            />
            <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
            <Area
              dataKey="count"
              type="monotone"
              fill="var(--color-count)"
              fillOpacity={0.25}
              stroke="var(--color-count)"
              strokeWidth={2}
            />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  )
}
