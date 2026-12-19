import { useState, useEffect, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { CreditCard } from 'lucide-react'
import { Button } from '@components/ui/button'
import { Badge } from '@components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@components/ui/select'
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@components/ui/alert-dialog'
import { fetchPayments, settlePaymentBalance, type PaymentItem } from '@api/admin'

const PAYMENT_STATUS_COLOR: Record<string, string> = {
  pending: 'bg-yellow-100 text-yellow-800',
  paid: 'bg-green-100 text-green-800',
  failed: 'bg-red-100 text-red-800',
  expired: 'bg-gray-100 text-gray-500',
  cancelled: 'bg-gray-100 text-gray-500',
  refund_pending: 'bg-orange-100 text-orange-800',
  refunded: 'bg-blue-100 text-blue-800',
  refund_failed: 'bg-red-100 text-red-800',
}

function formatCents(cents: number, currency: string): string {
  return new Intl.NumberFormat('pt-PT', { style: 'currency', currency }).format(cents / 100)
}

function formatDate(iso: string | undefined, locale: string): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' })
}

function formatExpiration(
  expiresAt: string | null | undefined,
  status: string,
  locale: string,
  expiredLabel: string,
): string {
  if (!expiresAt) return '—'
  const date = new Date(expiresAt)
  if (Number.isNaN(date.getTime())) return '—'
  if (status === 'expired' || date.getTime() <= Date.now()) return expiredLabel
  return new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

interface Props {
  tenant: string
  locale: string
}

export function PaymentsTab({ tenant, locale }: Readonly<Props>): JSX.Element {
  const { t } = useTranslation()
  const [payments, setPayments] = useState<PaymentItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const limit = 20
  const [filterStatus, setFilterStatus] = useState('')
  const [loading, setLoading] = useState(false)
  const [actionMsg, setActionMsg] = useState('')
  const [settling, setSettling] = useState<string | null>(null)
  // TASK08-004: no settlingTarget state needed — p._id available in closure

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const result = await fetchPayments(tenant, {
        ...(filterStatus ? { status: filterStatus } : {}),
        page,
        limit,
      })
      setPayments(result.data)
      setTotal(result.total)
    } catch {
      setActionMsg(t('admin.payments.load_error', 'Erro ao carregar pagamentos.'))
    } finally {
      setLoading(false)
    }
  }, [tenant, filterStatus, page, t])

  useEffect(() => { void load() }, [load])

  async function handleSettle(id: string): Promise<void> {
    setSettling(id)
    try {
      await settlePaymentBalance(tenant, id)
      setActionMsg(t('admin.payments.settle_success', 'Saldo marcado como liquidado.'))
      // TASK08-008: auto-clear message after 4 seconds
      setTimeout(() => setActionMsg(''), 4000)
      void load()
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : t('admin.payments.settle_error', 'Erro ao liquidar saldo.'))
    } finally {
      setSettling(null)
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / limit))
  // TASK08-006: compute O(n) once before JSX, not inside the render loop
  const hasDeposit = payments.some(p => p.isDeposit)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-gray-700 flex items-center gap-2">
          <CreditCard className="h-4 w-4" />
          {t('admin.tabs.payments', 'Pagamentos')} — {total}
        </h2>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void load()}>
            {loading ? '…' : t('common.refresh', 'Actualizar')}
          </Button>
          <Select value={filterStatus} onValueChange={(v) => { setFilterStatus(v === 'all' ? '' : (v ?? '')); setPage(1) }}>
          <SelectTrigger className="w-44">
            <SelectValue placeholder={t('admin.payments.filter_placeholder', 'Todos os estados')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('admin.payments.filter_all', 'Todos')}</SelectItem>
            <SelectItem value="pending">{t('admin.payments.status_pending', 'Pendente')}</SelectItem>
            <SelectItem value="paid">{t('admin.payments.status_paid', 'Pago')}</SelectItem>
            <SelectItem value="failed">{t('admin.payments.status_failed', 'Falhado')}</SelectItem>
            <SelectItem value="expired">{t('admin.payments.status_expired', 'Expirado')}</SelectItem>
            <SelectItem value="cancelled">{t('admin.payments.status_cancelled', 'Cancelado')}</SelectItem>
            <SelectItem value="refund_pending">{t('admin.payments.status_refund_pending', 'Reembolso pendente')}</SelectItem>
            <SelectItem value="refunded">{t('admin.payments.status_refunded', 'Reembolsado')}</SelectItem>
            <SelectItem value="refund_failed">{t('admin.payments.status_refund_failed', 'Reembolso falhado')}</SelectItem>
          </SelectContent>
          </Select>
        </div>
      </div>

      {actionMsg && (
        <div className="text-sm px-4 py-2 rounded border bg-blue-50 border-blue-200 text-blue-700">
          {actionMsg}
        </div>
      )}

      {loading && <div className="text-sm text-gray-500 py-4">{t('common.loading', 'A carregar...')}</div>}

      {!loading && payments.length === 0 && (
        <div className="text-sm text-gray-400 py-8 text-center">{t('admin.payments.empty', 'Sem pagamentos registados.')}</div>
      )}

      {!loading && payments.length > 0 && (
        <div className="rounded-md border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('admin.payments.col_date', 'Data')}</TableHead>
                <TableHead>{t('admin.payments.col_consulta', 'Consulta')}</TableHead>
                <TableHead>{t('admin.payments.col_method', 'Método')}</TableHead>
                <TableHead>{t('admin.payments.col_amount', 'Valor')}</TableHead>
                <TableHead>{t('admin.payments.col_status', 'Estado')}</TableHead>
                <TableHead>{t('admin.payments.col_expiration', 'Expiração')}</TableHead>
                {/* deposit columns — only when any payment is a deposit */}
                {hasDeposit && (
                  <>
                    <TableHead>{t('admin.payments.col_balance', 'Saldo')}</TableHead>
                    <TableHead>{t('admin.payments.col_settled', 'Liquidado')}</TableHead>
                  </>
                )}
                <TableHead className="text-xs text-gray-400">{t('admin.payments.col_ref', 'Ref.')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {payments.map((p) => (
                <TableRow key={p._id}>
                  <TableCell className="text-xs">{formatDate(p.createdAt, locale)}</TableCell>
                  <TableCell className="text-xs">
                    {p.appointment?.paciente
                      ? <><span className="font-medium">{p.appointment.paciente}</span><br /><span className="text-gray-400">{p.appointment.date} · {p.appointment.time}</span></>
                      : <span className="text-gray-400">—</span>}
                  </TableCell>
                  <TableCell className="text-xs capitalize">{p.method?.replace('_', ' ') ?? p.provider ?? '—'}</TableCell>
                  <TableCell className="text-xs font-medium">{formatCents(p.amountCents, p.currency)}</TableCell>
                  <TableCell>
                    <div className="flex flex-col items-start gap-1">
                      <Badge className={`text-xs ${PAYMENT_STATUS_COLOR[p.status] ?? 'bg-gray-100 text-gray-500'}`}>
                        {p.status}
                      </Badge>
                      {p.humanFollowUpRequired && (
                        <>
                          <Badge variant="outline">
                            {t('admin.payments.human_follow_up', 'Acompanhamento humano')}
                          </Badge>
                          {p.humanFollowUpReason && (
                            <span className="text-xs text-muted-foreground">{p.humanFollowUpReason}</span>
                          )}
                        </>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-xs">
                    {formatExpiration(
                      p.expiresAt,
                      p.status,
                      locale,
                      t('admin.payments.status_expired', 'Expirado'),
                    )}
                  </TableCell>
                  {hasDeposit && (
                    <>
                      <TableCell className="text-xs">
                        {p.isDeposit && p.balanceDueCents != null
                          ? formatCents(p.balanceDueCents, p.currency)
                          : '—'}
                      </TableCell>
                      <TableCell className="text-xs">
                        {p.balancePaidAt ? formatDate(p.balancePaidAt, locale) : '—'}
                      </TableCell>
                    </>
                  )}
                  <TableCell className="text-xs font-mono text-gray-400" title={p.providerRef}>
                    {p.providerRef.slice(0, 8)}&hellip;{p.providerRef.slice(-4)}
                  </TableCell>
                  <TableCell>
                    {p.isDeposit && !p.balancePaidAt && p.status === 'paid' && (
                      <AlertDialog>
                        <AlertDialogTrigger
                          render={
                            <Button variant="outline" size="sm" disabled={settling === p._id}>
                              {t('admin.payments.settle_btn', 'Marcar como liquidado')}
                            </Button>
                          }
                        />
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>{t('admin.payments.settle_confirm_title', 'Confirmar liquidação')}</AlertDialogTitle>
                            <AlertDialogDescription>
                              {t('admin.payments.settle_confirm_desc', 'Confirma que o saldo em dívida foi pago presencialmente na clínica? Esta acção não pode ser revertida.')}
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogClose>{t('common.cancel', 'Cancelar')}</AlertDialogClose>
                            <AlertDialogClose
                              render={
                                <Button onClick={() => void handleSettle(p._id)}>
                                  {t('admin.payments.settle_confirm_action', 'Confirmar liquidação')}
                                </Button>
                              }
                            />
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-gray-500">
          <span>{`${(page - 1) * limit + 1}–${Math.min(page * limit, total)} / ${total}`}</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>
              {t('common.prev', '‹')}
            </Button>
            <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}>
              {t('common.next', '›')}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
