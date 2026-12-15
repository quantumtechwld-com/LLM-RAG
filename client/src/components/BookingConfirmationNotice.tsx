import { useTranslation } from 'react-i18next'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@components/ui/card'
import { buttonVariants } from '@components/ui/button'
import { getSafeCheckoutHref } from '@lib/checkout'
import { cn } from '@lib/utils'
import type { BookingProposalConfirmation } from '@api/chat'

interface BookingConfirmationNoticeProps {
  tenant: string
  confirmation: BookingProposalConfirmation
}

export function BookingConfirmationNotice({
  tenant,
  confirmation,
}: Readonly<BookingConfirmationNoticeProps>): JSX.Element {
  const { t } = useTranslation()

  if (confirmation.status === 'active') {
    return (
      <Card role="status" className="mx-auto w-full max-w-[88%] border-primary/30 bg-primary/5">
        <CardHeader>
          <CardTitle className="text-sm">{t('chat.booking_confirmed')}</CardTitle>
        </CardHeader>
      </Card>
    )
  }

  const checkoutHref = getSafeCheckoutHref(confirmation.checkoutUrl, tenant)

  return (
    <Card role="status" className="mx-auto w-full max-w-[88%] border-primary/30 bg-primary/5">
      <CardHeader>
        <CardTitle className="text-sm">{t('chat.booking_pending_payment_title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {confirmation.instructions && <p>{confirmation.instructions}</p>}
        {confirmation.expiryMinutes && (
          <p className="text-muted-foreground">
            {t('chat.booking_payment_expiry', { minutes: confirmation.expiryMinutes })}
          </p>
        )}
        {!checkoutHref && (
          <p className="text-destructive" role="alert">
            {t('chat.booking_checkout_unavailable')}
          </p>
        )}
      </CardContent>
      {checkoutHref && (
        <CardFooter>
          <a href={checkoutHref} className={cn(buttonVariants(), 'no-underline')}>
            {t('chat.booking_start_checkout')}
          </a>
        </CardFooter>
      )}
    </Card>
  )
}
