import { useTranslation } from 'react-i18next'
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@components/ui/alert-dialog'
import { Badge } from '@components/ui/badge'
import type { Appointment } from '@api/admin'

const STATUS_BADGE: Record<string, string> = {
  active: 'bg-blue-100 text-blue-800 border-blue-200',
  attended: 'bg-green-100 text-green-800 border-green-200',
  no_show: 'bg-red-100 text-red-800 border-red-200',
  cancelled: 'bg-gray-100 text-gray-600 border-gray-200',
  pending_payment: 'bg-yellow-100 text-yellow-800 border-yellow-200',
}

function DetailRow({ label, value }: Readonly<{ label: string; value?: string }>): JSX.Element | null {
  if (!value) return null
  return (
    <div className="grid grid-cols-[120px_1fr] gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium">{value}</span>
    </div>
  )
}

interface AppointmentDetailDialogProps {
  appointment: Appointment | null
  locale: string
  onClose: () => void
}

export function AppointmentDetailDialog({
  appointment,
  locale,
  onClose,
}: Readonly<AppointmentDetailDialogProps>): JSX.Element {
  const { t } = useTranslation()

  const dateLabel = appointment
    ? new Date(`${appointment.date}T00:00:00`).toLocaleDateString(locale, {
        weekday: 'long',
        day: '2-digit',
        month: 'long',
        year: 'numeric',
      })
    : ''

  const statusLabel = appointment
    ? (({
        active: t('admin.appointments.status_active'),
        attended: t('admin.appointments.status_attended'),
        no_show: t('admin.appointments.status_no_show'),
        cancelled: t('admin.appointments.status_cancelled'),
        pending_payment: t('admin.appointments.status_pending_payment'),
      }) as Record<string, string>)[appointment.status] ?? appointment.status
    : ''

  return (
    <AlertDialog open={appointment !== null} onOpenChange={(open) => { if (!open) onClose() }}>
      <AlertDialogContent className="max-w-sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t('admin.dashboard.appointment_detail_title')}</AlertDialogTitle>
          {appointment && (
            <AlertDialogDescription>
              {dateLabel} — {appointment.time}
            </AlertDialogDescription>
          )}
        </AlertDialogHeader>

        {appointment && (
          <div className="space-y-4 py-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold">{appointment.paciente}</span>
              <Badge className={STATUS_BADGE[appointment.status] ?? ''}>{statusLabel}</Badge>
            </div>

            <div className="space-y-2">
              <DetailRow label={t('admin.dashboard.detail_phone')} value={appointment.telefone} />
              <DetailRow
                label={t('admin.appointments.col_unit')}
                value={appointment.offerSnapshot?.unitName ?? appointment.unidade}
              />
              <DetailRow
                label={t('admin.waitlist.col_specialty')}
                value={appointment.offerSnapshot?.specialtyName}
              />
              <DetailRow
                label={t('admin.appointments.col_professional')}
                value={appointment.offerSnapshot?.professionalName}
              />
              <DetailRow
                label={t('admin.dashboard.detail_service')}
                value={appointment.offerSnapshot?.serviceName}
              />
            </div>

            {appointment.noShowRisk && appointment.noShowRisk !== 'low' && (
              <div className="rounded-md border border-orange-200 bg-orange-50 px-3 py-2 text-xs text-orange-800">
                <span className="font-semibold">
                  {appointment.noShowRisk === 'high' ? t('admin.risk.high') : t('admin.risk.medium')}
                </span>
                {appointment.noShowFactors && appointment.noShowFactors.length > 0 && (
                  <ul className="ml-2 mt-1 space-y-0.5">
                    {appointment.noShowFactors.map((f, i) => (
                      // eslint-disable-next-line react/no-array-index-key -- factors are display-only strings
                      <li key={i}>· {f}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogClose>{t('common.close')}</AlertDialogClose>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
