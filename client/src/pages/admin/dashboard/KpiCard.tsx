import type { LucideIcon } from 'lucide-react'
import { Card, CardContent } from '@components/ui/card'

interface KpiCardProps {
  label: string
  value: string | number
  sub?: string
  icon: LucideIcon
}

export function KpiCard({ label, value, sub, icon: Icon }: Readonly<KpiCardProps>): JSX.Element {
  return (
    <Card>
      <CardContent className="flex items-start justify-between gap-3 p-5">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
          <p className="mt-1 text-2xl font-semibold text-foreground">{value}</p>
          {sub && <p className="mt-1 text-xs text-muted-foreground">{sub}</p>}
        </div>
        <div className="shrink-0 rounded-full bg-primary/10 p-2 text-primary">
          <Icon className="h-4 w-4" />
        </div>
      </CardContent>
    </Card>
  )
}
