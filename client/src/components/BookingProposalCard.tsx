import { CalendarClock, UserRound } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@components/ui/badge'
import { Button } from '@components/ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@components/ui/card'
import { cn } from '@lib/utils'
import type { BookingProposal } from '@api/chat'

interface BookingProposalCardProps {
  proposal: BookingProposal
  locale: string
  busy: boolean
  expired: boolean
  error: string | null
  onConfirm: () => void
  onAlter: () => void
}

function formatProposalDate(date: string, locale: string): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return date
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(parsed)
}

export function BookingProposalCard({
  proposal,
  locale,
  busy,
  expired,
  error,
  onConfirm,
  onAlter,
}: Readonly<BookingProposalCardProps>): JSX.Element {
  const { t } = useTranslation()

  return (
    <Card
      role="region"
      aria-labelledby="booking-proposal-title"
      className="w-full max-w-[88%] border-primary/30 bg-card shadow-sm"
    >
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <CardTitle id="booking-proposal-title" className="text-base">
            {t('chat.booking_proposal_title')}
          </CardTitle>
          {expired && (
            <Badge variant="secondary" className="shrink-0">
              {t('chat.booking_proposal_expired')}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">{t('chat.booking_service')}</dt>
            <dd className="font-medium">{proposal.resumo.servico}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('chat.booking_professional')}</dt>
            <dd className="flex items-center gap-1.5 font-medium">
              <UserRound aria-hidden="true" className="size-4 text-muted-foreground" />
              {proposal.resumo.profissional}
            </dd>
          </div>
          {proposal.resumo.especialidade && (
            <div>
              <dt className="text-muted-foreground">Especialidade</dt>
              <dd className="font-medium">{proposal.resumo.especialidade}</dd>
            </div>
          )}
          {proposal.resumo.unidade && (
            <div>
              <dt className="text-muted-foreground">Unidade</dt>
              <dd className="font-medium">{proposal.resumo.unidade}</dd>
            </div>
          )}
          {proposal.resumo.morada && (
            <div className="sm:col-span-2">
              <dt className="text-muted-foreground">Morada</dt>
              <dd className="font-medium">{proposal.resumo.morada}</dd>
            </div>
          )}
          <div className="sm:col-span-2">
            <dt className="text-muted-foreground">{t('chat.booking_datetime')}</dt>
            <dd className="flex items-center gap-1.5 font-medium">
              <CalendarClock aria-hidden="true" className="size-4 text-muted-foreground" />
              <time dateTime={`${proposal.resumo.data}T${proposal.resumo.hora}`}>
                {formatProposalDate(proposal.resumo.data, locale)} · {proposal.resumo.hora}
              </time>
            </dd>
          </div>
        </dl>
        {proposal.expiresAt && !expired && (
          <p className="mt-3 text-xs text-muted-foreground">
            {t('chat.booking_proposal_expires', {
              time: new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(
                new Date(proposal.expiresAt),
              ),
            })}
          </p>
        )}
        {error && (
          <p className="mt-3 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
      </CardContent>
      <CardFooter className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onAlter}
        >
          {busy ? t('chat.booking_proposal_working') : t('chat.booking_proposal_alter')}
        </Button>
        <Button
          type="button"
          disabled={busy || expired}
          className={cn(expired && 'cursor-not-allowed')}
          onClick={onConfirm}
        >
          {busy ? t('chat.booking_proposal_working') : t('chat.booking_proposal_confirm')}
        </Button>
      </CardFooter>
    </Card>
  )
}
