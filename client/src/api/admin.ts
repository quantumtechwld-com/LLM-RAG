import { apiFetch, readJsonResponse } from './http'
import type {
  CatalogOffersResponse,
  ManagedCatalogEntity,
  ManagedCatalogOffer,
  ManagedCatalogProfessional,
} from '@shared/types'

export type AppointmentStatus = 'active' | 'attended' | 'no_show' | 'cancelled' | 'pending_payment'
export type NoShowRisk = 'low' | 'medium' | 'high'

export interface FeedbackItem {
  _id: string
  sessionId: string
  rating: 'up' | 'down'
  question: string
  answer: string
  ragChunks: string[]
  markedAsGap: boolean
  createdAt: string
}

export type WhatsAppHandoffStatus = 'bot' | 'waiting_human' | 'human_active'
export interface WhatsAppConversationMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
  senderType?: 'patient' | 'bot' | 'human'
  actor?: string
  audioTranscribed?: boolean
  createdAt?: string
  clientMessageId?: string
  deliveryStatus?: 'pending' | 'sent' | 'failed' | 'delivery_unknown'
  deliveryErrorCode?: string
}
export interface WhatsAppConversation {
  sessionId: string
  tenantSlug: string
  phone: string
  handoffStatus: WhatsAppHandoffStatus
  handoffPausedUntil?: string
  handoffAssignedTo?: string
  handoffSummary?: { intent?: string; collectedData?: Record<string, string>; transferReason?: string }
  messages?: WhatsAppConversationMessage[]
  lastMessage?: WhatsAppConversationMessage
  updatedAt: string
}

export async function fetchWhatsAppConversations(tenant: string, status?: WhatsAppHandoffStatus, signal?: AbortSignal): Promise<{ conversations: WhatsAppConversation[]; total: number }> {
  const query = status ? `?status=${encodeURIComponent(status)}` : ''
  const res = await apiFetch(tenant, `/api/admin/${tenant}/conversations${query}`, 'admin', { signal })
  if (!res.ok) throw new Error(`Erro ao carregar atendimentos: ${res.status}`)
  return (await res.json()) as { conversations: WhatsAppConversation[]; total: number }
}

export async function fetchWhatsAppConversation(tenant: string, sessionId: string, signal?: AbortSignal): Promise<WhatsAppConversation> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/conversations/${encodeURIComponent(sessionId)}`, 'admin', { signal })
  if (!res.ok) throw new Error(`Erro ao carregar conversa: ${res.status}`)
  return ((await res.json()) as { conversation: WhatsAppConversation }).conversation
}

export async function claimWhatsAppConversation(tenant: string, sessionId: string): Promise<void> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/conversations/${encodeURIComponent(sessionId)}/claim`, 'admin', { method: 'POST' })
  if (!res.ok) throw new Error(`Erro ao assumir atendimento: ${res.status}`)
}

export async function resumeWhatsAppBot(tenant: string, sessionId: string): Promise<void> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/conversations/${encodeURIComponent(sessionId)}/resume-bot`, 'admin', { method: 'POST' })
  if (!res.ok) throw new Error(`Erro ao retomar bot: ${res.status}`)
}

export async function sendWhatsAppHumanMessage(tenant: string, sessionId: string, body: string, idempotencyKey: string): Promise<void> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/conversations/${encodeURIComponent(sessionId)}/messages`, 'admin', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body, idempotencyKey }),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(data?.error?.message ?? `Erro ao enviar mensagem: ${res.status}`)
  }
}

export interface AppointmentOfferSnapshot {
  unitName: string
  specialtyName: string
  professionalName: string
  serviceName: string
}

export interface Appointment {
  _id: string
  paciente: string
  date: string
  time: string
  telefone?: string
  shortCode?: string
  unidade?: string
  unitId?: string
  specialtyId?: string
  professionalId?: string
  serviceId?: string
  offerSnapshot?: AppointmentOfferSnapshot
  status: AppointmentStatus
  noShowScore?: number
  noShowRisk?: NoShowRisk
  noShowFactors?: string[]
  createdAt: string
}

export interface WaitlistEntry {
  id: string
  paciente: string
  telefone: string
  dataPref?: string
  specialtyName?: string
  status: 'waiting' | 'notified' | 'booked' | 'cancelled'
  humanFollowUpRequired: boolean
  createdAt: string
}

export interface AnalyticsData {
  sessions: {
    total: number
    last7days: Array<{ date: string; count: number }>
  }
  appointments: Record<string, number>
  waitlistCount: number
}

export interface AppointmentsPage {
  appointments: Appointment[]
  total: number
  page: number
  limit: number
}

export async function fetchAppointments(
  tenant: string,
  filters: { dateFrom?: string; dateTo?: string; status?: string } = {},
  pagination: { page: number; limit: number } = { page: 1, limit: 20 },
): Promise<AppointmentsPage> {
  const params = new URLSearchParams()
  if (filters.dateFrom) params.set('dateFrom', filters.dateFrom)
  if (filters.dateTo)   params.set('dateTo',   filters.dateTo)
  if (filters.status)   params.set('status',   filters.status)
  params.set('page', String(pagination.page))
  params.set('limit', String(pagination.limit))

  const res = await apiFetch(tenant, `/api/admin/${tenant}/appointments?${params.toString()}`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar consultas: ${res.status}`)
  return (await res.json()) as AppointmentsPage
}

export async function patchAppointmentStatus(
  tenant: string,
  id: string,
  status: AppointmentStatus,
  notify?: boolean,
): Promise<void> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/appointments/${id}/status`, 'admin', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, ...(notify !== undefined ? { notify } : {}) }),
  })
  if (!res.ok) throw new Error(`Erro ao actualizar status: ${res.status}`)
}

export interface WaitlistPage {
  entries: WaitlistEntry[]
  total: number
  page: number
  limit: number
}

export async function fetchWaitlist(
  tenant: string,
  pagination: { page: number; limit: number } = { page: 1, limit: 20 },
): Promise<WaitlistPage> {
  const params = new URLSearchParams()
  params.set('page', String(pagination.page))
  params.set('limit', String(pagination.limit))
  const res = await apiFetch(tenant, `/api/admin/${tenant}/waitlist?${params.toString()}`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar fila de espera: ${res.status}`)
  return (await res.json()) as WaitlistPage
}

export async function cancelWaitlistEntry(tenant: string, id: string): Promise<void> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/waitlist/${id}`, 'admin', {
    method: 'DELETE',
  })
  if (!res.ok) throw new Error(`Erro ao cancelar entrada da fila de espera: ${res.status}`)
}

export async function notifyWaitlistEntry(
  tenant: string,
  id: string,
  details: { data: string; hora: string },
): Promise<void> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/waitlist/${id}/notify`, 'admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(details),
  })
  if (!res.ok) throw new Error(`Erro ao notificar entrada da fila de espera: ${res.status}`)
}

export async function fetchAnalytics(tenant: string): Promise<AnalyticsData> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/analytics`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar analytics: ${res.status}`)
  return (await res.json()) as AnalyticsData
}

export async function fetchAnalyticsSummary(tenant: string, lang = 'pt'): Promise<string> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/analytics/summary?lang=${lang}`, 'admin')
  if (!res.ok) throw new Error(`Erro ao gerar análise: ${res.status}`)
  return ((await res.json()) as { summary: string }).summary
}

export interface FeedbackPage {
  items: FeedbackItem[]
  total: number
  page: number
  limit: number
}

export async function fetchFeedback(
  tenant: string,
  filters: { onlyGaps?: boolean; rating?: 'up' | 'down' } = {},
  pagination: { page: number; limit: number } = { page: 1, limit: 20 },
): Promise<FeedbackPage> {
  const params = new URLSearchParams()
  if (filters.onlyGaps) params.set('onlyGaps', 'true')
  if (filters.rating) params.set('rating', filters.rating)
  params.set('page', String(pagination.page))
  params.set('limit', String(pagination.limit))
  const res = await apiFetch(tenant, `/api/feedback/${tenant}?${params.toString()}`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar feedback: ${res.status}`)
  return (await res.json()) as FeedbackPage
}

export async function markFeedbackGap(tenant: string, id: string): Promise<void> {
  const res = await apiFetch(tenant, `/api/feedback/${tenant}/${id}/gap`, 'admin', { method: 'PATCH' })
  if (!res.ok) throw new Error(`Erro ao marcar gap: ${res.status}`)
}

// ─── Knowledge / Tabela de Preços ─────────────────────────────────────────────

export interface PriceRow {
  especialidade: string
  particular: string
  adse?: string
  seguro?: string
  notas?: string
}

export async function fetchPriceTable(tenant: string): Promise<PriceRow[]> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/prices`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar tabela de preços: ${res.status}`)
  const data = (await res.json()) as { rows: PriceRow[] }
  return data.rows
}

export async function savePriceTable(tenant: string, rows: PriceRow[]): Promise<void> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/prices`, 'admin', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows }),
  })
  if (!res.ok) throw new Error(`Erro ao guardar tabela de preços: ${res.status}`)
}

// ─── Knowledge / Catálogo Operacional (T1-04) ─────────────────────────────────

export interface CatalogSpecialty {
  id: string
  name: string
  active: boolean
}

export async function fetchCatalogSpecialties(tenant: string): Promise<CatalogSpecialty[]> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/catalog/specialties`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar catálogo: ${res.status}`)
  const data = (await res.json()) as { specialties: CatalogSpecialty[] }
  return data.specialties
}

export async function setCatalogSpecialtyActive(tenant: string, id: string, active: boolean): Promise<void> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/catalog/specialties/${id}`, 'admin', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ active }),
  })
  if (!res.ok) throw new Error(`Erro ao actualizar especialidade: ${res.status}`)
}

export type CatalogOffer = ManagedCatalogOffer
export type CatalogEntityOption = ManagedCatalogEntity
export type CatalogOfferProfessionalOption = ManagedCatalogProfessional
export type CatalogOfferAdminData = CatalogOffersResponse
export type ReturnEligibilityRole = CatalogOffer['returnEligibilityRole']
export type CatalogOfferInput = Omit<CatalogOffer, 'id' | 'active'>

export async function fetchCatalogOffers(tenant: string): Promise<CatalogOfferAdminData> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/catalog/offers`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar ofertas: ${res.status}`)
  return (await res.json()) as CatalogOfferAdminData
}

export async function createCatalogOffer(tenant: string, offer: CatalogOfferInput): Promise<void> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/catalog/offers`, 'admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(offer),
  })
  if (!res.ok) throw new Error(`Erro ao criar oferta: ${res.status}`)
}

export async function updateCatalogOffer(
  tenant: string,
  id: string,
  changes: Partial<CatalogOfferInput> | { active: boolean },
): Promise<void> {
  const res = await apiFetch(
    tenant,
    `/api/knowledge/${tenant}/catalog/offers/${encodeURIComponent(id)}`,
    'admin',
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(changes),
    },
  )
  if (!res.ok) throw new Error(`Erro ao actualizar oferta: ${res.status}`)
}

// ─── Knowledge / Documentos ───────────────────────────────────────────────────

export interface DocDraft {
  source: string
  title: string
  chunkCount: number
  uploadedBy: string
  version: number
  createdAt: string
  preview?: string
}

export interface ActiveSource {
  source: string
  title: string
  chunkCount: number
  updatedAt: string
  preview?: string
}

export async function uploadDoc(
  tenant: string,
  title: string,
  content: string,
  replaceSource?: string,
): Promise<{ source: string; chunkCount: number }> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/docs`, 'admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, content, ...(replaceSource ? { replaceSource } : {}) }),
  })
  if (res.status === 422) {
    const data = (await res.json()) as { error: { message: string; matches?: string[] } }
    throw new Error(data.error.message)
  }
  if (!res.ok) throw new Error(`Erro ao submeter documento: ${res.status}`)
  return res.json() as Promise<{ source: string; chunkCount: number }>
}

export interface ActiveSourcesPage {
  sources: ActiveSource[]
  total: number
  page: number
  limit: number
}

export async function fetchActiveSources(
  tenant: string,
  pagination: { page: number; limit: number } = { page: 1, limit: 20 },
): Promise<ActiveSourcesPage> {
  const params = new URLSearchParams()
  params.set('page', String(pagination.page))
  params.set('limit', String(pagination.limit))
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/docs/sources?${params.toString()}`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar fontes: ${res.status}`)
  return (await res.json()) as ActiveSourcesPage
}

/**
 * Returns the full concatenated text of all published chunks for a source.
 * Used by the "Substituir" flow to pre-populate the edit textarea.
 */
export async function fetchSourceContent(tenant: string, source: string): Promise<string> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/docs/${encodeURIComponent(source)}/content`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar conteúdo: ${res.status}`)
  const data = (await res.json()) as { content: string }
  return data.content
}

/**
 * Returns the full concatenated text of all DRAFT chunks for a source.
 * Used in draft review so the knowledge_manager can read all content before approving.
 */
export async function fetchDraftContent(tenant: string, source: string): Promise<string> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/docs/${encodeURIComponent(source)}/draft-content`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar rascunho: ${res.status}`)
  const data = (await res.json()) as { content: string }
  return data.content
}

// ─── Pacientes (perfis cross-session) ────────────────────────────────────────

export interface PatientProfile {
  telefone: string        // masked: "+*** *** *** XXXX"
  nome: string
  unidadeHabitual?: string
  totalConsultas: number
  ultimaConsulta?: string
  ultimaUnidade?: string
  createdAt: string
  updatedAt: string
}

export interface GdprDeleteResult {
  deleted: {
    appointments: number
    profile: number
    waitlist: number
    feedback: number
  }
}

export interface PatientsPage {
  profiles: PatientProfile[]
  total: number
  page: number
  limit: number
}

export async function fetchPatients(
  tenant: string,
  pagination: { page: number; limit: number } = { page: 1, limit: 20 },
): Promise<PatientsPage> {
  const params = new URLSearchParams()
  params.set('page', String(pagination.page))
  params.set('limit', String(pagination.limit))
  const res = await apiFetch(tenant, `/api/admin/${tenant}/patients?${params.toString()}`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar pacientes: ${res.status}`)
  return (await res.json()) as PatientsPage
}

export async function deletePatientGdpr(
  tenant: string,
  telefone: string,
): Promise<GdprDeleteResult> {
  const encoded = encodeURIComponent(telefone)
  const res = await apiFetch(tenant, `/api/admin/${tenant}/gdpr/${encoded}`, 'admin', { method: 'DELETE' })
  if (!res.ok) throw new Error(`Erro ao apagar dados: ${res.status}`)
  return (await res.json()) as GdprDeleteResult
}

export interface DocDraftsPage {
  drafts: DocDraft[]
  total: number
  page: number
  limit: number
}

export async function fetchDocDrafts(
  tenant: string,
  pagination: { page: number; limit: number } = { page: 1, limit: 20 },
): Promise<DocDraftsPage> {
  const params = new URLSearchParams()
  params.set('page', String(pagination.page))
  params.set('limit', String(pagination.limit))
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/docs/drafts?${params.toString()}`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar rascunhos: ${res.status}`)
  return (await res.json()) as DocDraftsPage
}

export async function approveDoc(tenant: string, source: string): Promise<{ published: number; gapsInvalidated: number }> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/docs/${source}/approve`, 'admin', { method: 'POST' })
  if (!res.ok) throw new Error(`Erro ao aprovar documento: ${res.status}`)
  return res.json() as Promise<{ published: number; gapsInvalidated: number }>
}

export async function rejectDoc(tenant: string, source: string): Promise<void> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/docs/${source}/reject`, 'admin', { method: 'POST' })
  if (!res.ok) throw new Error(`Erro ao rejeitar documento: ${res.status}`)
}

export interface PreviewChunk {
  text: string
  score: number
}

export async function previewDoc(
  tenant: string,
  source: string,
  query: string,
): Promise<PreviewChunk[]> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/docs/${source}/preview`, 'admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  })
  if (!res.ok) throw new Error(`Erro ao testar query: ${res.status}`)
  const data = (await res.json()) as { chunks: PreviewChunk[] }
  return data.chunks
}

// ─── F1a — Users & Roles ──────────────────────────────────────────────────────

export type AdminUserRole = 'knowledge_manager' | 'super_admin'

export interface AdminUser {
  id: string
  email: string
  name: string
  role: AdminUserRole
  active: boolean
  createdAt: string
  lastLoginAt?: string
}

export interface UsersPage {
  users: AdminUser[]
  total: number
  page: number
  limit: number
}

export async function fetchUsers(
  tenant: string,
  pagination: { page: number; limit: number } = { page: 1, limit: 20 },
): Promise<UsersPage> {
  const params = new URLSearchParams()
  params.set('page', String(pagination.page))
  params.set('limit', String(pagination.limit))
  const res = await apiFetch(tenant, `/api/admin/${tenant}/users?${params.toString()}`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar utilizadores: ${res.status}`)
  return (await res.json()) as UsersPage
}

export async function createAdminUser(tenant: string, name: string, email: string, role: AdminUserRole): Promise<AdminUser> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/users`, 'admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, role }),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(data?.error?.message ?? `Erro ao criar utilizador: ${res.status}`)
  }
  const data = (await res.json()) as { user: AdminUser }
  return data.user
}

export async function updateAdminUser(
  tenant: string,
  id: string,
  changes: Partial<Pick<AdminUser, 'role' | 'active' | 'name'>>,
): Promise<AdminUser> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/users/${id}`, 'admin', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(changes),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(data?.error?.message ?? `Erro ao actualizar utilizador: ${res.status}`)
  }
  const data = (await res.json()) as { user: AdminUser }
  return data.user
}

export async function deleteAdminUser(tenant: string, id: string): Promise<void> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/users/${id}`, 'admin', { method: 'DELETE' })
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(data?.error?.message ?? `Erro ao remover utilizador: ${res.status}`)
  }
}

// ─── F1 — Audit log + filtros ────────────────────────────────────────────────

export type AuditAction =
  | 'upload'
  | 'approve'
  | 'reject'
  | 'appointment_attended'
  | 'return_grant_created'
  | 'return_grant_consumed'
  | 'catalog_update'
  | 'user_created'
  | 'user_updated'
  | 'user_deleted'
  | 'gdpr_delete'
  | 'professional_absence_created'
  | 'professional_absence_deleted'
  | 'appointment_created_manual'
  | 'appointment_rescheduled_manual'
  | 'waitlist_entry_cancelled'
  | 'waitlist_entry_notified'

export interface AuditLogEntry {
  _id: string
  tenant: string
  action: AuditAction
  source: string
  actor: string
  details: Record<string, unknown>
  createdAt: string
}

export interface AuditLogFilters {
  action?: AuditAction
  actor?: string
  dateFrom?: string
  dateTo?: string
}

export interface AuditLogPage {
  entries: AuditLogEntry[]
  total: number
  page: number
  limit: number
}

export async function fetchAuditLog(
  tenant: string,
  filters: AuditLogFilters,
  pagination: { page: number; limit: number },
): Promise<AuditLogPage> {
  const params = new URLSearchParams()
  if (filters.action) params.set('action', filters.action)
  if (filters.actor) params.set('actor', filters.actor)
  if (filters.dateFrom) params.set('dateFrom', filters.dateFrom)
  if (filters.dateTo) params.set('dateTo', filters.dateTo)
  params.set('page', String(pagination.page))
  params.set('limit', String(pagination.limit))

  const res = await apiFetch(tenant, `/api/admin/${tenant}/audit-log?${params.toString()}`, 'admin')
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(data?.error?.message ?? `Erro ao carregar audit log: ${res.status}`)
  }
  return (await res.json()) as AuditLogPage
}

// ─── F2 — Ausência de profissional ───────────────────────────────────────────

export interface CatalogProfessional {
  id: string
  name: string
  active: boolean
}

export async function fetchCatalogProfessionals(tenant: string): Promise<CatalogProfessional[]> {
  const res = await apiFetch(tenant, `/api/knowledge/${tenant}/catalog/professionals`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar profissionais: ${res.status}`)
  const data = (await res.json()) as { professionals: CatalogProfessional[] }
  return data.professionals
}

export type ProfessionalCalendarConnectionState =
  | 'connected'
  | 'disconnected'
  | 'revocation_pending'
  | 'reconnection_required'

export interface ProfessionalCalendarConnection {
  /** `status` is used by the durable remote-revocation flow; `connected` supports the initial API shape. */
  status?: ProfessionalCalendarConnectionState
  connected?: boolean
  email?: string
  emailVerified?: boolean
  connectedAt?: string
  availabilityEnabled?: boolean
  availabilityStatus?: 'connected' | 'missing_freebusy_scope'
}

export interface ProfessionalCalendarAuthorization {
  authorizationUrl: string
  expiresAt: string
}

async function getCalendarApiError(response: Response, fallback: string): Promise<Error> {
  const payload = await readJsonResponse<{ error?: { message?: string } | null }>(response)
  return new Error(payload?.error?.message ?? `${fallback}: ${response.status}`)
}

export async function fetchProfessionalCalendarConnections(
  tenant: string,
): Promise<Array<ProfessionalCalendarConnection & { professionalId: string }>> {
  const url = `/api/admin/${tenant}/calendar/professionals`
  const response = await apiFetch(tenant, url, 'admin')
  if (!response.ok) throw await getCalendarApiError(response, 'Erro ao carregar ligações ao Google Calendar')
  const payload = await readJsonResponse<{
    data?: Array<ProfessionalCalendarConnection & { professionalId: string }>
  }>(response)
  if (!payload?.data || !Array.isArray(payload.data)) {
    throw new Error('Resposta inválida ao carregar ligações ao Google Calendar')
  }
  return payload.data
}

export async function fetchProfessionalCalendarConnection(
  tenant: string,
  professionalId: string,
): Promise<ProfessionalCalendarConnection | null> {
  const url = `/api/admin/${tenant}/calendar/professionals/${encodeURIComponent(professionalId)}`
  const response = await apiFetch(tenant, url, 'admin')
  if (response.status === 404) return null
  if (!response.ok) throw await getCalendarApiError(response, 'Erro ao carregar ligação ao Google Calendar')

  const payload = await readJsonResponse<{
    data: ProfessionalCalendarConnection | null
    error: { message?: string } | null
  }>(response)
  if (!payload?.data) throw new Error('Resposta inválida ao carregar ligação ao Google Calendar')
  return payload.data
}

export async function startProfessionalCalendarConnection(
  tenant: string,
  professionalId: string,
): Promise<ProfessionalCalendarAuthorization> {
  const url = `/api/admin/${tenant}/calendar/professionals/${encodeURIComponent(professionalId)}/connect`
  const response = await apiFetch(tenant, url, 'admin', { method: 'POST' })
  if (!response.ok) throw await getCalendarApiError(response, 'Erro ao iniciar ligação ao Google Calendar')

  const payload = await readJsonResponse<{
    data: ProfessionalCalendarAuthorization | null
    error: { message?: string } | null
  }>(response)
  if (!payload?.data) throw new Error('Resposta inválida ao iniciar ligação ao Google Calendar')
  return payload.data
}

export async function revokeProfessionalCalendarConnection(
  tenant: string,
  professionalId: string,
): Promise<void> {
  const url = `/api/admin/${tenant}/calendar/professionals/${encodeURIComponent(professionalId)}`
  const response = await apiFetch(tenant, url, 'admin', { method: 'DELETE' })
  if (!response.ok) throw await getCalendarApiError(response, 'Erro ao revogar ligação ao Google Calendar')
}

export async function setProfessionalCalendarAvailability(
  tenant: string,
  professionalId: string,
  enabled: boolean,
): Promise<{ enabled: boolean }> {
  const url = `/api/admin/${tenant}/calendar/professionals/${encodeURIComponent(professionalId)}/availability`
  const response = await apiFetch(tenant, url, 'admin', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
  })
  if (!response.ok) {
    throw await getCalendarApiError(response, 'Erro ao actualizar disponibilidade do Google Calendar')
  }
  const payload = await readJsonResponse<{ data?: { enabled?: boolean } }>(response)
  if (payload?.data?.enabled !== enabled) {
    throw new Error('Resposta inválida ao actualizar disponibilidade do Google Calendar')
  }
  return { enabled }
}

export interface ProfessionalAbsence {
  id: string
  professionalId: string
  professionalName: string
  dateFrom: string
  dateTo: string
  reason?: string
  createdBy: string
  createdAt: string
}

export interface AbsencesPage {
  absences: ProfessionalAbsence[]
  total: number
  page: number
  limit: number
}

export async function fetchAbsences(
  tenant: string,
  pagination: { page: number; limit: number } = { page: 1, limit: 20 },
): Promise<AbsencesPage> {
  const params = new URLSearchParams()
  params.set('page', String(pagination.page))
  params.set('limit', String(pagination.limit))
  const res = await apiFetch(tenant, `/api/admin/${tenant}/absences?${params.toString()}`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar ausências: ${res.status}`)
  return (await res.json()) as AbsencesPage
}

export async function createAbsence(
  tenant: string,
  input: { professionalId: string; dateFrom: string; dateTo: string; reason?: string },
): Promise<{ absence: ProfessionalAbsence; cancelledAppointments: number }> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/absences`, 'admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(data?.error?.message ?? `Erro ao criar ausência: ${res.status}`)
  }
  return (await res.json()) as { absence: ProfessionalAbsence; cancelledAppointments: number }
}

export async function deleteAbsence(tenant: string, id: string): Promise<void> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/absences/${id}`, 'admin', { method: 'DELETE' })
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(data?.error?.message ?? `Erro ao remover ausência: ${res.status}`)
  }
}

// ─── F3 — CRUD manual de consultas ─────────────────────────────────────────────────

export interface AppointmentOffer {
  id: string
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
  priceCents: number
  eligibilityRequired: boolean
  returnEligibilityRole: 'none' | 'qualifying_origin' | 'eligible_return'
  active: boolean
  unitName: string
  specialtyName: string
  professionalName: string
  serviceName: string
}

export async function fetchAppointmentOffers(tenant: string): Promise<AppointmentOffer[]> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/appointments/offers`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar ofertas: ${res.status}`)
  const data = (await res.json()) as { offers: AppointmentOffer[] }
  return data.offers
}

export async function fetchAvailableSlots(
  tenant: string,
  professionalId: string,
  date: string,
): Promise<string[]> {
  const params = new URLSearchParams({ professionalId, date })
  const res = await apiFetch(tenant, `/api/admin/${tenant}/appointments/available-slots?${params.toString()}`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar horários disponíveis: ${res.status}`)
  const data = (await res.json()) as { slots: string[] }
  return data.slots
}

export interface CreateAppointmentInput {
  offerId: string
  paciente: string
  telefone?: string
  data: string
  hora: string
  notify: boolean
}

export async function createAppointmentManual(
  tenant: string,
  input: CreateAppointmentInput,
): Promise<{ id: string }> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/appointments`, 'admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(data?.error?.message ?? `Erro ao criar consulta: ${res.status}`)
  }
  return (await res.json()) as { id: string }
}

export interface RescheduleAppointmentInput {
  data?: string
  hora?: string
  professionalId?: string
  notify: boolean
}

export async function rescheduleAppointmentManual(
  tenant: string,
  id: string,
  input: RescheduleAppointmentInput,
): Promise<{ id: string }> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/appointments/${id}/reschedule`, 'admin', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(data?.error?.message ?? `Erro ao reagendar consulta: ${res.status}`)
  }
  return (await res.json()) as { id: string }
}

// ── Payment admin routes (TASK-07/08) ─────────────────────────────────────

export interface PaymentItem {
  _id: string
  appointmentId: string
  provider: string
  method?: string
  providerRef: string
  checkoutUrl?: string
  amountCents: number
  currency: string
  status: string
  isDeposit?: boolean
  totalAmountCents?: number
  balanceDueCents?: number
  balancePaidAt?: string
  balancePaidBy?: string
  humanFollowUpRequired?: boolean
  humanFollowUpReason?: string
  paidAt?: string
  expiresAt?: string | null
  createdAt: string
  appointment?: { paciente?: string; date?: string; time?: string; shortCode?: string }
}

export interface PaymentsPage {
  data: PaymentItem[]
  total: number
  page: number
  limit: number
}

export async function fetchPayments(
  tenant: string,
  params: { status?: string; method?: string; dateFrom?: string; dateTo?: string; page?: number; limit?: number },
): Promise<PaymentsPage> {
  const q = new URLSearchParams()
  if (params.status) q.set('status', params.status)
  if (params.method) q.set('method', params.method)
  if (params.dateFrom) q.set('dateFrom', params.dateFrom)
  if (params.dateTo) q.set('dateTo', params.dateTo)
  // TASK08-009: use != null to avoid falsy-trap on 0
  if (params.page != null) q.set('page', String(params.page))
  if (params.limit != null) q.set('limit', String(params.limit))
  const res = await apiFetch(tenant, `/api/admin/${tenant}/payments?${q.toString()}`, 'admin')
  if (!res.ok) throw new Error(`Erro ao carregar pagamentos: ${res.status}`)
  return (await res.json()) as PaymentsPage
}

export async function settlePaymentBalance(tenant: string, id: string): Promise<PaymentItem> {
  const res = await apiFetch(tenant, `/api/admin/${tenant}/payments/${id}/settle-balance`, 'admin', {
    method: 'PATCH',
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null
    throw new Error(data?.error?.message ?? `Erro ao liquidar saldo: ${res.status}`)
  }
  return ((await res.json()) as { data: PaymentItem }).data
}

