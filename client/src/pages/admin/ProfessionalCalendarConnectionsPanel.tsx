import { useEffect, useState } from 'react'
import { CalendarDays, Link2, RefreshCw, Unlink } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  fetchCatalogProfessionals,
  fetchProfessionalCalendarConnections,
  fetchProfessionalCalendarConnection,
  revokeProfessionalCalendarConnection,
  setProfessionalCalendarAvailability,
  startProfessionalCalendarConnection,
  type CatalogProfessional,
  type ProfessionalCalendarConnection,
} from '@api/admin'
import { Alert, AlertDescription } from '@components/ui/alert'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@components/ui/alert-dialog'
import { Badge } from '@components/ui/badge'
import { Button } from '@components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@components/ui/table'
import { cn } from '@lib/utils'

type CallbackResult = 'connected' | 'error'

interface ProfessionalConnectionRow {
  professional: CatalogProfessional
  connection: ProfessionalCalendarConnection | null
  statusUnavailable: boolean
}

function getConnectionState(
  connection: ProfessionalCalendarConnection | null,
): 'connected' | 'disconnected' | 'revocation_pending' | 'reconnection_required' {
  if (!connection) return 'disconnected'
  if (connection.status) return connection.status
  return connection.connected ? 'connected' : 'disconnected'
}

interface ProfessionalCalendarConnectionsPanelProps {
  tenant: string
  callback?: Readonly<{ result: CallbackResult; version: number }>
}

export function ProfessionalCalendarConnectionsPanel({
  tenant,
  callback,
}: Readonly<ProfessionalCalendarConnectionsPanelProps>): JSX.Element {
  const { t } = useTranslation()
  const [rows, setRows] = useState<ProfessionalConnectionRow[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [actionError, setActionError] = useState(false)
  const [actingProfessionalId, setActingProfessionalId] = useState<string | null>(null)
  const [pendingRevoke, setPendingRevoke] = useState<CatalogProfessional | null>(null)
  const [refreshVersion, setRefreshVersion] = useState(0)

  useEffect(() => {
    let active = true

    async function loadConnections(): Promise<void> {
      setLoading(true)
      setLoadError(false)
      try {
        const professionals = await fetchCatalogProfessionals(tenant)
        let connections: Awaited<ReturnType<typeof fetchProfessionalCalendarConnections>>
        try {
          connections = await fetchProfessionalCalendarConnections(tenant)
        } catch {
          if (active) {
            setRows(
              professionals.map((professional) => ({
                professional,
                connection: null,
                statusUnavailable: true,
              })),
            )
          }
          return
        }
        const connectionsByProfessional = new Map(
          connections.map((connection) => [connection.professionalId, connection]),
        )
        const loadedRows = professionals.map((professional): ProfessionalConnectionRow => ({
          professional,
          connection: connectionsByProfessional.get(professional.id) ?? null,
          statusUnavailable: false,
        }))
        if (active) setRows(loadedRows)
      } catch {
        if (active) {
          setRows([])
          setLoadError(true)
        }
      } finally {
        if (active) setLoading(false)
      }
    }

    void loadConnections()
    return () => {
      active = false
    }
  }, [tenant, refreshVersion, callback?.version])

  async function connectProfessional(professional: CatalogProfessional): Promise<void> {
    setActingProfessionalId(professional.id)
    setActionError(false)
    try {
      const { authorizationUrl } = await startProfessionalCalendarConnection(tenant, professional.id)
      const destination = new URL(authorizationUrl)
      if (
        destination.protocol !== 'https:' ||
        destination.hostname !== 'accounts.google.com' ||
        destination.username ||
        destination.password
      ) {
        throw new Error('Invalid Google authorization URL')
      }
      window.location.assign(destination.toString())
    } catch {
      setActionError(true)
      setActingProfessionalId(null)
    }
  }

  async function revokeConnection(): Promise<void> {
    if (!pendingRevoke) return
    const professional = pendingRevoke
    setActingProfessionalId(professional.id)
    setActionError(false)
    try {
      await revokeProfessionalCalendarConnection(tenant, professional.id)
    } catch {
      setActionError(true)
      setActingProfessionalId(null)
      return
    }

    setPendingRevoke(null)
    try {
      const connection = await fetchProfessionalCalendarConnection(tenant, professional.id)
      setRows((current) =>
        current.map((row) =>
          row.professional.id === professional.id
            ? { ...row, connection, statusUnavailable: false }
            : row,
        ),
      )
    } catch {
      setRows((current) =>
        current.map((row) =>
          row.professional.id === professional.id
            ? { ...row, statusUnavailable: true }
            : row,
        ),
      )
    } finally {
      setActingProfessionalId(null)
    }
  }

  async function toggleAvailability(professional: CatalogProfessional, enabled: boolean): Promise<void> {
    setActingProfessionalId(professional.id)
    setActionError(false)
    try {
      await setProfessionalCalendarAvailability(tenant, professional.id, enabled)
      setRows((current) =>
        current.map((row) =>
          row.professional.id === professional.id && row.connection
            ? { ...row, connection: { ...row.connection, availabilityEnabled: enabled } }
            : row,
        ),
      )
    } catch {
      setActionError(true)
    } finally {
      setActingProfessionalId(null)
    }
  }

  const callbackMessage =
    callback?.result === 'connected'
      ? t('admin.knowledge.calendar_callback_success')
      : callback?.result === 'error'
        ? t('admin.knowledge.calendar_callback_error')
        : null

  return (
    <Card>
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <CalendarDays className="size-4" aria-hidden="true" />
              {t('admin.knowledge.calendar_title')}
            </CardTitle>
            <CardDescription>{t('admin.knowledge.calendar_description')}</CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            aria-label={t('admin.knowledge.calendar_refresh')}
            onClick={() => setRefreshVersion((version) => version + 1)}
          >
            <RefreshCw className={cn('size-4', loading && 'animate-spin')} aria-hidden="true" />
            <span className="sr-only">{t('admin.knowledge.calendar_refresh')}</span>
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
          {t('admin.knowledge.calendar_privacy_note')}
        </p>

        {callbackMessage && (
          <Alert variant={callback?.result === 'error' ? 'destructive' : 'default'} role="status">
            <AlertDescription>{callbackMessage}</AlertDescription>
          </Alert>
        )}

        {actionError && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{t('admin.knowledge.calendar_action_error')}</AlertDescription>
          </Alert>
        )}

        {loadError && (
          <Alert variant="destructive" role="alert">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{t('admin.knowledge.calendar_load_error')}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRefreshVersion((version) => version + 1)}
              >
                {t('admin.knowledge.calendar_try_again')}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {loading ? (
          <p className="py-5 text-center text-sm text-muted-foreground" role="status" aria-live="polite">
            {t('common.loading')}
          </p>
        ) : !loadError && rows.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            {t('admin.knowledge.calendar_empty')}
          </p>
        ) : !loadError ? (
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('admin.knowledge.offer_professional')}</TableHead>
                  <TableHead>{t('admin.knowledge.calendar_status')}</TableHead>
                  <TableHead>{t('admin.knowledge.calendar_google_account')}</TableHead>
                  <TableHead className="text-right">{t('admin.knowledge.offer_actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ professional, connection, statusUnavailable }) => {
                  const isActing = actingProfessionalId === professional.id
                  const connectionState = getConnectionState(connection)
                  const isConnected = connectionState === 'connected'
                  const revocationPending = connectionState === 'revocation_pending'
                  const reconnectionRequired = connectionState === 'reconnection_required'

                  return (
                    <TableRow key={professional.id} aria-busy={isActing}>
                      <TableCell className="font-medium">{professional.name}</TableCell>
                      <TableCell>
                        <Badge
                          variant="outline"
                          className={cn(
                            isConnected && 'border-green-600/30 bg-green-50 text-green-800',
                            !isConnected && !revocationPending && !reconnectionRequired && !statusUnavailable && 'text-muted-foreground',
                            revocationPending && 'border-amber-600/30 bg-amber-50 text-amber-900',
                            statusUnavailable && 'border-destructive/30 text-destructive',
                          )}
                        >
                          {statusUnavailable
                            ? t('admin.knowledge.calendar_status_unavailable')
                            : isConnected
                              ? t('admin.knowledge.calendar_connected')
                              : reconnectionRequired
                                ? t('admin.knowledge.calendar_reconnection_required')
                                : revocationPending
                                ? t('admin.knowledge.calendar_revocation_pending')
                                : t('admin.knowledge.calendar_disconnected')}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {statusUnavailable ? (
                          <span className="text-sm text-muted-foreground">
                            {t('admin.knowledge.calendar_status_retry_hint')}
                          </span>
                        ) : isConnected && connection?.email ? (
                          <span className="inline-flex flex-wrap items-center gap-2 text-sm">
                            <span>{connection.email}</span>
                            <Badge
                              variant="outline"
                              className={cn(
                                connection.emailVerified === true
                                  ? 'border-green-600/30 bg-green-50 text-green-800'
                                  : 'border-amber-600/30 bg-amber-50 text-amber-900',
                              )}
                            >
                              {connection.emailVerified === true
                                ? t('admin.knowledge.calendar_email_verified')
                                : t('admin.knowledge.calendar_email_unverified')}
                            </Badge>
                          </span>
                        ) : (
                          <span className="text-sm text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {isConnected ? (
                          <div className="flex flex-wrap justify-end gap-2">
                            <Button
                              type="button"
                              variant={connection?.availabilityEnabled === true ? 'default' : 'outline'}
                              size="sm"
                              disabled={isActing || statusUnavailable}
                              onClick={() => void toggleAvailability(professional, connection?.availabilityEnabled !== true)}
                            >
                              {connection?.availabilityEnabled === true
                                ? t('admin.knowledge.calendar_availability_disable')
                                : t('admin.knowledge.calendar_availability_enable')}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isActing || statusUnavailable}
                              onClick={() => setPendingRevoke(professional)}
                            >
                              <Unlink className="size-4" aria-hidden="true" />
                              {t('admin.knowledge.calendar_revoke')}
                            </Button>
                          </div>
                        ) : revocationPending ? (
                          <span className="text-sm text-muted-foreground">
                            {t('admin.knowledge.calendar_revocation_pending_help')}
                          </span>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            // A falha ao consultar o estado não deve impedir uma nova ligação.
                            // 404 é normal para um profissional ainda não ligado e a API
                            // normaliza-o para `connection: null`; outros erros ficam visíveis
                            // como "Estado indisponível", mas o OAuth continua recuperável.
                            disabled={isActing}
                            onClick={() => void connectProfessional(professional)}
                          >
                            {isActing ? (
                              <RefreshCw className="size-4 animate-spin" aria-hidden="true" />
                            ) : (
                              <Link2 className="size-4" aria-hidden="true" />
                            )}
                            {isActing
                              ? t('admin.knowledge.calendar_connecting')
                              : t('admin.knowledge.calendar_connect')}
                          </Button>
                        )}
                        {isActing && (
                          <span className="sr-only" role="status" aria-live="polite">
                            {t('admin.knowledge.calendar_working', { professional: professional.name })}
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        ) : null}
      </CardContent>

      <AlertDialog
        open={pendingRevoke !== null}
        onOpenChange={(open) => {
          if (!open && actingProfessionalId === null) setPendingRevoke(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('admin.knowledge.calendar_revoke_title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('admin.knowledge.calendar_revoke_description', {
                professional: pendingRevoke?.name ?? '',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pendingRevoke !== null && actingProfessionalId === pendingRevoke.id}
              onClick={() => setPendingRevoke(null)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={pendingRevoke === null || actingProfessionalId === pendingRevoke.id}
              onClick={() => void revokeConnection()}
            >
              <Unlink className="size-4" aria-hidden="true" />
              {t('admin.knowledge.calendar_confirm_revoke')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}
