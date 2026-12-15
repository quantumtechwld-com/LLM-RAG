import { AlertCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@components/ui/badge'
import { cn } from '@lib/utils'

interface WaitlistHumanFollowUpIndicatorProps {
  required: boolean
}

export function WaitlistHumanFollowUpIndicator({
  required,
}: Readonly<WaitlistHumanFollowUpIndicatorProps>): JSX.Element {
  const { t } = useTranslation()

  if (!required) {
    return (
      <span
        aria-label={t('admin.waitlist.human_follow_up_not_required')}
        className="text-muted-foreground"
      >
        —
      </span>
    )
  }

  return (
    <Badge
      variant="outline"
      className={cn('border-amber-500 bg-amber-50 text-amber-950')}
    >
      <AlertCircle aria-hidden="true" />
      {t('admin.waitlist.human_follow_up_required')}
    </Badge>
  )
}
