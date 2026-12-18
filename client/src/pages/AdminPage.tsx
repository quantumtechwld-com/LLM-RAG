import { useState, useEffect, useCallback, useMemo } from 'react'
import { useLocation, useNavigate, useParams, Navigate } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { ThumbsUp, ThumbsDown, Info, LayoutDashboard, CalendarClock, ListOrdered, BarChart3, MessageSquare, BookOpen, Users, UserCog, History, CalendarOff, CreditCard, Check, X, Ban, Plus, Pencil, LogOut, ExternalLink, type LucideIcon } from 'lucide-react'
import { cn } from '@lib/utils'
import { Button } from '@components/ui/button'
import { Badge } from '@components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@components/ui/select'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@components/ui/card'
import { Input } from '@components/ui/input'
import {
  SidebarProvider,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
} from '@components/ui/sidebar'
import { useTenantLocale } from '@hooks/useTenantLocale'
import { AppFooter } from '@components/AppFooter'
import { LanguageSwitcher } from '@components/LanguageSwitcher'
import { DashboardTab } from '@pages/admin/dashboard/DashboardTab'
import { CatalogOffersPanel } from '@pages/admin/CatalogOffersPanel'
import { ProfessionalCalendarConnectionsPanel } from '@pages/admin/ProfessionalCalendarConnectionsPanel'
import { WaitlistHumanFollowUpIndicator } from '@pages/admin/WaitlistHumanFollowUpIndicator'
import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@components/ui/alert-dialog'
import { Alert, AlertDescription } from '@components/ui/alert'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@components/ui/tooltip'
import { requestAdminOtp, verifyAdminOtp, storeToken, clearToken, hasToken, getStoredAdminRole, storeRefreshToken, revokeAdminSession } from '@api/auth'
import { ADMIN_SESSION_EXPIRED_EVENT } from '@api/http'
import {
  fetchAppointments,
  fetchWaitlist,
  cancelWaitlistEntry,
  notifyWaitlistEntry,
  patchAppointmentStatus,
  fetchAnalytics,
  fetchFeedback,
  markFeedbackGap,
  fetchPriceTable,
  savePriceTable,
  fetchCatalogSpecialties,
  setCatalogSpecialtyActive,
  fetchDocDrafts,
  uploadDoc,
  approveDoc,
  rejectDoc,
  previewDoc,
  fetchActiveSources,
  fetchSourceContent,
  fetchDraftContent,
  type Appointment,
  type AppointmentStatus,
  type WaitlistEntry,
  type AnalyticsData,
  type FeedbackItem,
  type PriceRow,
  type CatalogSpecialty,
  type DocDraft,
  type ActiveSource,
  type PreviewChunk,
  fetchPatients,
  deletePatientGdpr,
  type PatientProfile,
  fetchUsers,
  createAdminUser,
  updateAdminUser,
  deleteAdminUser,
  type AdminUser,
  type AdminUserRole,
  fetchAuditLog,
  type AuditLogEntry,
  type AuditAction,
  fetchCatalogProfessionals,
  fetchAbsences,
  createAbsence,
  deleteAbsence,
  type CatalogProfessional,
  type ProfessionalAbsence,
  fetchAppointmentOffers,
  fetchAvailableSlots,
  createAppointmentManual,
  rescheduleAppointmentManual,
  type AppointmentOffer,
} from '@api/admin'
import { PaymentsTab } from './PaymentsTab'
import { ConversationsTab } from './admin/ConversationsTab'
import { lazy, Suspense } from 'react'
const AiInsights = lazy(() => import('./admin/dashboard/AiInsights'))

interface PriceRowWithId {
  _rowId: string
  especialidade: string
  particular: string
  adse?: string
  seguro?: string
  notas?: string
}

let _rowIdCounter = 0
function nextRowId(): string {
  return String(++_rowIdCounter)
}

const STATUS_COLOR: Record<string, string> = {
  active: 'bg-blue-100 text-blue-800',
  attended: 'bg-green-100 text-green-800',
  no_show: 'bg-red-100 text-red-800',
  cancelled: 'bg-gray-100 text-gray-500',
  // GAP-11: badge for appointments awaiting payment
  pending_payment: 'bg-yellow-100 text-yellow-800',
}

const WAITLIST_COLOR: Record<string, string> = {
  waiting: 'bg-yellow-100 text-yellow-800',
  notified: 'bg-blue-100 text-blue-800',
  booked: 'bg-green-100 text-green-800',
  cancelled: 'bg-gray-100 text-gray-500',
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

function formatUnitName(name?: string): string | undefined {
  if (!name) return undefined
  const withoutAddress = name.replace(/\s*\(.*$/, '').trim()
  // Convenção de nomenclatura "Nome da Unidade — Cidade": mostrar apenas a cidade.
  // Se o tenant não seguir esta convenção (sem "—"), mostra o nome completo sem endereço.
  const dashIndex = withoutAddress.lastIndexOf('—')
  if (dashIndex === -1) return withoutAddress
  return withoutAddress.slice(dashIndex + 1).trim()
}

export default function AdminPage(): JSX.Element {
  const { tenant } = useParams<{ tenant: string }>()
  if (!tenant) return <Navigate to="/" replace />
  return <AdminGate tenant={tenant} />
}

function AdminGate({ tenant }: Readonly<{ tenant: string }>): JSX.Element {
  const [loggedIn, setLoggedIn] = useState(() => hasToken(tenant, 'admin'))
  const [sessionExpired, setSessionExpired] = useState(false)

  useEffect(() => {
    function handleSessionExpired(e: Event): void {
      const detail = (e as CustomEvent<{ tenant: string }>).detail
      if (detail?.tenant !== tenant) return
      setSessionExpired(true)
      setLoggedIn(false)
    }
    window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, handleSessionExpired)
    return () => window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, handleSessionExpired)
  }, [tenant])

  if (!loggedIn) {
    return (
      <AdminLogin
        tenant={tenant}
        sessionExpired={sessionExpired}
        onLogin={() => {
          setSessionExpired(false)
          setLoggedIn(true)
        }}
      />
    )
  }
  return (
    <Admin
      tenant={tenant}
      onLogout={() => {
        // Revogação do refresh token é best-effort (rede pode falhar) — o estado local
        // é sempre limpo de imediato, sem esperar pela resposta do servidor.
        void revokeAdminSession(tenant)
        clearToken(tenant, 'admin')
        setLoggedIn(false)
      }}
    />
  )
}

// Logo default (white-label): usado quando o tenant não tem `ui.logo` configurado, ou quando
// o logo configurado falha a carregar (ex.: caminho inexistente em configs/<slug>/config.json).
const DEFAULT_ADMIN_LOGO = '/logos/logo-dark-square@200x200.png'

function AdminLogin({
  tenant,
  sessionExpired = false,
  onLogin,
}: Readonly<{ tenant: string; sessionExpired?: boolean; onLogin: () => void }>): JSX.Element {
  const { t } = useTranslation()
  const { config } = useTenantLocale(tenant)
  const [logoFailed, setLogoFailed] = useState(false)
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [resendCooldown, setResendCooldown] = useState(0)

  const logoSrc = !logoFailed && config?.ui.logo ? config.ui.logo : DEFAULT_ADMIN_LOGO

  const RESEND_COOLDOWN_SECONDS = 60

  // Contador simples de 1s enquanto houver cooldown activo — evita reenvios repetidos
  // e dá feedback claro de quando o botão volta a ficar disponível.
  useEffect(() => {
    if (resendCooldown <= 0) return
    const timer = setInterval(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [resendCooldown])

  async function handleRequestCode(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (!email.includes('@')) {
      setError(t('admin.login.invalid_email'))
      return
    }
    setLoading(true)
    setError(null)
    setInfo(null)
    try {
      await requestAdminOtp(tenant, email)
      setInfo(t('admin.login.otp_sent'))
      setStep('code')
      setResendCooldown(RESEND_COOLDOWN_SECONDS)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('admin.login.otp_error'))
    } finally {
      setLoading(false)
    }
  }

  async function handleResendCode(): Promise<void> {
    if (resendCooldown > 0 || loading) return
    setLoading(true)
    setError(null)
    setInfo(null)
    try {
      await requestAdminOtp(tenant, email)
      setInfo(t('admin.login.otp_sent'))
      setResendCooldown(RESEND_COOLDOWN_SECONDS)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('admin.login.otp_error'))
    } finally {
      setLoading(false)
    }
  }

  async function handleVerifyCode(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (!code) return
    setLoading(true)
    setError(null)
    try {
      const { accessToken, refreshToken } = await verifyAdminOtp(tenant, email, code)
      storeToken(tenant, accessToken, 'admin')
      storeRefreshToken(tenant, refreshToken)
      onLogin()
    } catch {
      setError(t('admin.login.invalid_credentials'))
    } finally {
      setLoading(false)
    }
  }

  function handleChangeEmail(): void {
    setStep('email')
    setCode('')
    setError(null)
    setInfo(null)
    setResendCooldown(0)
  }

  return (
    <div className="relative min-h-screen bg-gray-50 flex flex-col items-center justify-center gap-6 p-4">
      <div className="absolute top-4 right-4">
        <LanguageSwitcher />
      </div>
      <img
        src={logoSrc}
        alt={config?.ui.displayName ?? t('admin.login.title')}
        className="h-36 w-36 object-contain"
        onError={() => setLogoFailed(true)}
      />
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>{t('admin.login.title')}</CardTitle>
          <CardDescription>{t('admin.login.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          {sessionExpired && (
            <Alert className="mb-4">
              <AlertDescription>{t('admin.login.session_expired')}</AlertDescription>
            </Alert>
          )}
          {info && (
            <Alert className="mb-4">
              <AlertDescription>{info}</AlertDescription>
            </Alert>
          )}

          {step === 'email' && (
            <form onSubmit={(e) => void handleRequestCode(e)} className="space-y-4">
              <div>
                <label htmlFor="admin-email" className="block text-sm font-medium text-gray-700 mb-1">{t('admin.login.email_label')}</label>
                <Input
                  id="admin-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t('admin.login.email_placeholder')}
                  autoFocus
                  autoComplete="email"
                />
              </div>
              {error && <p className="text-sm text-red-600">{error}</p>}
              <Button type="submit" disabled={loading || !email} className="w-full">
                {loading ? t('admin.login.requesting') : t('admin.login.request_code')}
              </Button>
            </form>
          )}

          {step === 'code' && (
            <form onSubmit={(e) => void handleVerifyCode(e)} className="space-y-4">
              <div>
                <label htmlFor="admin-code" className="block text-sm font-medium text-gray-700 mb-1">{t('admin.login.code_label')}</label>
                <Input
                  id="admin-code"
                  type="text"
                  inputMode="numeric"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder={t('admin.login.code_placeholder')}
                  autoFocus
                  autoComplete="one-time-code"
                />
              </div>
              {error && <p className="text-sm text-red-600">{error}</p>}
              <Button type="submit" disabled={loading || !code} className="w-full">
                {loading ? t('admin.login.verifying') : t('admin.login.verify_code')}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={loading || resendCooldown > 0}
                onClick={() => void handleResendCode()}
              >
                {resendCooldown > 0 ? t('admin.login.resend_code_in', { seconds: resendCooldown }) : t('admin.login.resend_code')}
              </Button>
              <Button type="button" variant="ghost" className="w-full" onClick={handleChangeEmail}>
                {t('admin.login.change_email')}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  )
}


function StatusBadge({ status }: Readonly<{ status: string }>): JSX.Element {
  const { t } = useTranslation()
  const label = ({ active: t('admin.appointments.status_active'), attended: t('admin.appointments.status_attended'), no_show: t('admin.appointments.status_no_show'), cancelled: t('admin.appointments.status_cancelled'), pending_payment: t('admin.appointments.status_pending_payment') } as Record<string, string>)[status] ?? status
  return (
    <Badge className={STATUS_COLOR[status] ?? 'bg-gray-100 text-gray-500'}>
      {label}
    </Badge>
  )
}

function WaitlistBadge({ status }: Readonly<{ status: string }>): JSX.Element {
  const { t } = useTranslation()
  const label = ({ waiting: t('admin.waitlist.status_waiting'), notified: t('admin.waitlist.status_notified'), booked: t('admin.waitlist.status_booked'), cancelled: t('admin.waitlist.status_cancelled') } as Record<string, string>)[status] ?? status
  return (
    <Badge className={WAITLIST_COLOR[status] ?? 'bg-gray-100 text-gray-500'}>
      {label}
    </Badge>
  )
}
const NORISK_COLOR: Record<string, string> = {
  high: 'bg-red-100 text-red-800',
  medium: 'bg-orange-100 text-orange-800',
}

function scoreColor(score: number): string {
  if (score >= 0.7) return 'bg-green-100 text-green-700'
  if (score >= 0.4) return 'bg-yellow-100 text-yellow-700'
  return 'bg-gray-100 text-gray-500'
}

function NoShowBadge({ risk, factors }: Readonly<{ risk?: string; factors?: string[] }>): JSX.Element | null {
  const { t } = useTranslation()
  if (risk !== 'high' && risk !== 'medium') return null
  const tooltip = factors && factors.length > 0 ? factors.join(' | ') : undefined
  const riskLabel = risk === 'high' ? t('admin.risk.high') : t('admin.risk.medium')
  const badge = (
    <Badge className={cn('cursor-default', NORISK_COLOR[risk])}>
      {riskLabel}
    </Badge>
  )
  if (!tooltip) return badge
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger>{badge}</TooltipTrigger>
        <TooltipContent><p className="text-xs">{tooltip}</p></TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

type AdminTab = 'dashboard' | 'appointments' | 'conversations' | 'waitlist' | 'analytics' | 'feedback' | 'knowledge' | 'patients' | 'users' | 'audit' | 'absences' | 'payments'

const SUPER_ADMIN_ONLY_TABS: ReadonlySet<AdminTab> = new Set<AdminTab>(['users', 'audit'])

// Dentro da tab "Base de Conhecimento": rascunhos pendentes de revisão e fontes já
// publicadas expõem o conteúdo integral dos documentos RAG (incluindo conteúdo ainda não
// aprovado) — restringido a super_admin. Tabela de Preços e Catálogo continuam acessíveis
// a knowledge_manager.
const SUPER_ADMIN_ONLY_KNOWLEDGE_SUBS: ReadonlySet<'prices' | 'docs' | 'sources' | 'catalog'> = new Set(['docs', 'sources'])

const AUDIT_ACTIONS: ReadonlyArray<AuditAction> = [
  'upload',
  'approve',
  'reject',
  'appointment_attended',
  'return_grant_created',
  'return_grant_consumed',
  'catalog_update',
  'user_created',
  'user_updated',
  'user_deleted',
  'gdpr_delete',
  'professional_absence_created',
  'professional_absence_deleted',
  'waitlist_entry_cancelled',
  'waitlist_entry_notified',
]


const ADMIN_NAV_ITEMS: ReadonlyArray<{ key: AdminTab; icon: LucideIcon }> = [
  { key: 'dashboard', icon: LayoutDashboard },
  { key: 'appointments', icon: CalendarClock },
  { key: 'conversations', icon: MessageSquare },
  { key: 'waitlist', icon: ListOrdered },
  { key: 'analytics', icon: BarChart3 },
  { key: 'feedback', icon: MessageSquare },
  { key: 'knowledge', icon: BookOpen },
  { key: 'patients', icon: Users },
  { key: 'absences', icon: CalendarOff },
  { key: 'payments', icon: CreditCard },
  { key: 'users', icon: UserCog },
  { key: 'audit', icon: History },
]

function Admin({ tenant, onLogout }: Readonly<{ tenant: string; onLogout: () => void }>): JSX.Element {
  const { t } = useTranslation()
  const { locale } = useTenantLocale(tenant)
  const location = useLocation()
  const navigate = useNavigate()
  const isSuperAdmin = useMemo(() => getStoredAdminRole(tenant) === 'super_admin', [tenant])
  const canManageCatalog = useMemo(() => {
    const role = getStoredAdminRole(tenant)
    return role === 'knowledge_manager' || role === 'super_admin'
  }, [tenant])
  const navItems = useMemo(
    () => ADMIN_NAV_ITEMS.filter((item) => !SUPER_ADMIN_ONLY_TABS.has(item.key) || isSuperAdmin),
    [isSuperAdmin],
  )
  const [tab, setTab] = useState<AdminTab>('dashboard')
  const [paymentsKey, setPaymentsKey] = useState(0)
  const [dateFrom, setDateFrom] = useState<string>(today())
  const [dateTo, setDateTo] = useState<string>('')
  const [filterStatus, setFilterStatus] = useState<string>('')
  const [appointments, setAppointments] = useState<Appointment[]>([])
  const [apptPage, setApptPage] = useState(1)
  const [apptLimit] = useState(20)
  const [apptTotal, setApptTotal] = useState(0)
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([])
  const [waitlistPage, setWaitlistPage] = useState(1)
  const [waitlistLimit] = useState(20)
  const [waitlistTotal, setWaitlistTotal] = useState(0)
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null)
  const [feedbackItems, setFeedbackItems] = useState<FeedbackItem[]>([])
  const [feedbackPage, setFeedbackPage] = useState(1)
  const [feedbackLimit] = useState(20)
  const [feedbackTotal, setFeedbackTotal] = useState(0)
  const [onlyGaps, setOnlyGaps] = useState(false)
  const [priceRows, setPriceRows] = useState<PriceRowWithId[]>([])
  const [priceSaving, setPriceSaving] = useState(false)
  const [priceSaved, setPriceSaved] = useState(false)
  const [knowledgeSub, setKnowledgeSub] = useState<'prices' | 'docs' | 'sources' | 'catalog'>('prices')
  const [calendarCallback, setCalendarCallback] = useState<{
    result: 'connected' | 'error'
    version: number
  } | null>(null)
  const [catalogSpecialties, setCatalogSpecialties] = useState<CatalogSpecialty[]>([])
  const [catalogUpdating, setCatalogUpdating] = useState<string | null>(null)
  const [docDrafts, setDocDrafts] = useState<DocDraft[]>([])
  const [docDraftsPage, setDocDraftsPage] = useState(1)
  const [docDraftsLimit] = useState(20)
  const [docDraftsTotal, setDocDraftsTotal] = useState(0)
  const [draftFullContent, setDraftFullContent] = useState<Record<string, { text: string; loading: boolean; open: boolean }>>({})
  const [activeSources, setActiveSources] = useState<ActiveSource[]>([])
  const [sourcesPage, setSourcesPage] = useState(1)
  const [sourcesLimit] = useState(20)
  const [sourcesTotal, setSourcesTotal] = useState(0)
  const [replaceTarget, setReplaceTarget] = useState<ActiveSource | null>(null)
  const [replaceContent, setReplaceContent] = useState('')
  const [replaceLoadingContent, setReplaceLoadingContent] = useState(false)
  const [replaceUploading, setReplaceUploading] = useState(false)
  const [replaceMsg, setReplaceMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [docTitle, setDocTitle] = useState('')
  const [docContent, setDocContent] = useState('')
  const [docUploading, setDocUploading] = useState(false)
  const [docUploadMsg, setDocUploadMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [docActing, setDocActing] = useState<string | null>(null)
  const [docApproveMsg, setDocApproveMsg] = useState<string | null>(null)
  const [docPreview, setDocPreview] = useState<Record<string, { query: string; results: PreviewChunk[]; loading: boolean }>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [updating, setUpdating] = useState<string | null>(null)
  const [patients, setPatients] = useState<PatientProfile[]>([])
  const [patientsPage, setPatientsPage] = useState(1)
  const [patientsLimit] = useState(20)
  const [patientsTotal, setPatientsTotal] = useState(0)
  const [patientDeleting, setPatientDeleting] = useState<string | null>(null)
  const [patientDeleteMsg, setPatientDeleteMsg] = useState<string | null>(null)
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([])
  const [usersPage, setUsersPage] = useState(1)
  const [usersLimit] = useState(20)
  const [usersTotal, setUsersTotal] = useState(0)
  const [userActing, setUserActing] = useState<string | null>(null)
  const [userActionMsg, setUserActionMsg] = useState<string | null>(null)
  const [newUserName, setNewUserName] = useState('')
  const [newUserEmail, setNewUserEmail] = useState('')
  const [newUserRole, setNewUserRole] = useState<AdminUserRole>('knowledge_manager')
  const [creatingUser, setCreatingUser] = useState(false)
  const [editingUser, setEditingUser] = useState<AdminUser | null>(null)
  const [editUserName, setEditUserName] = useState('')
  const [editUserSubmitting, setEditUserSubmitting] = useState(false)
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([])
  const [auditTotal, setAuditTotal] = useState(0)
  const [auditPage, setAuditPage] = useState(1)
  const [auditLimit] = useState(20)
  const [auditFilterAction, setAuditFilterAction] = useState<AuditAction | ''>('')
  const [auditFilterActor, setAuditFilterActor] = useState('')
  const [auditFilterDateFrom, setAuditFilterDateFrom] = useState('')
  const [auditFilterDateTo, setAuditFilterDateTo] = useState('')
  const [absences, setAbsences] = useState<ProfessionalAbsence[]>([])
  const [absencesPage, setAbsencesPage] = useState(1)
  const [absencesLimit] = useState(20)
  const [absencesTotal, setAbsencesTotal] = useState(0)
  const [catalogProfessionals, setCatalogProfessionals] = useState<CatalogProfessional[]>([])
  const [newAbsenceProfessionalId, setNewAbsenceProfessionalId] = useState('')
  const [newAbsenceDateFrom, setNewAbsenceDateFrom] = useState('')
  const [newAbsenceDateTo, setNewAbsenceDateTo] = useState('')
  const [newAbsenceReason, setNewAbsenceReason] = useState('')
  const [creatingAbsence, setCreatingAbsence] = useState(false)
  const [absenceActionMsg, setAbsenceActionMsg] = useState<string | null>(null)
  const [absenceDeleting, setAbsenceDeleting] = useState<string | null>(null)

  // F3 — CRUD manual de consultas
  const [appointmentOffers, setAppointmentOffers] = useState<AppointmentOffer[]>([])
  const [newApptDialogOpen, setNewApptDialogOpen] = useState(false)
  const [newApptOfferId, setNewApptOfferId] = useState('')
  const [newApptPaciente, setNewApptPaciente] = useState('')
  const [newApptTelefone, setNewApptTelefone] = useState('')
  const [newApptData, setNewApptData] = useState('')
  const [newApptHora, setNewApptHora] = useState('')
  const [newApptNotify, setNewApptNotify] = useState(true)
  const [newApptAvailableSlots, setNewApptAvailableSlots] = useState<string[]>([])
  const [newApptSlotsLoading, setNewApptSlotsLoading] = useState(false)
  const [creatingAppointment, setCreatingAppointment] = useState(false)
  const [appointmentActionMsg, setAppointmentActionMsg] = useState<string | null>(null)
  const [reschedulingAppointment, setReschedulingAppointment] = useState<Appointment | null>(null)
  const [reschedData, setReschedData] = useState('')
  const [reschedHora, setReschedHora] = useState('')
  const [reschedProfessionalId, setReschedProfessionalId] = useState('')
  const [reschedNotify, setReschedNotify] = useState(true)
  const [reschedAvailableSlots, setReschedAvailableSlots] = useState<string[]>([])
  const [reschedSlotsLoading, setReschedSlotsLoading] = useState(false)
  const [reschedSubmitting, setReschedSubmitting] = useState(false)
  const [cancellingAppointment, setCancellingAppointment] = useState<Appointment | null>(null)
  const [cancelNotify, setCancelNotify] = useState(true)
  const [cancelSubmitting, setCancelSubmitting] = useState(false)
  const [futureAttendedTarget, setFutureAttendedTarget] = useState<Appointment | null>(null)

  // Acções manuais do Admin sobre a fila de espera
  const [waitlistActing, setWaitlistActing] = useState<string | null>(null)
  const [waitlistActionMsg, setWaitlistActionMsg] = useState<string | null>(null)
  const [notifyingEntry, setNotifyingEntry] = useState<WaitlistEntry | null>(null)
  const [notifyData, setNotifyData] = useState('')
  const [notifyHora, setNotifyHora] = useState('')
  const [notifySubmitting, setNotifySubmitting] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (!params.has('googleCalendar')) return

    const result = params.get('googleCalendar')
    navigate(
      {
        pathname: location.pathname,
        search: '',
        hash: '',
      },
      { replace: true },
    )

    if (result === 'connected' || result === 'error') {
      setTab('knowledge')
      setKnowledgeSub('catalog')
      setCalendarCallback((current) => ({
        result,
        version: (current?.version ?? 0) + 1,
      }))
    }
  }, [location.hash, location.pathname, location.search, navigate])

  const loadAppointments = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [data, offers] = await Promise.all([
        fetchAppointments(tenant, {
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          status: filterStatus || undefined,
        }, { page: apptPage, limit: apptLimit }),
        fetchAppointmentOffers(tenant),
      ])
      setAppointments(data.appointments)
      setApptTotal(data.total)
      setAppointmentOffers(offers)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [tenant, dateFrom, dateTo, filterStatus, apptPage, apptLimit])

  const loadWaitlist = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await fetchWaitlist(tenant, { page: waitlistPage, limit: waitlistLimit })
      setWaitlist(data.entries)
      setWaitlistTotal(data.total)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [tenant, waitlistPage, waitlistLimit])

  const loadAnalytics = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setAnalytics(await fetchAnalytics(tenant))
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [tenant])

  const loadFeedback = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await fetchFeedback(tenant, { onlyGaps }, { page: feedbackPage, limit: feedbackLimit })
      setFeedbackItems(data.items)
      setFeedbackTotal(data.total)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [tenant, onlyGaps, feedbackPage, feedbackLimit])

  const loadKnowledge = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setPriceRows((await fetchPriceTable(tenant)).map((r) => ({ ...r, _rowId: nextRowId() })))
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [tenant])

  const loadDocs = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await fetchDocDrafts(tenant, { page: docDraftsPage, limit: docDraftsLimit })
      setDocDrafts(data.drafts)
      setDocDraftsTotal(data.total)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [tenant, docDraftsPage, docDraftsLimit])

  const loadSources = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await fetchActiveSources(tenant, { page: sourcesPage, limit: sourcesLimit })
      setActiveSources(data.sources)
      setSourcesTotal(data.total)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [tenant, sourcesPage, sourcesLimit])

  const loadCatalog = useCallback(async () => {
    if (!canManageCatalog) return
    setLoading(true)
    setError(null)
    try {
      setCatalogSpecialties(await fetchCatalogSpecialties(tenant))
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [tenant, canManageCatalog])

  const loadAuditLog = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await fetchAuditLog(
        tenant,
        {
          action: auditFilterAction || undefined,
          actor: auditFilterActor || undefined,
          dateFrom: auditFilterDateFrom || undefined,
          dateTo: auditFilterDateTo || undefined,
        },
        { page: auditPage, limit: auditLimit },
      )
      setAuditEntries(data.entries)
      setAuditTotal(data.total)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [tenant, auditFilterAction, auditFilterActor, auditFilterDateFrom, auditFilterDateTo, auditPage, auditLimit])

  const loadAbsences = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [absenceData, professionals] = await Promise.all([
        fetchAbsences(tenant, { page: absencesPage, limit: absencesLimit }),
        fetchCatalogProfessionals(tenant),
      ])
      setAbsences(absenceData.absences)
      setAbsencesTotal(absenceData.total)
      setCatalogProfessionals(professionals)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [tenant, absencesPage, absencesLimit])

  useEffect(() => {
    if (tab === 'dashboard') {
      void loadAnalytics()
    } else if (tab === 'appointments') {
      void loadAppointments()
    } else if (tab === 'conversations') {
      setLoading(false)
    } else if (tab === 'waitlist') {
      void loadWaitlist()
    } else if (tab === 'analytics') {
      void loadAnalytics()
    } else if (tab === 'feedback') {
      void loadFeedback()
    } else if (tab === 'patients') {
      setLoading(true)
      fetchPatients(tenant, { page: patientsPage, limit: patientsLimit })
        .then((data) => { setPatients(data.profiles); setPatientsTotal(data.total) })
        .catch((e: unknown) => setError(String(e)))
        .finally(() => setLoading(false))
    } else if (tab === 'absences') {
      void loadAbsences()
    } else if (tab === 'users') {
      if (!isSuperAdmin) {
        setTab('dashboard')
        return
      }
      setLoading(true)
      fetchUsers(tenant, { page: usersPage, limit: usersLimit })
        .then((data) => { setAdminUsers(data.users); setUsersTotal(data.total) })
        .catch((e: unknown) => setError(String(e)))
        .finally(() => setLoading(false))
    } else if (tab === 'audit') {
      if (!isSuperAdmin) {
        setTab('dashboard')
        return
      }
      void loadAuditLog()
    } else if (knowledgeSub === 'docs') {
      void loadDocs()
    } else if (knowledgeSub === 'sources') {
      void loadSources()
    } else if (knowledgeSub === 'catalog') {
      void loadCatalog()
    } else {
      void loadKnowledge()
    }
  }, [tab, knowledgeSub, loadAppointments, loadWaitlist, loadAnalytics, loadFeedback, loadKnowledge, loadDocs, loadSources, loadCatalog, loadAuditLog, loadAbsences, tenant, isSuperAdmin, patientsPage, patientsLimit, usersPage, usersLimit])

  async function handleToggleSpecialty(specialty: CatalogSpecialty): Promise<void> {
    setCatalogUpdating(specialty.id)
    setError(null)
    try {
      await setCatalogSpecialtyActive(tenant, specialty.id, !specialty.active)
      setCatalogSpecialties((prev) => prev.map((s) => (s.id === specialty.id ? { ...s, active: !s.active } : s)))
    } catch (e) {
      setError(String(e))
    } finally {
      setCatalogUpdating(null)
    }
  }

  async function handleGdprDelete(telefone: string): Promise<void> {
    // Confirmação agora gerida pelo AlertDialog — window.confirm() removido
    setPatientDeleting(telefone)
    setPatientDeleteMsg(null)
    try {
      const result = await deletePatientGdpr(tenant, telefone)
      const d = result.deleted
      setPatientDeleteMsg(t('admin.patients.gdpr_deleted_msg', {
        appointments: d.appointments,
        profile: d.profile,
        waitlist: d.waitlist,
        feedback: d.feedback,
      }))
      setPatients((prev) => prev.filter((p) => p.telefone !== telefone))
    } catch (e) {
      setPatientDeleteMsg(`Erro: ${String(e)}`)
    } finally {
      setPatientDeleting(null)
    }
  }

  async function handleCreateUser(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (!newUserName.trim()) {
      setUserActionMsg(t('admin.users.invalid_name'))
      return
    }
    if (!newUserEmail.includes('@')) {
      setUserActionMsg(t('admin.users.invalid_email'))
      return
    }
    setCreatingUser(true)
    setUserActionMsg(null)
    try {
      const user = await createAdminUser(tenant, newUserName.trim(), newUserEmail, newUserRole)
      setAdminUsers((prev) => [...prev, user])
      setNewUserName('')
      setNewUserEmail('')
      setNewUserRole('knowledge_manager')
    } catch (e) {
      setUserActionMsg(`Erro: ${String(e)}`)
    } finally {
      setCreatingUser(false)
    }
  }

  async function handleToggleUserActive(user: AdminUser): Promise<void> {
    setUserActing(user.id)
    setUserActionMsg(null)
    try {
      const updated = await updateAdminUser(tenant, user.id, { active: !user.active })
      setAdminUsers((prev) => prev.map((u) => (u.id === user.id ? updated : u)))
    } catch (e) {
      setUserActionMsg(`Erro: ${String(e)}`)
    } finally {
      setUserActing(null)
    }
  }

  async function handleChangeUserRole(user: AdminUser, role: AdminUserRole): Promise<void> {
    if (role === user.role) return
    setUserActing(user.id)
    setUserActionMsg(null)
    try {
      const updated = await updateAdminUser(tenant, user.id, { role })
      setAdminUsers((prev) => prev.map((u) => (u.id === user.id ? updated : u)))
    } catch (e) {
      setUserActionMsg(`Erro: ${String(e)}`)
    } finally {
      setUserActing(null)
    }
  }

  function openEditUserName(user: AdminUser): void {
    setEditingUser(user)
    setEditUserName(user.name ?? '')
    setUserActionMsg(null)
  }

  async function handleEditUserName(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (!editingUser || !editUserName.trim()) return
    setEditUserSubmitting(true)
    setUserActionMsg(null)
    try {
      const updated = await updateAdminUser(tenant, editingUser.id, { name: editUserName.trim() })
      setAdminUsers((prev) => prev.map((u) => (u.id === editingUser.id ? updated : u)))
      setEditingUser(null)
    } catch (e) {
      setUserActionMsg(`Erro: ${String(e)}`)
    } finally {
      setEditUserSubmitting(false)
    }
  }

  async function handleDeleteUser(user: AdminUser): Promise<void> {
    setUserActing(user.id)
    setUserActionMsg(null)
    try {
      await deleteAdminUser(tenant, user.id)
      setAdminUsers((prev) => prev.filter((u) => u.id !== user.id))
    } catch (e) {
      setUserActionMsg(`Erro: ${String(e)}`)
    } finally {
      setUserActing(null)
    }
  }

  async function handleCreateAbsence(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (!newAbsenceProfessionalId || !newAbsenceDateFrom || !newAbsenceDateTo) return
    setCreatingAbsence(true)
    setAbsenceActionMsg(null)
    try {
      const result = await createAbsence(tenant, {
        professionalId: newAbsenceProfessionalId,
        dateFrom: newAbsenceDateFrom,
        dateTo: newAbsenceDateTo,
        ...(newAbsenceReason ? { reason: newAbsenceReason } : {}),
      })
      setAbsences((prev) => [result.absence, ...prev])
      setNewAbsenceProfessionalId('')
      setNewAbsenceDateFrom('')
      setNewAbsenceDateTo('')
      setNewAbsenceReason('')
      setAbsenceActionMsg(
        result.cancelledAppointments > 0
          ? t('admin.absences.created_with_cancellations', { count: result.cancelledAppointments })
          : t('admin.absences.created_ok'),
      )
    } catch (e) {
      setAbsenceActionMsg(`Erro: ${String(e)}`)
    } finally {
      setCreatingAbsence(false)
    }
  }

  async function handleDeleteAbsence(absence: ProfessionalAbsence): Promise<void> {
    setAbsenceDeleting(absence.id)
    setAbsenceActionMsg(null)
    try {
      await deleteAbsence(tenant, absence.id)
      setAbsences((prev) => prev.filter((a) => a.id !== absence.id))
    } catch (e) {
      setAbsenceActionMsg(`Erro: ${String(e)}`)
    } finally {
      setAbsenceDeleting(null)
    }
  }

  async function handleCancelWaitlistEntry(entry: WaitlistEntry): Promise<void> {
    setWaitlistActing(entry.id)
    setWaitlistActionMsg(null)
    try {
      await cancelWaitlistEntry(tenant, entry.id)
      setWaitlist((prev) => prev.map((w) => (w.id === entry.id ? { ...w, status: 'cancelled' } : w)))
    } catch (e) {
      setWaitlistActionMsg(`Erro: ${String(e)}`)
    } finally {
      setWaitlistActing(null)
    }
  }

  function openNotifyDialog(entry: WaitlistEntry): void {
    setNotifyingEntry(entry)
    setNotifyData(entry.dataPref ?? '')
    setNotifyHora('')
    setWaitlistActionMsg(null)
  }

  async function handleNotifyWaitlistEntry(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (!notifyingEntry) return
    setNotifySubmitting(true)
    setWaitlistActionMsg(null)
    try {
      await notifyWaitlistEntry(tenant, notifyingEntry.id, { data: notifyData, hora: notifyHora })
      setWaitlist((prev) => prev.map((w) => (w.id === notifyingEntry.id ? { ...w, status: 'notified' } : w)))
      setNotifyingEntry(null)
      setWaitlistActionMsg(t('admin.waitlist.notified_ok'))
    } catch (e) {
      setWaitlistActionMsg(`Erro: ${String(e)}`)
    } finally {
      setNotifySubmitting(false)
    }
  }

  async function handleStatus(id: string, status: AppointmentStatus): Promise<void> {
    setUpdating(id)
    try {
      await patchAppointmentStatus(tenant, id, status)
      await loadAppointments()
    } catch (e) {
      setError(String(e))
    } finally {
      setUpdating(null)
    }
  }

  function openCancelDialog(appointment: Appointment): void {
    setCancellingAppointment(appointment)
    setCancelNotify(true)
    setAppointmentActionMsg(null)
  }

  async function handleCancelAppointment(): Promise<void> {
    if (!cancellingAppointment) return
    setCancelSubmitting(true)
    setAppointmentActionMsg(null)
    try {
      await patchAppointmentStatus(tenant, cancellingAppointment._id, 'cancelled', cancelNotify)
      setCancellingAppointment(null)
      await loadAppointments()
    } catch (e) {
      setAppointmentActionMsg(`Erro: ${String(e)}`)
    } finally {
      setCancelSubmitting(false)
    }
  }

  // F3 — CRUD manual de consultas
  useEffect(() => {
    const offer = appointmentOffers.find((o) => o.id === newApptOfferId)
    if (!offer || !newApptData) {
      setNewApptAvailableSlots([])
      return
    }
    let cancelled = false
    setNewApptSlotsLoading(true)
    fetchAvailableSlots(tenant, offer.professionalId, newApptData)
      .then((slots) => { if (!cancelled) setNewApptAvailableSlots(slots) })
      .catch(() => { if (!cancelled) setNewApptAvailableSlots([]) })
      .finally(() => { if (!cancelled) setNewApptSlotsLoading(false) })
    return () => { cancelled = true }
  }, [tenant, appointmentOffers, newApptOfferId, newApptData])

  useEffect(() => {
    if (!reschedulingAppointment || !reschedProfessionalId || !reschedData) {
      setReschedAvailableSlots([])
      return
    }
    let cancelled = false
    setReschedSlotsLoading(true)
    fetchAvailableSlots(tenant, reschedProfessionalId, reschedData)
      .then((slots) => { if (!cancelled) setReschedAvailableSlots(slots) })
      .catch(() => { if (!cancelled) setReschedAvailableSlots([]) })
      .finally(() => { if (!cancelled) setReschedSlotsLoading(false) })
    return () => { cancelled = true }
  }, [tenant, reschedulingAppointment, reschedProfessionalId, reschedData])

  function resetNewAppointmentForm(): void {
    setNewApptOfferId('')
    setNewApptPaciente('')
    setNewApptTelefone('')
    setNewApptData('')
    setNewApptHora('')
    setNewApptNotify(true)
    setNewApptAvailableSlots([])
  }

  async function handleCreateAppointment(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (!newApptOfferId || !newApptPaciente || !newApptData || !newApptHora) return
    setCreatingAppointment(true)
    setAppointmentActionMsg(null)
    try {
      await createAppointmentManual(tenant, {
        offerId: newApptOfferId,
        paciente: newApptPaciente,
        ...(newApptTelefone ? { telefone: newApptTelefone } : {}),
        data: newApptData,
        hora: newApptHora,
        notify: newApptNotify,
      })
      resetNewAppointmentForm()
      setNewApptDialogOpen(false)
      setAppointmentActionMsg(t('admin.appointments.created_ok'))
      await loadAppointments()
    } catch (e) {
      setAppointmentActionMsg(`Erro: ${String(e)}`)
    } finally {
      setCreatingAppointment(false)
    }
  }

  function openRescheduleDialog(appointment: Appointment): void {
    setReschedulingAppointment(appointment)
    setReschedData(appointment.date)
    setReschedHora(appointment.time)
    setReschedProfessionalId(appointment.professionalId ?? '')
    setReschedNotify(true)
    setAppointmentActionMsg(null)
  }

  async function handleRescheduleAppointment(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (!reschedulingAppointment) return
    setReschedSubmitting(true)
    setAppointmentActionMsg(null)
    try {
      await rescheduleAppointmentManual(tenant, reschedulingAppointment._id, {
        ...(reschedData !== reschedulingAppointment.date ? { data: reschedData } : {}),
        ...(reschedHora !== reschedulingAppointment.time ? { hora: reschedHora } : {}),
        ...(reschedProfessionalId && reschedProfessionalId !== reschedulingAppointment.professionalId ? { professionalId: reschedProfessionalId } : {}),
        notify: reschedNotify,
      })
      setReschedulingAppointment(null)
      setAppointmentActionMsg(t('admin.appointments.rescheduled_ok'))
      await loadAppointments()
    } catch (e) {
      setAppointmentActionMsg(`Erro: ${String(e)}`)
    } finally {
      setReschedSubmitting(false)
    }
  }

  async function handleSavePrices(): Promise<void> {
    setPriceSaving(true)
    setPriceSaved(false)
    setError(null)
    try {
      await savePriceTable(tenant, priceRows.map(({ _rowId: _, ...row }) => row))
      setPriceSaved(true)
      setTimeout(() => setPriceSaved(false), 3000)
    } catch (e) {
      setError(String(e))
    } finally {
      setPriceSaving(false)
    }
  }

  async function handleUploadDoc(): Promise<void> {
    setDocUploading(true)
    setDocUploadMsg(null)
    try {
      const result = await uploadDoc(tenant, docTitle, docContent)
      setDocTitle('')
      setDocContent('')
      setDocUploadMsg({ ok: true, text: t('admin.knowledge.doc_submitted_chunks', { count: result.chunkCount }) })
      void loadDocs()
    } catch (e) {
      setDocUploadMsg({ ok: false, text: String(e) })
    } finally {
      setDocUploading(false)
    }
  }

  async function handleReplaceDoc(): Promise<void> {
    if (!replaceTarget) return
    setReplaceUploading(true)
    setReplaceMsg(null)
    try {
      const result = await uploadDoc(tenant, replaceTarget.title, replaceContent, replaceTarget.source)
      setReplaceMsg({ ok: true, text: t('admin.knowledge.doc_replace_submitted', { count: result.chunkCount }) })
      setReplaceContent('')
      void loadSources()
      void loadDocs()
    } catch (e) {
      setReplaceMsg({ ok: false, text: String(e) })
    } finally {
      setReplaceUploading(false)
    }
  }

  async function handleApproveDoc(source: string): Promise<void> {
    setDocActing(source)
    setDocApproveMsg(null)
    try {
      const result = await approveDoc(tenant, source)
      if (result.gapsInvalidated > 0) {
        setDocApproveMsg(t('admin.knowledge.doc_approved_gaps', { count: result.gapsInvalidated }))
      }
      void loadDocs()
    } catch (e) {
      setError(String(e))
    } finally {
      setDocActing(null)
    }
  }

  async function handleRejectDoc(source: string): Promise<void> {
    setDocActing(source)
    try {
      await rejectDoc(tenant, source)
      void loadDocs()
    } catch (e) {
      setError(String(e))
    } finally {
      setDocActing(null)
    }
  }

  function updatePreviewQuery(source: string, query: string): void {
    setDocPreview((prev) => ({ ...prev, [source]: { ...prev[source], query, results: prev[source]?.results ?? [] } }))
  }

  async function handlePreviewDoc(source: string): Promise<void> {
    const q = docPreview[source]?.query ?? ''
    if (!q.trim()) return
    setDocPreview((prev) => ({ ...prev, [source]: { ...prev[source], loading: true, results: [] } }))
    try {
      const chunks = await previewDoc(tenant, source, q)
      setDocPreview((prev) => ({ ...prev, [source]: { ...prev[source], loading: false, results: chunks } }))
    } catch (e) {
      setError(String(e))
      setDocPreview((prev) => ({ ...prev, [source]: { ...prev[source], loading: false } }))
    }
  }

  function addPriceRow(): void {
    setPriceRows((prev) => [...prev, { _rowId: nextRowId(), especialidade: '', particular: '' }])
  }

  function updatePriceRow(idx: number, field: keyof PriceRow, value: string): void {
    setPriceRows((prev) => prev.map((r, i) => i === idx ? { ...r, [field]: value } : r))
  }

  function removePriceRow(idx: number): void {
    setPriceRows((prev) => prev.filter((_, i) => i !== idx))
  }

  function priceFieldPlaceholder(field: 'especialidade' | 'particular' | 'adse' | 'seguro'): string {
    if (field === 'especialidade') return t('admin.knowledge.price_field_specialty_placeholder')
    if (field === 'particular') return t('admin.knowledge.price_field_particular_placeholder')
    return t('admin.knowledge.price_field_optional_placeholder')
  }

  const tabLabels: Record<AdminTab, string> = {
    dashboard: t('admin.tabs.dashboard'),
    appointments: t('admin.tabs.appointments'),
    conversations: 'Atendimentos',
    waitlist: t('admin.tabs.waitlist'),
    analytics: t('admin.tabs.analytics'),
    feedback: t('admin.tabs.feedback'),
    knowledge: t('admin.tabs.knowledge'),
    patients: t('admin.tabs.patients'),
    users: t('admin.tabs.users'),
    audit: t('admin.tabs.audit'),
    absences: t('admin.tabs.absences'),
    payments: t('admin.tabs.payments'),
  }

  return (
    <SidebarProvider>
      <Sidebar collapsible="icon">
        <SidebarHeader>
          <div className="flex items-center gap-2 px-2 py-1.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-600 text-sm font-bold text-white">
              {tenant[0]?.toUpperCase()}
            </div>
            <div className="min-w-0 group-data-[collapsible=icon]:hidden">
              <p className="truncate text-sm font-semibold text-sidebar-foreground">{t('admin.page_title')}</p>
              <p className="truncate text-xs uppercase tracking-wide text-sidebar-foreground/60">{tenant}</p>
            </div>
          </div>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                {navItems.map(({ key, icon: Icon }) => (
                  <SidebarMenuItem key={key}>
                    <SidebarMenuButton
                      isActive={tab === key}
                      tooltip={tabLabels[key]}
                      onClick={() => { setTab(key); if (key === 'payments') setPaymentsKey(k => k + 1) }}
                    >
                      <Icon />
                      <span>{tabLabels[key]}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <a
            href={`/${tenant}`}
            className="px-2 text-sm text-sidebar-foreground/70 hover:text-sidebar-foreground hover:underline group-data-[collapsible=icon]:hidden"
          >
            {t('common.back_to_chat')}
          </a>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton tooltip={t('common.logout')} onClick={onLogout}>
                <LogOut />
                <span>{t('common.logout')}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>
      <SidebarInset>
        {/* Header */}
        <header className="flex items-center gap-3 border-b border-gray-200 bg-white px-4 py-3">
          <SidebarTrigger />
          <h1 className="text-lg font-semibold text-gray-900 flex-1">{tabLabels[tab]}</h1>
          <LanguageSwitcher />
        </header>

        <main className="mx-auto w-full min-w-0 max-w-5xl px-4 py-6">
        {/* Filters (appointments only) */}
        {tab === 'appointments' && (
          <div className="flex flex-wrap gap-3 mb-4">
            <div className="flex items-center gap-2">
              <label htmlFor="filter-date-from" className="text-sm text-gray-600">{t('admin.appointments.filter_from')}</label>
              <input
                id="filter-date-from"
                type="date"
                value={dateFrom}
                onChange={(e) => { setApptPage(1); setDateFrom(e.target.value) }}
                className="border border-gray-300 rounded px-2 py-1 text-sm"
              />
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="filter-date-to" className="text-sm text-gray-600">{t('admin.appointments.filter_to')}</label>
              <input
                id="filter-date-to"
                type="date"
                value={dateTo}
                onChange={(e) => { setApptPage(1); setDateTo(e.target.value) }}
                className="border border-gray-300 rounded px-2 py-1 text-sm"
              />
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="filter-status" className="text-sm text-gray-600">Status</label>
              <Select
                value={filterStatus || 'all'}
                onValueChange={(v) => { setApptPage(1); setFilterStatus(v !== null ? (v === 'all' ? '' : v) : '') }}
              >
                <SelectTrigger id="filter-status" size="sm" className="w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('admin.appointments.filter_all_statuses')}</SelectItem>
                  <SelectItem value="active">{t('admin.appointments.status_active')}</SelectItem>
                  <SelectItem value="attended">{t('admin.appointments.status_attended')}</SelectItem>
                  <SelectItem value="no_show">{t('admin.appointments.status_no_show')}</SelectItem>
                  <SelectItem value="cancelled">{t('admin.appointments.status_cancelled')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button
              size="sm"
              onClick={() => void loadAppointments()}
            >
              {t('common.refresh')}
            </Button>
            <AlertDialog open={newApptDialogOpen} onOpenChange={(open) => { setNewApptDialogOpen(open); if (!open) resetNewAppointmentForm() }}>
              <AlertDialogTrigger>
                <Button size="sm" variant="outline" className="gap-1.5">
                  <Plus className="size-4" />
                  {t('admin.appointments.new_button')}
                </Button>
              </AlertDialogTrigger>
            </AlertDialog>
          </div>
        )}
        {tab === 'conversations' && <ConversationsTab tenant={tenant} />}

        {appointmentActionMsg && tab === 'appointments' && (
          <div className={`text-sm px-4 py-2 rounded border mb-4 ${appointmentActionMsg.startsWith('Erro') ? 'bg-red-50 border-red-200 text-red-700' : 'bg-green-50 border-green-200 text-green-700'}`}>
            {appointmentActionMsg}
          </div>
        )}


        {/* Error */}
        {error && (
          <Alert variant="destructive" className="mb-4">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {/* Loading */}
        {loading && (
          <div className="text-center py-12 text-gray-400 text-sm">{t('common.loading')}</div>
        )}

        {/* Appointments table */}
        {!loading && tab === 'appointments' && (
          <div className="bg-white rounded-lg border border-gray-200 overflow-x-auto">
            {appointments.length === 0 ? (
              <p className="text-center py-12 text-gray-400 text-sm">
                {t('admin.appointments.empty')}
              </p>
            ) : (
              <Table>
                <TableHeader className="bg-gray-50">
                  <TableRow>
                    {[t('admin.appointments.col_patient'), t('admin.appointments.col_datetime'), t('admin.appointments.col_phone'), t('admin.appointments.col_professional'), t('admin.appointments.col_unit'), t('admin.appointments.col_status'), t('admin.appointments.col_actions')].map((h, i, arr) => (
                      <TableHead
                        key={h}
                        className={cn(
                          'px-4 py-3 text-xs text-gray-500 uppercase tracking-wide',
                          i === arr.length - 1 && 'sticky right-0 z-10 bg-gray-50 shadow-[-4px_0_4px_-2px_rgba(0,0,0,0.08)]'
                        )}
                      >
                        {h}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {appointments.map((a) => (
                    <TableRow key={a._id}>
                      <TableCell className="px-4 py-3 font-medium text-gray-900 max-w-45 whitespace-normal wrap-break-word">
                        {a.paciente}
                      </TableCell>
                      <TableCell className="px-4 py-3 text-gray-600">
                        <div>{a.date}</div>
                        <div className="text-xs text-gray-400">{a.time}</div>
                      </TableCell>
                      <TableCell className="px-4 py-3 text-gray-500">{a.telefone ?? '—'}</TableCell>
                      <TableCell className="px-4 py-3 text-gray-500">
                        <div className="text-gray-900">{a.offerSnapshot?.professionalName ?? '—'}</div>
                        {a.offerSnapshot?.specialtyName && (
                          <div className="text-xs text-gray-400">{a.offerSnapshot.specialtyName}</div>
                        )}
                      </TableCell>
                      <TableCell className="px-4 py-3 text-gray-500">{formatUnitName(a.offerSnapshot?.unitName ?? a.unidade) ?? '—'}</TableCell>
                      <TableCell className="px-4 py-3">
                        <div className="flex flex-col items-start gap-1">
                          <StatusBadge status={a.status} />
                          <NoShowBadge risk={a.noShowRisk} factors={a.noShowFactors} />
                        </div>
                      </TableCell>
                      <TableCell className="px-4 py-3 sticky right-0 z-10 bg-white shadow-[-4px_0_4px_-2px_rgba(0,0,0,0.08)]">
                        {a.status === 'active' && (
                          <div className="flex gap-1">
                            <IconActionButton
                              icon={Check}
                              label={t('admin.appointments.action_attended')}
                              color="green"
                              disabled={updating === a._id}
                              onClick={() => {
                                if (a.date > today()) { setFutureAttendedTarget(a); return }
                                void handleStatus(a._id, 'attended')
                              }}
                            />
                            <IconActionButton
                              icon={X}
                              label={t('admin.appointments.action_no_show')}
                              color="red"
                              disabled={updating === a._id}
                              onClick={() => void handleStatus(a._id, 'no_show')}
                            />
                            <IconActionButton
                              icon={Ban}
                              label={t('admin.appointments.action_cancel')}
                              color="gray"
                              disabled={updating === a._id}
                              onClick={() => openCancelDialog(a)}
                            />
                            <IconActionButton
                              icon={Pencil}
                              label={t('admin.appointments.action_reschedule')}
                              color="blue"
                              disabled={updating === a._id}
                              onClick={() => openRescheduleDialog(a)}
                            />
                          </div>
                        )}
                        {a.status === 'pending_payment' && (
                          <div className="flex gap-1">
                            <IconActionButton
                              icon={Ban}
                              label={t('admin.appointments.action_cancel')}
                              color="gray"
                              disabled={updating === a._id}
                              onClick={() => openCancelDialog(a)}
                            />
                            {a.shortCode && (
                              <IconActionButton
                                icon={ExternalLink}
                                label="Link de pagamento"
                                color="blue"
                                disabled={false}
                                onClick={() => window.open(`/payments/${tenant}/checkout/${a.shortCode}`, '_blank')}
                              />
                            )}
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {apptTotal > apptLimit && (
              <div className="flex items-center justify-between text-sm text-gray-500 px-4 py-3 border-t border-gray-100">
                <span>{t('admin.pagination.info', { page: apptPage, total: Math.max(1, Math.ceil(apptTotal / apptLimit)) })}</span>
                <div className="flex items-center gap-2">
                  <Button size="xs" variant="outline" disabled={apptPage <= 1} onClick={() => setApptPage((p) => Math.max(1, p - 1))}>
                    {t('admin.pagination.previous')}
                  </Button>
                  <Button size="xs" variant="outline" disabled={apptPage * apptLimit >= apptTotal} onClick={() => setApptPage((p) => p + 1)}>
                    {t('admin.pagination.next')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {reschedulingAppointment && (
          <AlertDialog open onOpenChange={(open) => { if (!open) setReschedulingAppointment(null) }}>
            <AlertDialogContent>
              <form onSubmit={(e) => void handleRescheduleAppointment(e)}>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t('admin.appointments.reschedule_title')}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {t('admin.appointments.reschedule_desc', { patient: reschedulingAppointment.paciente })}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <div className="space-y-3 py-3">
                  <div>
                    <label htmlFor="reschedule-professional" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.appointments.form_professional_label')}</label>
                    <Select value={reschedProfessionalId} onValueChange={(v) => { setReschedProfessionalId(v ?? ''); setReschedHora('') }}>
                      <SelectTrigger id="reschedule-professional" className="w-full">
                        <SelectValue placeholder={t('admin.appointments.form_professional_placeholder')} />
                      </SelectTrigger>
                      <SelectContent>
                        {Array.from(
                          new Map(
                            appointmentOffers
                              .filter((o) => o.active
                                && o.unitId === reschedulingAppointment.unitId
                                && o.specialtyId === reschedulingAppointment.specialtyId
                                && o.serviceId === reschedulingAppointment.serviceId)
                              .map((o) => [o.professionalId, o.professionalName] as const),
                          ).entries(),
                        ).map(([id, name]) => (
                          <SelectItem key={id} value={id}>{name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex gap-3">
                    <div className="flex-1">
                      <label htmlFor="reschedule-data" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.appointments.form_date_label')}</label>
                      <Input id="reschedule-data" type="date" value={reschedData} onChange={(e) => { setReschedData(e.target.value); setReschedHora('') }} required />
                    </div>
                    <div className="flex-1">
                      <label htmlFor="reschedule-hora" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.appointments.form_time_label')}</label>
                      <Select value={reschedHora} onValueChange={(v) => setReschedHora(v ?? '')}>
                        <SelectTrigger id="reschedule-hora" className="w-full">
                          <SelectValue placeholder={reschedSlotsLoading ? t('common.loading') : t('admin.appointments.form_time_placeholder')} />
                        </SelectTrigger>
                        <SelectContent>
                          {reschedAvailableSlots.map((h) => (
                            <SelectItem key={h} value={h}>{h}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <label htmlFor="reschedule-notify" className="flex items-center gap-2 text-sm text-gray-600">
                    <input id="reschedule-notify" type="checkbox" checked={reschedNotify} onChange={(e) => setReschedNotify(e.target.checked)} />
                    {t('admin.appointments.form_notify_label')}
                  </label>
                </div>
                <AlertDialogFooter>
                  <AlertDialogClose>{t('common.cancel')}</AlertDialogClose>
                  <Button type="submit" disabled={reschedSubmitting || !reschedData || !reschedHora}>
                    {reschedSubmitting ? t('admin.appointments.form_submitting') : t('admin.appointments.form_submit')}
                  </Button>
                </AlertDialogFooter>
              </form>
            </AlertDialogContent>
          </AlertDialog>
        )}

        {cancellingAppointment && (
          <AlertDialog open onOpenChange={(open) => { if (!open) setCancellingAppointment(null) }}>            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t('admin.appointments.cancel_confirm_title')}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t('admin.appointments.cancel_confirm_desc', { patient: cancellingAppointment.paciente })}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <div className="py-3">
                <label htmlFor="cancel-notify" className="flex items-center gap-2 text-sm text-gray-600">
                  <input id="cancel-notify" type="checkbox" checked={cancelNotify} onChange={(e) => setCancelNotify(e.target.checked)} />
                  {t('admin.appointments.form_notify_label')}
                </label>
              </div>
              <AlertDialogFooter>
                <AlertDialogClose>{t('common.cancel')}</AlertDialogClose>
                <Button
                  variant="destructive"
                  disabled={cancelSubmitting}
                  onClick={() => void handleCancelAppointment()}
                >
                  {cancelSubmitting ? t('admin.appointments.form_submitting') : t('admin.appointments.cancel_confirm_action')}
                </Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}

        {futureAttendedTarget && (
          <AlertDialog open onOpenChange={(open) => { if (!open) setFutureAttendedTarget(null) }}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Consulta futura</AlertDialogTitle>
                <AlertDialogDescription>
                  A consulta de <strong>{futureAttendedTarget.paciente}</strong> está marcada para <strong>{futureAttendedTarget.date} {futureAttendedTarget.time}</strong>, que ainda não ocorreu. Confirma que quer marcá-la como atendida?
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose>Cancelar</AlertDialogClose>
                <Button
                  onClick={() => {
                    const id = futureAttendedTarget._id
                    setFutureAttendedTarget(null)
                    void handleStatus(id, 'attended')
                  }}
                >
                  Marcar atendida mesmo assim
                </Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}

        {/* Nova marcação — global: abre tanto da tab Consultas como do calendário do Dashboard.
            Condicional para evitar que o Base UI Backdrop (fixed inset-0 z-50) fique no DOM
            com open=false e intercete cliques no calendário. */}
        {newApptDialogOpen && (
          <AlertDialog open onOpenChange={(open) => { if (!open) { setNewApptDialogOpen(false); resetNewAppointmentForm() } }}>
            <AlertDialogContent>
            <form onSubmit={(e) => void handleCreateAppointment(e)}>
              <AlertDialogHeader>
                <AlertDialogTitle>{t('admin.appointments.new_title')}</AlertDialogTitle>
                <AlertDialogDescription>{t('admin.appointments.new_desc')}</AlertDialogDescription>
              </AlertDialogHeader>
              <div className="space-y-3 py-3">
                <div>
                  <label htmlFor="new-appt-offer" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.appointments.form_offer_label')}</label>
                  <Select value={newApptOfferId} onValueChange={(v) => { setNewApptOfferId(v ?? ''); setNewApptHora('') }}>
                    <SelectTrigger id="new-appt-offer" className="w-full">
                      <SelectValue placeholder={t('admin.appointments.form_offer_placeholder')} />
                    </SelectTrigger>
                    <SelectContent>
                      {appointmentOffers.filter((o) => o.active).map((o) => (
                        <SelectItem key={o.id} value={o.id}>
                          {o.professionalName} — {o.specialtyName} — {o.serviceName} ({formatUnitName(o.unitName)})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label htmlFor="new-appt-paciente" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.appointments.form_patient_label')}</label>
                  <Input id="new-appt-paciente" type="text" value={newApptPaciente} onChange={(e) => setNewApptPaciente(e.target.value)} required />
                </div>
                <div>
                  <label htmlFor="new-appt-telefone" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.appointments.form_phone_label')}</label>
                  <Input id="new-appt-telefone" type="tel" value={newApptTelefone} onChange={(e) => setNewApptTelefone(e.target.value)} />
                </div>
                <div className="flex gap-3">
                  <div className="flex-1">
                    <label htmlFor="new-appt-data" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.appointments.form_date_label')}</label>
                    <Input id="new-appt-data" type="date" value={newApptData} onChange={(e) => { setNewApptData(e.target.value); setNewApptHora('') }} required />
                  </div>
                  <div className="flex-1">
                    <label htmlFor="new-appt-hora" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.appointments.form_time_label')}</label>
                    <Select value={newApptHora} onValueChange={(v) => setNewApptHora(v ?? '')}>
                      <SelectTrigger id="new-appt-hora" className="w-full">
                        <SelectValue placeholder={newApptSlotsLoading ? t('common.loading') : t('admin.appointments.form_time_placeholder')} />
                      </SelectTrigger>
                      <SelectContent>
                        {newApptAvailableSlots.map((h) => (
                          <SelectItem key={h} value={h}>{h}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <label htmlFor="new-appt-notify" className="flex items-center gap-2 text-sm text-gray-600">
                  <input id="new-appt-notify" type="checkbox" checked={newApptNotify} onChange={(e) => setNewApptNotify(e.target.checked)} />
                  {t('admin.appointments.form_notify_label')}
                </label>
              </div>
              <AlertDialogFooter>
                <AlertDialogClose>{t('common.cancel')}</AlertDialogClose>
                <Button type="submit" disabled={creatingAppointment || !newApptOfferId || !newApptPaciente || !newApptData || !newApptHora}>
                  {creatingAppointment ? t('admin.appointments.form_submitting') : t('admin.appointments.form_submit')}
                </Button>
              </AlertDialogFooter>
            </form>
          </AlertDialogContent>
          </AlertDialog>
        )}

        {!loading && tab === 'waitlist' && (
          <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
            {waitlistActionMsg && (
              <p className="px-4 py-2 text-sm text-gray-600 border-b border-gray-100">{waitlistActionMsg}</p>
            )}
            {waitlist.length === 0 ? (
              <p className="text-center py-12 text-gray-400 text-sm">
                {t('admin.waitlist.empty')}
              </p>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b border-gray-200">
                  <tr>
                    {[t('admin.waitlist.col_patient'), t('admin.waitlist.col_phone'), t('admin.waitlist.col_specialty'), t('admin.waitlist.col_pref_date'), t('admin.waitlist.col_status'), t('admin.waitlist.col_human_follow_up'), t('admin.waitlist.col_registered_at'), t('admin.waitlist.col_actions')].map((h) => (
                      <th key={h} className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wide">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {waitlist.map((e) => {
                    const canAct = e.status === 'waiting' || e.status === 'notified'
                    return (
                    <tr key={e.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3 font-medium text-gray-900">{e.paciente}</td>
                      <td className="px-4 py-3 text-gray-600">{e.telefone}</td>
                      <td className="px-4 py-3 text-gray-600">{e.specialtyName ?? '—'}</td>
                      <td className="px-4 py-3 text-gray-500">{e.dataPref ?? '—'}</td>
                      <td className="px-4 py-3">
                        <WaitlistBadge status={e.status} />
                      </td>
                      <td className="px-4 py-3">
                        <WaitlistHumanFollowUpIndicator required={e.humanFollowUpRequired} />
                      </td>
                      <td className="px-4 py-3 text-gray-400">
                        {new Date(e.createdAt).toLocaleString(locale)}
                      </td>
                      <td className="px-4 py-3">
                        {canAct && (
                          <div className="flex gap-2">
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={waitlistActing === e.id}
                              onClick={() => openNotifyDialog(e)}
                            >
                              {t('admin.waitlist.notify')}
                            </Button>
                            <AlertDialog>
                              <AlertDialogTrigger>
                                <Button
                                  size="xs"
                                  variant="destructive"
                                  disabled={waitlistActing === e.id}
                                >
                                  {waitlistActing === e.id ? t('admin.waitlist.cancelling') : t('admin.waitlist.cancel')}
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>{t('admin.waitlist.cancel_confirm_title')}</AlertDialogTitle>
                                  <AlertDialogDescription>
                                    {t('admin.waitlist.cancel_confirm_desc', { patient: e.paciente })}
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogClose>{t('common.cancel')}</AlertDialogClose>
                                  <Button
                                    variant="destructive"
                                    size="sm"
                                    onClick={() => void handleCancelWaitlistEntry(e)}
                                  >
                                    {t('admin.waitlist.cancel_confirm_action')}
                                  </Button>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          </div>
                        )}
                      </td>
                    </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
            {waitlistTotal > waitlistLimit && (
              <div className="flex items-center justify-between text-sm text-gray-500 px-4 py-3 border-t border-gray-100">
                <span>{t('admin.pagination.info', { page: waitlistPage, total: Math.max(1, Math.ceil(waitlistTotal / waitlistLimit)) })}</span>
                <div className="flex items-center gap-2">
                  <Button size="xs" variant="outline" disabled={waitlistPage <= 1} onClick={() => setWaitlistPage((p) => Math.max(1, p - 1))}>
                    {t('admin.pagination.previous')}
                  </Button>
                  <Button size="xs" variant="outline" disabled={waitlistPage * waitlistLimit >= waitlistTotal} onClick={() => setWaitlistPage((p) => p + 1)}>
                    {t('admin.pagination.next')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {notifyingEntry && (
          <AlertDialog open onOpenChange={(open) => { if (!open) setNotifyingEntry(null) }}>
            <AlertDialogContent>
              <form onSubmit={(e) => void handleNotifyWaitlistEntry(e)}>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t('admin.waitlist.notify_title')}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {t('admin.waitlist.notify_desc', { patient: notifyingEntry.paciente })}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <div className="flex gap-3 py-3">
                  <div className="flex-1">
                    <label htmlFor="notify-data" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.appointments.form_date_label')}</label>
                    <Input id="notify-data" type="date" value={notifyData} onChange={(e) => setNotifyData(e.target.value)} required />
                  </div>
                  <div className="flex-1">
                    <label htmlFor="notify-hora" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.appointments.form_time_label')}</label>
                    <Input id="notify-hora" type="time" value={notifyHora} onChange={(e) => setNotifyHora(e.target.value)} required />
                  </div>
                </div>
                <AlertDialogFooter>
                  <AlertDialogClose>{t('common.cancel')}</AlertDialogClose>
                  <Button type="submit" disabled={notifySubmitting || !notifyData || !notifyHora}>
                    {notifySubmitting ? t('admin.appointments.form_submitting') : t('admin.waitlist.notify_submit')}
                  </Button>
                </AlertDialogFooter>
              </form>
            </AlertDialogContent>
          </AlertDialog>
        )}
        {/* Dashboard */}
        {!loading && tab === 'dashboard' && analytics && (
          <DashboardTab
            tenant={tenant}
            locale={locale}
            analytics={analytics}
            onCreateAppointment={(date, time) => {
              setNewApptData(date)
              if (time) setNewApptHora(time)
              // Offers só são carregadas na tab Consultas — carregar aqui se necessário
              if (appointmentOffers.length === 0) {
                void fetchAppointmentOffers(tenant).then(setAppointmentOffers).catch(() => {})
              }
              setNewApptDialogOpen(true)
            }}
          />
        )}


        {/* Analytics */}
        {!loading && tab === 'analytics' && analytics && (
          <div className="space-y-6">
            <AnalyticsView data={analytics} />
            <Suspense fallback={null}>
              <AiInsights tenant={tenant} locale={locale} analytics={analytics} />
            </Suspense>
          </div>
        )}

        {/* Feedback */}
        {!loading && tab === 'feedback' && (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-sm text-gray-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyGaps}
                  onChange={(e) => { setFeedbackPage(1); setOnlyGaps(e.target.checked) }}
                  className="rounded"
                />{' '}
                {t('admin.feedback.only_gaps_label')}
              </label>
              <button
                onClick={() => void loadFeedback()}
                className="px-3 py-1 bg-blue-600 text-white rounded text-sm hover:bg-blue-700"
              >
                {t('common.refresh')}
              </button>
            </div>
            {feedbackItems.length === 0 ? (
              <p className="text-center py-12 text-gray-400 text-sm">{t('admin.feedback.empty')}</p>
            ) : (
              <div className="space-y-2">
                {feedbackItems.map((fb) => (
                  <div key={fb._id} className={`bg-white rounded-lg border p-4 ${fb.markedAsGap ? 'border-orange-300' : 'border-gray-200'}`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-gray-500 mb-1 font-medium">{t('admin.feedback.col_question')}</p>
                        <p className="text-sm text-gray-800 truncate">{fb.question}</p>
                        <p className="text-xs text-gray-500 mt-2 mb-1 font-medium">{t('admin.feedback.col_answer')}</p>
                        <p className="text-sm text-gray-600 line-clamp-2">{fb.answer}</p>
                        {/* RAG sources used for this answer */}
                        <div className="mt-2 flex flex-wrap gap-1 items-center">
                          <span className="text-xs text-gray-400 font-medium mr-1">{t('admin.feedback.col_sources')}</span>
                          {fb.ragChunks && fb.ragChunks.length > 0 ? (
                            fb.ragChunks.map((src) => (
                              <span key={src} className="px-1.5 py-0.5 text-xs bg-blue-50 text-blue-600 border border-blue-100 rounded font-mono">{src}</span>
                            ))
                          ) : (
                            <span className="px-1.5 py-0.5 text-xs bg-red-50 text-red-500 border border-red-100 rounded">{t('admin.feedback.no_rag_context')}</span>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-2 shrink-0">
                        <span className={`${fb.rating === 'up' ? 'text-green-600' : 'text-red-600'}`}>
                          {fb.rating === 'up'
                            ? <ThumbsUp className="h-4 w-4" />
                            : <ThumbsDown className="h-4 w-4" />}
                        </span>
                        {!fb.markedAsGap && fb.rating === 'down' && (
                          <button
                            onClick={() => void markFeedbackGap(tenant, fb._id).then(() => void loadFeedback())}
                            className="px-2 py-0.5 text-xs bg-orange-50 text-orange-700 border border-orange-200 rounded hover:bg-orange-100"
                          >
                            {t('admin.feedback.mark_gap')}
                          </button>
                        )}
                        {fb.markedAsGap && (
                          <span className="px-2 py-0.5 text-xs bg-orange-100 text-orange-700 rounded">Gap ✓</span>
                        )}
                      </div>
                    </div>
                    <p className="text-xs text-gray-400 mt-2">{new Date(fb.createdAt).toLocaleString(locale)}</p>
                  </div>
                ))}
              </div>
            )}
            {feedbackTotal > feedbackLimit && (
              <div className="flex items-center justify-between text-sm text-gray-500 px-1 py-3">
                <span>{t('admin.pagination.info', { page: feedbackPage, total: Math.max(1, Math.ceil(feedbackTotal / feedbackLimit)) })}</span>
                <div className="flex items-center gap-2">
                  <Button size="xs" variant="outline" disabled={feedbackPage <= 1} onClick={() => setFeedbackPage((p) => Math.max(1, p - 1))}>
                    {t('admin.pagination.previous')}
                  </Button>
                  <Button size="xs" variant="outline" disabled={feedbackPage * feedbackLimit >= feedbackTotal} onClick={() => setFeedbackPage((p) => p + 1)}>
                    {t('admin.pagination.next')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Base de Conhecimento */}
        {!loading && tab === 'knowledge' && (
          <div className="space-y-4">
            {/* Sub-nav */}
            <div className="flex gap-1 border-b border-gray-100 mb-2">
              {(['prices', 'docs', 'sources', 'catalog'] as const)
                .filter((s) => !SUPER_ADMIN_ONLY_KNOWLEDGE_SUBS.has(s) || isSuperAdmin)
                .filter((s) => s !== 'catalog' || canManageCatalog)
                .map((s) => (
                <button
                  key={s}
                  onClick={() => { setKnowledgeSub(s); setReplaceTarget(null); setReplaceMsg(null) }}
                  className={`px-3 py-1.5 text-sm font-medium border-b-2 transition-colors ${
                    knowledgeSub === s
                      ? 'border-blue-500 text-blue-600'
                      : 'border-transparent text-gray-400 hover:text-gray-600'
                  }`}
                >
                  {{ prices: t('admin.knowledge.sub_prices'), docs: t('admin.knowledge.sub_drafts'), sources: t('admin.knowledge.sub_sources'), catalog: t('admin.knowledge.sub_catalog') }[s]}
                </button>
              ))}
            </div>

            {/* ── Tabela de Preços ── */}
            {knowledgeSub === 'prices' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-gray-700">{t('admin.knowledge.price_table_title')}</h3>
                  <div className="flex gap-2 items-center">
                    {priceSaved && <span className="text-xs text-green-600 font-medium">{t('admin.knowledge.price_saved')}</span>}
                    <button
                      onClick={addPriceRow}
                      className="px-3 py-1 text-sm border border-blue-300 text-blue-700 rounded hover:bg-blue-50"
                    >
                      {t('admin.knowledge.price_add_row')}
                    </button>
                    <button
                      onClick={() => void handleSavePrices()}
                      disabled={priceSaving}
                      className="px-3 py-1 text-sm bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50"
                    >
                      {priceSaving ? t('admin.knowledge.price_saving') : t('common.save')}
                    </button>
                  </div>
                </div>

                {priceRows.length === 0 ? (
                  <div className="bg-white border border-dashed border-gray-300 rounded-lg p-8 text-center text-gray-400 text-sm">
                    <Trans i18nKey="admin.knowledge.price_empty" components={{ strong: <strong /> }} />
                  </div>
                ) : (
                  <div className="bg-white rounded-lg border border-gray-200 overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-gray-50 border-b border-gray-200">
                        <tr>
                          {[t('admin.knowledge.price_col_specialty'), t('admin.knowledge.price_col_particular'), t('admin.knowledge.price_col_adse'), t('admin.knowledge.price_col_insurance'), t('admin.knowledge.price_col_notes'), ''].map((h) => (
                            <th key={h} className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wide whitespace-nowrap">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {priceRows.map((row, idx) => (
                          <tr key={row._rowId} className="hover:bg-gray-50">
                            {(['especialidade', 'particular', 'adse', 'seguro'] as const).map((field) => (
                              <td key={field} className="px-2 py-1.5">
                                <input
                                  type="text"
                                  value={row[field] ?? ''}
                                  onChange={(e) => updatePriceRow(idx, field, e.target.value)}
                                  placeholder={priceFieldPlaceholder(field)}
                                  className="w-full border border-gray-200 rounded px-2 py-1 text-sm focus:border-blue-400 focus:outline-none"
                                />
                              </td>
                            ))}
                            <td className="px-2 py-1.5">
                              <input
                                type="text"
                                value={row.notas ?? ''}
                                onChange={(e) => updatePriceRow(idx, 'notas', e.target.value)}
                                placeholder={t('admin.knowledge.price_notes_placeholder')}
                                className="w-full border border-gray-200 rounded px-2 py-1 text-sm focus:border-blue-400 focus:outline-none"
                              />
                            </td>
                            <td className="px-2 py-1.5 text-center">
                              <button
                                onClick={() => removePriceRow(idx)}
                                className="text-gray-400 hover:text-red-500 text-xs px-1"
                                title={t('admin.knowledge.price_remove_row_title')}
                              >
                                ✕
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <p className="text-xs text-gray-400">
                  {t('admin.knowledge.price_rag_note')}
                </p>
              </div>
            )}

            {/* ── Documentos ── */}
            {knowledgeSub === 'docs' && (
              <div className="space-y-6">
                {/* Upload form */}
                <div className="bg-white rounded-lg border border-gray-200 p-5 space-y-3">
                  <h3 className="text-sm font-semibold text-gray-700">{t('admin.knowledge.doc_upload_title')}</h3>
                  <div>
                    <label htmlFor="doc-title" className="block text-xs text-gray-500 mb-1">{t('admin.knowledge.doc_title_label')}</label>
                    <input
                      id="doc-title"
                      type="text"
                      value={docTitle}
                      onChange={(e) => setDocTitle(e.target.value)}
                      placeholder={t('admin.knowledge.doc_title_placeholder')}
                      maxLength={200}
                      className="w-full border border-gray-200 rounded px-3 py-2 text-sm focus:border-blue-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="doc-content" className="block text-xs text-gray-500 mb-1">{t('admin.knowledge.doc_content_label')}</label>
                    <textarea
                      id="doc-content"
                      value={docContent}
                      onChange={(e) => setDocContent(e.target.value)}
                      rows={8}
                      placeholder={t('admin.knowledge.doc_placeholder')}
                      className="w-full border border-gray-200 rounded px-3 py-2 text-sm font-mono focus:border-blue-400 focus:outline-none resize-y"
                    />
                    <p className="text-xs text-gray-400 mt-1">{t('admin.knowledge.doc_content_counter', { count: docContent.length })}</p>
                  </div>
                  {docUploadMsg && (
                    <div className={`p-3 rounded text-sm ${docUploadMsg.ok ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
                      {docUploadMsg.text}
                    </div>
                  )}
                  <button
                    onClick={() => void handleUploadDoc()}
                    disabled={docUploading || !docTitle.trim() || docContent.length < 10}
                    className="px-4 py-2 bg-blue-600 text-white text-sm rounded hover:bg-blue-700 disabled:opacity-50"
                  >
                    {docUploading ? t('admin.knowledge.doc_submitting') : t('admin.knowledge.doc_submit')}
                  </button>
                </div>

                {/* Drafts list */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-gray-700">{t('admin.knowledge.doc_drafts_title')}</h3>
                    <button
                      onClick={() => { setDocApproveMsg(null); void loadDocs() }}
                      className="text-xs text-blue-600 hover:underline"
                    >
                      {t('common.refresh')}
                    </button>
                  </div>
                  {docApproveMsg && (
                    <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">{docApproveMsg}</p>
                  )}
                  {docDrafts.length === 0 ? (
                    <div className="bg-white border border-dashed border-gray-300 rounded-lg p-8 text-center text-gray-400 text-sm">
                      {t('admin.knowledge.doc_drafts_empty')}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {docDrafts.map((d) => (
                        <div key={d.source} className="bg-white rounded-lg border border-yellow-200 overflow-hidden">
                          {/* Card header */}
                          <div className="p-4 flex items-start justify-between gap-4">
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-gray-900 truncate">{d.title || d.source}</p>
                              <p className="text-xs text-gray-500 mt-0.5">
                                {t('admin.knowledge.chunk_count', { count: d.chunkCount })} · {t('admin.knowledge.draft_submitted_by')} <span className="font-medium">{d.uploadedBy || t('admin.knowledge.doc_uploaded_by_system')}</span> · {new Date(d.createdAt).toLocaleString(locale)}
                              </p>
                              {d.preview && (
                                <div className="mt-2">
                                  <div className="flex items-center justify-between mb-1">
                                    <p className="text-xs text-gray-400">
                                      {t('admin.knowledge.doc_preview_label', { count: d.chunkCount })}
                                    </p>
                                    <button
                                      onClick={() => {
                                        const cur = draftFullContent[d.source]
                                        if (cur?.open) {
                                          setDraftFullContent((prev) => ({ ...prev, [d.source]: { ...cur, open: false } }))
                                          return
                                        }
                                        if (cur?.text) {
                                          setDraftFullContent((prev) => ({ ...prev, [d.source]: { ...cur, open: true } }))
                                          return
                                        }
                                        setDraftFullContent((prev) => ({ ...prev, [d.source]: { text: '', loading: true, open: true } }))
                                        fetchDraftContent(tenant, d.source)
                                          .then((t) => setDraftFullContent((prev) => ({ ...prev, [d.source]: { text: t, loading: false, open: true } })))
                                          .catch(() => setDraftFullContent((prev) => ({ ...prev, [d.source]: { text: '', loading: false, open: true } })))
                                      }}
                                      className="text-xs text-blue-600 hover:underline shrink-0"
                                    >
                                      {draftFullContent[d.source]?.open ? t('admin.knowledge.doc_hide') : t('admin.knowledge.doc_view_full')}
                                    </button>
                                  </div>

                                  {/* Collapsed: first-chunk preview */}
                                  {!draftFullContent[d.source]?.open && (
                                    <div className="text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded p-2 max-h-32 overflow-y-auto whitespace-pre-wrap leading-relaxed">{d.preview}</div>
                                  )}

                                  {/* Expanded: full draft content */}
                                  {draftFullContent[d.source]?.open && (
                                    draftFullContent[d.source]?.loading ? (
                                      <div className="flex items-center gap-2 py-3 text-xs text-gray-500">
                                        <span className="animate-spin inline-block w-3 h-3 border-2 border-blue-400 border-t-transparent rounded-full" />
                                        {t('admin.knowledge.doc_loading_full')}
                                      </div>
                                    ) : (
                                      <div className="text-xs text-gray-700 bg-blue-50 border border-blue-200 rounded p-2 max-h-80 overflow-y-auto whitespace-pre-wrap leading-relaxed font-mono">
                                        {draftFullContent[d.source]?.text || t('admin.knowledge.doc_no_content')}
                                      </div>
                                    )
                                  )}
                                </div>
                              )}
                            </div>
                            <div className="flex gap-2 shrink-0">
                              <button
                                onClick={() => void handleApproveDoc(d.source)}
                                disabled={docActing === d.source}
                                className="px-3 py-1 text-xs bg-green-600 text-white rounded hover:bg-green-700 disabled:opacity-50"
                              >
                                {t('admin.knowledge.doc_approve')}
                              </button>
                              <button
                                onClick={() => void handleRejectDoc(d.source)}
                                disabled={docActing === d.source}
                                className="px-3 py-1 text-xs bg-red-50 text-red-700 border border-red-200 rounded hover:bg-red-100 disabled:opacity-50"
                              >
                                {t('admin.knowledge.doc_reject')}
                              </button>
                            </div>
                          </div>

                          {/* Preview section */}
                          <div className="border-t border-gray-100 bg-gray-50 px-4 py-3 space-y-2">
                            <p className="text-xs text-gray-500 font-medium">{t('admin.knowledge.doc_test_query_label')}</p>
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={docPreview[d.source]?.query ?? ''}
                                onChange={(e) => updatePreviewQuery(d.source, e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') void handlePreviewDoc(d.source) }}
                                placeholder={t('admin.knowledge.doc_test_query_placeholder')}
                                maxLength={500}
                                className="flex-1 border border-gray-200 rounded px-3 py-1.5 text-sm focus:border-blue-400 focus:outline-none"
                              />
                              <button
                                onClick={() => void handlePreviewDoc(d.source)}
                                disabled={docPreview[d.source]?.loading ?? false}
                                className="px-3 py-1.5 text-xs bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
                              >
                                {(docPreview[d.source]?.loading) ? t('admin.knowledge.doc_testing') : t('admin.knowledge.doc_test_button')}
                              </button>
                            </div>

                            {(docPreview[d.source]?.results.length ?? 0) > 0 && (
                              <div className="space-y-1 pt-1">
                                {docPreview[d.source]?.results.map((chunk, i) => (
                                  <div key={chunk.text.slice(0, 40)} className="bg-white border border-gray-200 rounded p-2.5">
                                    <div className="flex items-center justify-between mb-1">
                                      <span className="text-xs text-gray-400">#{i + 1}</span>
                                      <span className={`text-xs font-medium px-1.5 py-0.5 rounded ${scoreColor(chunk.score)}`}>
                                        {(chunk.score * 100).toFixed(0)}%
                                      </span>
                                    </div>
                                    <div className="text-xs text-gray-700 max-h-24 overflow-y-auto whitespace-pre-wrap leading-relaxed">{chunk.text}</div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {docDraftsTotal > docDraftsLimit && (
                    <div className="flex items-center justify-between text-sm text-gray-500 px-1 py-2">
                      <span>{t('admin.pagination.info', { page: docDraftsPage, total: Math.max(1, Math.ceil(docDraftsTotal / docDraftsLimit)) })}</span>
                      <div className="flex items-center gap-2">
                        <Button size="xs" variant="outline" disabled={docDraftsPage <= 1} onClick={() => setDocDraftsPage((p) => Math.max(1, p - 1))}>
                          {t('admin.pagination.previous')}
                        </Button>
                        <Button size="xs" variant="outline" disabled={docDraftsPage * docDraftsLimit >= docDraftsTotal} onClick={() => setDocDraftsPage((p) => p + 1)}>
                          {t('admin.pagination.next')}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ── Fontes Activas ── */}
            {knowledgeSub === 'sources' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <h3 className="text-sm font-semibold text-gray-700">{t('admin.knowledge.source_title')}</h3>
                      <Tooltip>
                        <TooltipTrigger className="text-gray-400 hover:text-gray-600">
                          <Info className="h-3.5 w-3.5" />
                        </TooltipTrigger>
                        <TooltipContent className="max-w-sm">
                          <Trans i18nKey="admin.knowledge.source_tooltip" components={{ strong: <strong /> }} />
                        </TooltipContent>
                      </Tooltip>
                    </div>
                    <p className="text-xs text-gray-400 mt-0.5">{t('admin.knowledge.source_help')}</p>
                  </div>
                  <button onClick={() => void loadSources()} className="text-xs text-blue-600 hover:underline">{t('common.refresh')}</button>
                </div>

                {activeSources.length === 0 ? (
                  <div className="bg-white border border-dashed border-gray-300 rounded-lg p-8 text-center text-gray-400 text-sm">
                    {t('admin.knowledge.source_empty')}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {activeSources.map((src) => (
                      <div key={src.source} className="bg-white rounded-lg border border-gray-200 overflow-hidden">
                        <div className="p-4 flex items-start justify-between gap-4">
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-gray-900 truncate">{src.title || src.source}</p>
                            <p className="text-xs text-gray-500 mt-0.5">
                              {t('admin.knowledge.chunk_count', { count: src.chunkCount })} · {t('admin.knowledge.source_updated_at', { date: new Date(src.updatedAt).toLocaleDateString(locale) })}
                            </p>
                            {src.preview && (
                              <p className="mt-1.5 text-xs text-gray-500 line-clamp-2 italic">{src.preview}</p>
                            )}
                          </div>
                          <button
                            onClick={() => {
                              if (replaceTarget?.source === src.source) {
                                setReplaceTarget(null)
                                setReplaceContent('')
                                setReplaceMsg(null)
                              } else {
                                setReplaceTarget(src)
                                setReplaceContent('')
                                setReplaceMsg(null)
                                setReplaceLoadingContent(true)
                                fetchSourceContent(tenant, src.source)
                                  .then((text) => setReplaceContent(text))
                                  .catch(() => setReplaceContent(''))
                                  .finally(() => setReplaceLoadingContent(false))
                              }
                            }}
                            className={`shrink-0 px-3 py-1 text-xs rounded border transition-colors ${replaceTarget?.source === src.source ? 'bg-orange-50 border-orange-300 text-orange-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}
                          >
                            {replaceTarget?.source === src.source ? t('admin.knowledge.source_cancel_replace') : t('admin.knowledge.source_replace')}
                          </button>
                        </div>

                        {replaceTarget?.source === src.source && (
                          <div className="border-t border-orange-100 bg-orange-50 p-4 space-y-3">
                            <p className="text-xs text-orange-700 font-medium">
                              <Trans i18nKey="admin.knowledge.replace_warning" values={{ count: src.chunkCount, title: src.title || src.source }} components={{ strong: <strong /> }} />
                            </p>
                            {replaceLoadingContent ? (
                              <div className="flex items-center gap-2 py-4 text-xs text-orange-600">
                                <span className="animate-spin inline-block w-3 h-3 border-2 border-orange-400 border-t-transparent rounded-full" />
                                {t('admin.knowledge.replace_loading')}
                              </div>
                            ) : (
                              <>
                                <p className="text-xs text-gray-600">{t('admin.knowledge.replace_edit_hint')}</p>
                                <textarea
                                  value={replaceContent}
                                  onChange={(e) => setReplaceContent(e.target.value)}
                                  placeholder={t('admin.knowledge.replace_placeholder', { title: src.title || src.source })}
                                  rows={12}
                                  maxLength={50000}
                                  className="w-full border border-orange-200 rounded px-3 py-2 text-sm focus:border-orange-400 focus:outline-none resize-y font-mono"
                                />
                                <div className="flex items-center justify-between">
                                  <span className="text-xs text-gray-400">{t('admin.knowledge.replace_char_count', { count: replaceContent.length })}</span>
                                  <button
                                    onClick={() => void handleReplaceDoc()}
                                    disabled={replaceUploading || replaceContent.length < 10}
                                    className="px-4 py-1.5 text-xs bg-orange-600 text-white rounded hover:bg-orange-700 disabled:opacity-50"
                                  >
                                    {replaceUploading ? t('admin.knowledge.doc_submitting') : t('admin.knowledge.doc_submit')}
                                  </button>
                                </div>
                              </>
                            )}
                            {replaceMsg && (
                              <p className={`text-xs ${replaceMsg.ok ? 'text-green-700' : 'text-red-600'}`}>{replaceMsg.text}</p>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {sourcesTotal > sourcesLimit && (
                  <div className="flex items-center justify-between text-sm text-gray-500 px-1 py-2">
                    <span>{t('admin.pagination.info', { page: sourcesPage, total: Math.max(1, Math.ceil(sourcesTotal / sourcesLimit)) })}</span>
                    <div className="flex items-center gap-2">
                      <Button size="xs" variant="outline" disabled={sourcesPage <= 1} onClick={() => setSourcesPage((p) => Math.max(1, p - 1))}>
                        {t('admin.pagination.previous')}
                      </Button>
                      <Button size="xs" variant="outline" disabled={sourcesPage * sourcesLimit >= sourcesTotal} onClick={() => setSourcesPage((p) => p + 1)}>
                        {t('admin.pagination.next')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ── Catálogo Operacional (T1-02/T1-04) ── */}
            {knowledgeSub === 'catalog' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <h3 className="text-sm font-semibold text-gray-700">{t('admin.knowledge.catalog_title')}</h3>
                      <Tooltip>
                        <TooltipTrigger className="text-gray-400 hover:text-gray-600">
                          <Info className="h-3.5 w-3.5" />
                        </TooltipTrigger>
                        <TooltipContent className="max-w-sm">
                          <Trans i18nKey="admin.knowledge.catalog_tooltip" components={{ strong: <strong /> }} />
                        </TooltipContent>
                      </Tooltip>
                    </div>
                    <p className="text-xs text-gray-400 mt-0.5">{t('admin.knowledge.catalog_help')}</p>
                  </div>
                  <button onClick={() => void loadCatalog()} className="text-xs text-blue-600 hover:underline">{t('common.refresh')}</button>
                </div>

                {catalogSpecialties.length === 0 ? (
                  <div className="bg-white border border-dashed border-gray-300 rounded-lg p-8 text-center text-gray-400 text-sm">
                    {t('admin.knowledge.catalog_empty')}
                  </div>
                ) : (
                  <div className="bg-white rounded-lg border border-gray-200 divide-y divide-gray-100">
                    {catalogSpecialties.map((specialty) => (
                      <div key={specialty.id} className="flex items-center justify-between px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className={`text-sm ${specialty.active ? 'text-gray-900' : 'text-gray-400 line-through'}`}>{specialty.name}</span>
                          {!specialty.active && <Badge className="bg-gray-100 text-gray-500">{t('admin.knowledge.catalog_inactive_badge')}</Badge>}
                        </div>
                        <Button
                          size="sm"
                          variant={specialty.active ? 'outline' : 'default'}
                          disabled={catalogUpdating === specialty.id}
                          onClick={() => void handleToggleSpecialty(specialty)}
                        >
                          {catalogUpdating === specialty.id ? '…' : specialty.active ? t('admin.knowledge.catalog_deactivate') : t('admin.knowledge.catalog_activate')}
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
                {canManageCatalog && <CatalogOffersPanel key={tenant} tenant={tenant} />}
                {canManageCatalog && (
                  <ProfessionalCalendarConnectionsPanel
                    key={`calendar-${tenant}`}
                    tenant={tenant}
                    callback={calendarCallback ?? undefined}
                  />
                )}
              </div>
            )}
          </div>
        )}

        {/* ── Pacientes ─────────────────────────────────────────────────── */}
        {tab === 'patients' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-700">
                {t('admin.patients.title', { count: patients.length })}
              </h2>
              <span className="text-xs text-gray-400">{t('admin.patients.masked_phone_note')}</span>
            </div>

            {patientDeleteMsg && (
              <div className={`text-sm px-4 py-2 rounded border ${patientDeleteMsg.startsWith('Erro') ? 'bg-red-50 border-red-200 text-red-700' : 'bg-green-50 border-green-200 text-green-700'}`}>
                {patientDeleteMsg}
              </div>
            )}

{loading && <p className="text-sm text-gray-400">{t('common.loading')}</p>}

            {!loading && patients.length === 0 && (
              <div className="bg-white border border-dashed border-gray-300 rounded-lg p-8 text-center text-gray-400 text-sm">
                {t('admin.patients.empty')}<br />
                {t('admin.patients.empty_hint')}
              </div>
            )}

            {!loading && patients.length > 0 && (
              <div className="bg-white rounded-lg border border-gray-200 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      {[t('admin.patients.col_name'), t('admin.patients.col_phone'), t('admin.patients.col_unit'), t('admin.patients.col_appointments'), t('admin.patients.col_last_visit'), t('admin.patients.col_actions')].map((h) => (
                        <th key={h} className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wide whitespace-nowrap">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {patients.map((p) => (
                      <tr key={p.telefone} className="hover:bg-gray-50">
                        <td className="px-3 py-2 font-medium text-gray-800">{p.nome}</td>
                        <td className="px-3 py-2 text-gray-500 font-mono text-xs">{p.telefone}</td>
                        <td className="px-3 py-2 text-gray-600">{p.unidadeHabitual ?? '—'}</td>
                        <td className="px-3 py-2 text-center text-gray-600">{p.totalConsultas}</td>
                        <td className="px-3 py-2 text-gray-500 whitespace-nowrap">{p.ultimaConsulta ?? '—'}</td>
                        <td className="px-3 py-2">
                          <AlertDialog>
                            <AlertDialogTrigger>
                              <Button
                                size="xs"
                                variant="destructive"
                                disabled={patientDeleting === p.telefone}
                              >
                                {patientDeleting === p.telefone ? t('admin.patients.deleting') : t('admin.patients.delete_gdpr')}
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>{t('admin.patients.delete_confirm_title')}</AlertDialogTitle>
                                <AlertDialogDescription>
                                  {t('admin.patients.delete_confirm_desc', { phone: p.telefone })}
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogClose>{t('common.cancel')}</AlertDialogClose>
                                <Button
                                  variant="destructive"
                                  size="sm"
                                  onClick={() => void handleGdprDelete(p.telefone)}
                                >
                                  {t('admin.patients.delete_confirm_action')}
                                </Button>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {patientsTotal > patientsLimit && (
              <div className="flex items-center justify-between text-sm text-gray-500 px-1 py-2">
                <span>{t('admin.pagination.info', { page: patientsPage, total: Math.max(1, Math.ceil(patientsTotal / patientsLimit)) })}</span>
                <div className="flex items-center gap-2">
                  <Button size="xs" variant="outline" disabled={patientsPage <= 1} onClick={() => setPatientsPage((p) => Math.max(1, p - 1))}>
                    {t('admin.pagination.previous')}
                  </Button>
                  <Button size="xs" variant="outline" disabled={patientsPage * patientsLimit >= patientsTotal} onClick={() => setPatientsPage((p) => p + 1)}>
                    {t('admin.pagination.next')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Ausências de profissionais (F2) ─────────────────────────────── */}
        {tab === 'absences' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-700">{tabLabels.absences} — {absences.length}</h2>
            </div>

            {absenceActionMsg && (
              <div className={`text-sm px-4 py-2 rounded border ${absenceActionMsg.startsWith('Erro') ? 'bg-red-50 border-red-200 text-red-700' : 'bg-green-50 border-green-200 text-green-700'}`}>
                {absenceActionMsg}
              </div>
            )}

            <form onSubmit={(e) => void handleCreateAbsence(e)} className="bg-white rounded-lg border border-gray-200 p-4 flex flex-wrap items-end gap-3">
              <div className="min-w-55">
                <label htmlFor="new-absence-professional" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.absences.form_professional_label')}</label>
                <Select value={newAbsenceProfessionalId} onValueChange={(v) => setNewAbsenceProfessionalId(v ?? '')}>
                  <SelectTrigger id="new-absence-professional">
                    <SelectValue placeholder={t('admin.absences.form_professional_placeholder')} />
                  </SelectTrigger>
                  <SelectContent>
                    {catalogProfessionals.map((p) => (
                      <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label htmlFor="new-absence-date-from" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.absences.form_date_from_label')}</label>
                <Input
                  id="new-absence-date-from"
                  type="date"
                  value={newAbsenceDateFrom}
                  onChange={(e) => setNewAbsenceDateFrom(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="new-absence-date-to" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.absences.form_date_to_label')}</label>
                <Input
                  id="new-absence-date-to"
                  type="date"
                  value={newAbsenceDateTo}
                  onChange={(e) => setNewAbsenceDateTo(e.target.value)}
                />
              </div>
              <div className="flex-1 min-w-45">
                <label htmlFor="new-absence-reason" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.absences.form_reason_label')}</label>
                <Input
                  id="new-absence-reason"
                  type="text"
                  value={newAbsenceReason}
                  onChange={(e) => setNewAbsenceReason(e.target.value)}
                  placeholder={t('admin.absences.form_reason_placeholder')}
                />
              </div>
              <Button type="submit" disabled={creatingAbsence || !newAbsenceProfessionalId || !newAbsenceDateFrom || !newAbsenceDateTo}>
                {creatingAbsence ? t('admin.absences.form_submitting') : t('admin.absences.form_submit')}
              </Button>
            </form>

            {loading && <p className="text-sm text-gray-400">{t('common.loading')}</p>}

            {!loading && absences.length === 0 && (
              <div className="bg-white border border-dashed border-gray-300 rounded-lg p-8 text-center text-gray-400 text-sm">
                {t('admin.absences.empty')}
              </div>
            )}

            {!loading && absences.length > 0 && (
              <div className="bg-white rounded-lg border border-gray-200 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      {[t('admin.absences.col_professional'), t('admin.absences.col_date_from'), t('admin.absences.col_date_to'), t('admin.absences.col_reason'), t('admin.absences.col_created_by'), t('admin.absences.col_actions')].map((h) => (
                        <th key={h} className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wide whitespace-nowrap">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {absences.map((a) => (
                      <tr key={a.id} className="hover:bg-gray-50">
                        <td className="px-3 py-2 font-medium text-gray-800">{a.professionalName}</td>
                        <td className="px-3 py-2 text-gray-500 whitespace-nowrap">{a.dateFrom}</td>
                        <td className="px-3 py-2 text-gray-500 whitespace-nowrap">{a.dateTo}</td>
                        <td className="px-3 py-2 text-gray-500">{a.reason ?? '—'}</td>
                        <td className="px-3 py-2 text-gray-500 whitespace-nowrap">{a.createdBy}</td>
                        <td className="px-3 py-2">
                          <AlertDialog>
                            <AlertDialogTrigger>
                              <Button
                                size="xs"
                                variant="destructive"
                                disabled={absenceDeleting === a.id}
                              >
                                {absenceDeleting === a.id ? t('admin.absences.deleting') : t('admin.absences.delete')}
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>{t('admin.absences.delete_confirm_title')}</AlertDialogTitle>
                                <AlertDialogDescription>
                                  {t('admin.absences.delete_confirm_desc', { professional: a.professionalName, dateFrom: a.dateFrom, dateTo: a.dateTo })}
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogClose>{t('common.cancel')}</AlertDialogClose>
                                <Button
                                  variant="destructive"
                                  size="sm"
                                  onClick={() => void handleDeleteAbsence(a)}
                                >
                                  {t('admin.absences.delete_confirm_action')}
                                </Button>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {absencesTotal > absencesLimit && (
              <div className="flex items-center justify-between text-sm text-gray-500 px-1 py-2">
                <span>{t('admin.pagination.info', { page: absencesPage, total: Math.max(1, Math.ceil(absencesTotal / absencesLimit)) })}</span>
                <div className="flex items-center gap-2">
                  <Button size="xs" variant="outline" disabled={absencesPage <= 1} onClick={() => setAbsencesPage((p) => Math.max(1, p - 1))}>
                    {t('admin.pagination.previous')}
                  </Button>
                  <Button size="xs" variant="outline" disabled={absencesPage * absencesLimit >= absencesTotal} onClick={() => setAbsencesPage((p) => p + 1)}>
                    {t('admin.pagination.next')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Pagamentos ────────────────────────────────────────────────── */}
        {tab === 'payments' && (
          <PaymentsTab key={paymentsKey} tenant={tenant} locale={locale} />
        )}

        {/* ── Utilizadores ──────────────────────────────────────────────── */}
        {tab === 'users' && isSuperAdmin && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-700">{tabLabels.users} — {adminUsers.length}</h2>
            </div>

            {userActionMsg && (
              <div className={`text-sm px-4 py-2 rounded border ${userActionMsg.startsWith('Erro') ? 'bg-red-50 border-red-200 text-red-700' : 'bg-green-50 border-green-200 text-green-700'}`}>
                {userActionMsg}
              </div>
            )}

            <form onSubmit={(e) => void handleCreateUser(e)} noValidate className="bg-white rounded-lg border border-gray-200 p-4 flex flex-wrap items-end gap-3">
              <div className="flex-1 min-w-55">
                <label htmlFor="new-user-name" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.users.create_name_label')}</label>
                <Input
                  id="new-user-name"
                  type="text"
                  value={newUserName}
                  onChange={(e) => setNewUserName(e.target.value)}
                  placeholder={t('admin.users.create_name_placeholder')}
                />
              </div>
              <div className="flex-1 min-w-55">
                <label htmlFor="new-user-email" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.users.create_email_label')}</label>
                <Input
                  id="new-user-email"
                  type="email"
                  value={newUserEmail}
                  onChange={(e) => setNewUserEmail(e.target.value)}
                  placeholder="nome@exemplo.com"
                />
              </div>
              <div className="min-w-50">
                <label htmlFor="new-user-role" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.users.create_role_label')}</label>
                <Select value={newUserRole} onValueChange={(v) => setNewUserRole(v as AdminUserRole)}>
                  <SelectTrigger id="new-user-role">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="knowledge_manager">{t('admin.users.role_knowledge_manager')}</SelectItem>
                    <SelectItem value="super_admin">{t('admin.users.role_super_admin')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button type="submit" disabled={creatingUser || !newUserName.trim() || !newUserEmail}>
                {creatingUser ? t('admin.users.create_submitting') : t('admin.users.add_user')}
              </Button>
            </form>

            {editingUser && (
              <AlertDialog open onOpenChange={(open) => { if (!open) setEditingUser(null) }}>
                <AlertDialogContent>
                  <form onSubmit={(e) => void handleEditUserName(e)}>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{t('admin.users.edit_name_title')}</AlertDialogTitle>
                      <AlertDialogDescription>{t('admin.users.edit_name_desc', { email: editingUser.email })}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <div className="py-3">
                      <label htmlFor="edit-user-name" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.users.create_name_label')}</label>
                      <Input
                        id="edit-user-name"
                        value={editUserName}
                        onChange={(e) => setEditUserName(e.target.value)}
                        placeholder={t('admin.users.create_name_placeholder')}
                        autoFocus
                        required
                      />
                    </div>
                    <AlertDialogFooter>
                      <AlertDialogClose>{t('common.cancel')}</AlertDialogClose>
                      <Button type="submit" disabled={editUserSubmitting || !editUserName.trim()}>
                        {editUserSubmitting ? t('admin.users.create_submitting') : t('common.save')}
                      </Button>
                    </AlertDialogFooter>
                  </form>
                </AlertDialogContent>
              </AlertDialog>
            )}

            {loading && <p className="text-sm text-gray-400">{t('common.loading')}</p>}

            {!loading && adminUsers.length === 0 && (
              <div className="bg-white border border-dashed border-gray-300 rounded-lg p-8 text-center text-gray-400 text-sm">
                {t('admin.users.empty')}
              </div>
            )}

            {!loading && adminUsers.length > 0 && (
              <div className="bg-white rounded-lg border border-gray-200 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      {[t('admin.users.col_name'), t('admin.users.col_email'), t('admin.users.col_role'), t('admin.users.col_status'), t('admin.users.col_created'), t('admin.users.col_last_login'), t('admin.users.col_actions')].map((h) => (
                        <th key={h} className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wide whitespace-nowrap">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {adminUsers.map((u) => (
                      <tr key={u.id} className="hover:bg-gray-50">
                        <td className="px-3 py-2 font-medium text-gray-800">
                          <div className="flex items-center gap-1.5">
                            <span>{u.name}</span>
                            <IconActionButton
                              icon={Pencil}
                              label={t('admin.users.edit_name')}
                              color="gray"
                              disabled={userActing === u.id}
                              onClick={() => openEditUserName(u)}
                            />
                          </div>
                        </td>
                        <td className="px-3 py-2 text-gray-500">{u.email}</td>
                        <td className="px-3 py-2">
                          <Select
                            value={u.role}
                            onValueChange={(v) => void handleChangeUserRole(u, v as AdminUserRole)}
                          >
                            <SelectTrigger className="w-47.5" disabled={userActing === u.id}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="knowledge_manager">{t('admin.users.role_knowledge_manager')}</SelectItem>
                              <SelectItem value="super_admin">{t('admin.users.role_super_admin')}</SelectItem>
                            </SelectContent>
                          </Select>
                        </td>
                        <td className="px-3 py-2">
                          <Badge variant={u.active ? 'default' : 'outline'}>
                            {u.active ? t('admin.users.status_active') : t('admin.users.status_inactive')}
                          </Badge>
                        </td>
                        <td className="px-3 py-2 text-gray-500 whitespace-nowrap">{new Date(u.createdAt).toLocaleDateString(locale)}</td>
                        <td className="px-3 py-2 text-gray-500 whitespace-nowrap">
                          {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString(locale) : t('admin.users.never_logged_in')}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={userActing === u.id}
                              onClick={() => void handleToggleUserActive(u)}
                            >
                              {u.active ? t('admin.users.deactivate') : t('admin.users.activate')}
                            </Button>
                            <AlertDialog>
                              <AlertDialogTrigger>
                                <Button
                                  size="xs"
                                  variant="destructive"
                                  disabled={userActing === u.id}
                                >
                                  {userActing === u.id ? t('admin.users.deleting') : t('admin.users.delete')}
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>{t('admin.users.delete_confirm_title')}</AlertDialogTitle>
                                  <AlertDialogDescription>
                                    {t('admin.users.delete_confirm_desc', { name: u.name })}
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogClose>{t('common.cancel')}</AlertDialogClose>
                                  <Button
                                    variant="destructive"
                                    size="sm"
                                    onClick={() => void handleDeleteUser(u)}
                                  >
                                    {t('admin.users.delete_confirm_action')}
                                  </Button>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {usersTotal > usersLimit && (
              <div className="flex items-center justify-between text-sm text-gray-500 px-1 py-2">
                <span>{t('admin.pagination.info', { page: usersPage, total: Math.max(1, Math.ceil(usersTotal / usersLimit)) })}</span>
                <div className="flex items-center gap-2">
                  <Button size="xs" variant="outline" disabled={usersPage <= 1} onClick={() => setUsersPage((p) => Math.max(1, p - 1))}>
                    {t('admin.pagination.previous')}
                  </Button>
                  <Button size="xs" variant="outline" disabled={usersPage * usersLimit >= usersTotal} onClick={() => setUsersPage((p) => p + 1)}>
                    {t('admin.pagination.next')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Audit Log ──────────────────────────────────────────────────── */}
        {tab === 'audit' && isSuperAdmin && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-700">{tabLabels.audit} — {auditTotal}</h2>
            </div>

            <div className="bg-white rounded-lg border border-gray-200 p-4 flex flex-wrap items-end gap-3">
              <div className="w-70">
                <label htmlFor="audit-filter-action" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.audit.filter_action')}</label>
                <Select
                  value={auditFilterAction || 'all'}
                  onValueChange={(v) => { setAuditPage(1); setAuditFilterAction(v === 'all' ? '' : (v as AuditAction)) }}
                >
                  <SelectTrigger id="audit-filter-action" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('admin.audit.filter_action_all')}</SelectItem>
                    {AUDIT_ACTIONS.map((action) => (
                      <SelectItem key={action} value={action}>{t(`admin.audit.action_${action}`)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex-1 min-w-45">
                <label htmlFor="audit-filter-actor" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.audit.filter_actor')}</label>
                <Input
                  id="audit-filter-actor"
                  value={auditFilterActor}
                  onChange={(e) => { setAuditPage(1); setAuditFilterActor(e.target.value) }}
                  placeholder={t('admin.audit.filter_actor_placeholder')}
                />
              </div>
              <div>
                <label htmlFor="audit-filter-date-from" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.audit.filter_date_from')}</label>
                <Input
                  id="audit-filter-date-from"
                  type="date"
                  value={auditFilterDateFrom}
                  onChange={(e) => { setAuditPage(1); setAuditFilterDateFrom(e.target.value) }}
                />
              </div>
              <div>
                <label htmlFor="audit-filter-date-to" className="block text-xs font-medium text-gray-500 mb-1">{t('admin.audit.filter_date_to')}</label>
                <Input
                  id="audit-filter-date-to"
                  type="date"
                  value={auditFilterDateTo}
                  onChange={(e) => { setAuditPage(1); setAuditFilterDateTo(e.target.value) }}
                />
              </div>
            </div>

            {loading && <p className="text-sm text-gray-400">{t('common.loading')}</p>}

            {!loading && auditEntries.length === 0 && (
              <div className="bg-white border border-dashed border-gray-300 rounded-lg p-8 text-center text-gray-400 text-sm">
                {t('admin.audit.empty')}
              </div>
            )}

            {!loading && auditEntries.length > 0 && (
              <>
                <div className="bg-white rounded-lg border border-gray-200 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 border-b border-gray-200">
                      <tr>
                        {[t('admin.audit.col_date'), t('admin.audit.col_action'), t('admin.audit.col_actor'), t('admin.audit.col_source'), t('admin.audit.col_details')].map((h) => (
                          <th key={h} className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wide whitespace-nowrap">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {auditEntries.map((entry) => (
                        <tr key={entry._id} className="hover:bg-gray-50 align-top">
                          <td className="px-3 py-2 text-gray-500 whitespace-nowrap">
                            <div>{new Date(entry.createdAt).toLocaleDateString(locale)}</div>
                            <div className="text-xs text-gray-400">{new Date(entry.createdAt).toLocaleTimeString(locale)}</div>
                          </td>
                          <td className="px-3 py-2"><Badge variant="outline">{t(`admin.audit.action_${entry.action}`)}</Badge></td>
                          <td className="px-3 py-2 text-gray-800 max-w-40 truncate" title={entry.actor}>{entry.actor}</td>
                          <td className="px-3 py-2 text-gray-500 max-w-40 truncate" title={entry.source}>{entry.source}</td>
                          <td className="px-3 py-2 text-gray-400 font-mono text-xs max-w-75 truncate" title={JSON.stringify(entry.details)}>
                            {JSON.stringify(entry.details)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex items-center justify-between text-sm text-gray-500">
                  <span>{t('admin.audit.pagination_info', { page: auditPage, total: Math.max(1, Math.ceil(auditTotal / auditLimit)) })}</span>
                  <div className="flex items-center gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={auditPage <= 1}
                      onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                    >
                      {t('admin.audit.previous_page')}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={auditPage * auditLimit >= auditTotal}
                      onClick={() => setAuditPage((p) => p + 1)}
                    >
                      {t('admin.audit.next_page')}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
        </main>
        <footer className="pb-4">
          <AppFooter />
        </footer>
      </SidebarInset>
    </SidebarProvider>
  )
}

// ─── Analytics ────────────────────────────────────────────────────────────────

const APPT_STATUS_COLOR: Record<string, string> = {
  active: 'bg-blue-50 text-blue-700 border-blue-200',
  attended: 'bg-green-50 text-green-700 border-green-200',
  no_show: 'bg-red-50 text-red-700 border-red-200',
  cancelled: 'bg-gray-50 text-gray-500 border-gray-200',
}

function StatCard({ label, value, sub }: Readonly<{ label: string; value: number | string; sub?: string }>): JSX.Element {
  return (
    <Card>
      <CardContent>
        <p className="text-xs text-gray-500 uppercase tracking-wide font-medium mt-1">{label}</p>
        <p className="text-3xl font-bold text-gray-900 mt-2">{value}</p>
        {sub && <p className="text-xs text-gray-400 mt-1 mb-1">{sub}</p>}
      </CardContent>
    </Card>
  )
}

function BarChart({ data }: Readonly<{ data: Array<{ date: string; count: number }> }>): JSX.Element {
  const { t } = useTranslation()
  const max = Math.max(...data.map((d) => d.count), 1)
  return (
    <div className="bg-white border border-gray-200 rounded-lg p-5">
      <p className="text-xs text-gray-500 uppercase tracking-wide font-medium mb-4">{t('admin.analytics.last_7_days')}</p>
      <div className="flex items-end gap-2 h-24">
        {data.map((d) => (
          <div key={d.date} className="flex-1 flex flex-col items-center gap-1">
            <span className="text-xs text-gray-500">{d.count}</span>
            <div
              className="w-full bg-blue-500 rounded-t"
              style={{ height: `${Math.round((d.count / max) * 80)}px`, minHeight: d.count > 0 ? '4px' : '0' }}
            />
            <span className="text-[10px] text-gray-400 rotate-0">{d.date.slice(5)}</span>
          </div>
        ))}
        {data.length === 0 && (
          <p className="text-sm text-gray-400 w-full text-center py-6">{t('admin.analytics.no_data_7_days')}</p>
        )}
      </div>
    </div>
  )
}

function AnalyticsView({ data }: Readonly<{ data: AnalyticsData }>): JSX.Element {
  const { t } = useTranslation()
  const APPT_STATUS_LABEL: Record<string, string> = {
    active: t('admin.analytics.status_active'),
    attended: t('admin.analytics.status_attended'),
    no_show: t('admin.analytics.status_no_show'),
    cancelled: t('admin.analytics.status_cancelled'),
  }
  const apptTotal = Object.values(data.appointments).reduce((s, v) => s + v, 0)
  const attendedCount = data.appointments['attended'] ?? 0
  const noShowCount = data.appointments['no_show'] ?? 0
  const attendanceRate = apptTotal > 0 ? Math.round((attendedCount / apptTotal) * 100) : 0
  const noShowRate = apptTotal > 0 ? Math.round((noShowCount / apptTotal) * 100) : 0

  return (
    <div className="space-y-6">
      {/* Top stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <StatCard label={t('admin.analytics.total_sessions')} value={data.sessions.total} sub={t('admin.analytics.total_sessions_sub')} />
        <StatCard label={t('admin.analytics.appointments')} value={apptTotal} sub={t('admin.analytics.appointments_sub')} />
        <StatCard label={t('admin.analytics.attendance_rate')} value={`${attendanceRate}%`} sub={t('admin.analytics.attendance_rate_sub', { count: attendedCount })} />
        <StatCard label={t('admin.analytics.no_show_rate')} value={`${noShowRate}%`} sub={t('admin.analytics.no_show_rate_sub', { count: noShowCount })} />
      </div>

      {/* Chart */}
      <BarChart data={data.sessions.last7days} />

      {/* Appointments breakdown + Waitlist */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-white border border-gray-200 rounded-lg p-5">
          <p className="text-xs text-gray-500 uppercase tracking-wide font-medium mb-4">{t('admin.analytics.by_status')}</p>
          <div className="space-y-2">
            {(['active', 'attended', 'no_show', 'cancelled'] as const).map((s) => (
              <div key={s} className="flex items-center justify-between">
                <span className={`text-xs font-medium px-2 py-0.5 rounded border ${APPT_STATUS_COLOR[s]}`}>
                  {APPT_STATUS_LABEL[s]}
                </span>
                <span className="text-sm font-semibold text-gray-700">{data.appointments[s] ?? 0}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white border border-gray-200 rounded-lg p-5 flex flex-col justify-between">
          <p className="text-xs text-gray-500 uppercase tracking-wide font-medium mb-4">{t('admin.analytics.waitlist_entries')}</p>
          <p className="text-4xl font-bold text-yellow-600">{data.waitlistCount}</p>
          <p className="text-xs text-gray-400 mt-1">{t('admin.analytics.waitlist_waiting_sub')}</p>
        </div>
      </div>
    </div>
  )
}

// ─── Action Button ─────────────────────────────────────────────────────────────

const COLOR_MAP: Record<string, string> = {
  green: 'bg-green-50 text-green-700 hover:bg-green-100 border-green-200',
  red: 'bg-red-50 text-red-700 hover:bg-red-100 border-red-200',
  gray: 'bg-gray-50 text-gray-600 hover:bg-gray-100 border-gray-200',
  blue: 'bg-blue-50 text-blue-700 hover:bg-blue-100 border-blue-200',
}

interface IconActionButtonProps {
  icon: LucideIcon
  label: string
  color: string
  disabled: boolean
  onClick: () => void
}

function IconActionButton({ icon: Icon, label, color, disabled, onClick }: Readonly<IconActionButtonProps>): JSX.Element {
  return (
    <Button
      size="icon-xs"
      variant="outline"
      disabled={disabled}
      onClick={onClick}
      title={label}
      aria-label={label}
      className={COLOR_MAP[color] ?? ''}
    >
      <Icon />
    </Button>
  )
}
