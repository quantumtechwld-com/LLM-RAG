export type TenantRole = 'tenant_editor' | 'knowledge_manager' | 'super_admin'

export interface WaitlistEntryResponse {
  id: string
  paciente: string
  telefone: string
  dataPref?: string
  specialtyId?: string
  unitId?: string
  status: 'waiting' | 'notified' | 'booked' | 'cancelled'
  createdAt: string
  humanFollowUpRequired?: boolean
}

// ─── Tenant Configuration ─────────────────────────────────────────────────────

export interface TenantPersona {
  name: string
  systemPrompt: string
}

export interface GoogleCalendarAuthorizationResponse {
  authorizationUrl: string
  expiresAt: string
}

export type ProfessionalCalendarConnectionStatus =
  | { connected: false; status?: 'revocation_pending' }
  | {
      connected: true
      email: string
      emailVerified: true
      connectedAt: string
    }

export interface ProfessionalCalendarRevokeResponse {
  revoked: boolean
  revocationStatus?: 'pending'
}

export interface TenantLLM {
  model: string
  temperature: number
  maxTokens: number
}

export interface TenantRAG {
  topK: number
  namespace: string
  minScore?: number // minimum similarity score to include a chunk (0–1); below this is treated as noise
  // Nome da fonte (metadata.source) que contém a tabela de preços oficial/autoritativa.
  // Quando definido, e a pergunta do utilizador for sobre o preço de uma CONSULTA, chunks
  // de OUTRAS fontes que também mencionem valores em euros são removidos do contexto —
  // evita que o LLM confunda o preço de um exame/serviço com o preço da consulta apenas
  // por ambos aparecerem no mesmo contexto (ver BUG price-context-conflation).
  priceSource?: string
}

export interface TenantUI {
  logo: string
  primaryColor: string
  // Texto opcional do placeholder do chat. Quando omitido, o cliente usa o texto traduzido
  // chat.input_placeholder (i18n), que segue automaticamente `locale` — evita ter de manter
  // o mesmo texto hardcoded em várias línguas por tenant.
  placeholder?: string
  displayName: string
  locale?: string  // BCP-47 locale for date/time formatting, e.g. 'pt-PT', 'en-GB'. Defaults to 'pt-PT'.
}

export interface TenantAgentIntent {
  name: string
  description: string
}

export interface TenantNotificationTemplates {
  appointmentConfirmed?: string // supports {name} {date} {time} {id}
  appointmentReminder?: string  // supports {name} {date} {time} {id} — used for day-before reminders
  appointmentCancelled?: string // supports {name} {date} {time} {id} — used when an absence auto-cancels a consultation
  appointmentCancelledWaitlisted?: string // supports {name} {date} {time} {id} — used when an absence auto-cancels a consultation AND the patient was automatically added to the waitlist for the next available slot
  slotAvailable?: string        // supports {name} {date} {time}
  escalationAlert?: string      // supports {tenant} {reasoning} {confidence} {intent} {preview}
}

export interface TenantAgentConfig {
  enabled: boolean
  escalationPhone?: string
  confidenceThreshold?: number
  memoryMaxTokens?: number
  triagePrompt?: string
  // Modelo OpenAI usado apenas para a chamada de triagem/classificação de intenção (JSON rígido,
  // não precisa da capacidade do modelo principal). Quando ausente, usa-se llm.model (retrocompatível).
  triageModel?: string
  intents?: TenantAgentIntent[]
  specialistOverlays?: Record<string, string>
  escalationIntent?: string
  fallbackIntent?: string
  toolIntents?: string[]
  // F-DISAMBIG (2026-07-25): quando activo, listar_opcoes_agenda reaproveita unidade/
  // especialidade/profissional/serviço já resolvidos nesta sessão (journey.resolved*Id) para
  // não repetir perguntas de desambiguação já respondidas em turnos anteriores. Desactivado por
  // omissão — retrocompatível — activar por tenant apenas depois de validado (rollout restrito
  // a listar_opcoes_agenda/entrar_na_fila).
  catalogDisambiguationMemory?: boolean
  /** Opt-in structured schedule buttons for web clients that declare the capability. */
  clickableOptions?: boolean
  /** Opt-in booking context orchestrator; omitted/false keeps the legacy path for rollback. */
  bookingOrchestratorEnabled?: boolean
  humanHandoff?: TenantHumanHandoffConfig
}

export interface TenantHumanHandoffHours {
  open: string
  close: string
}

export interface TenantHumanHandoffConfig {
  enabled?: boolean
  slaMinutes?: number
  fallbackPhone?: string
  fallbackContact?: string
  waitingMessage?: string
  outsideHoursMessage?: string
  closedMessage?: string
  emailEnv?: string
  emailAlertsEnabled?: boolean
  humanActiveMinutes?: number
  holidays?: string[]
  businessHours?: Record<string, TenantHumanHandoffHours>
  emergencyNumber?: string
  emergencyMessage?: string
  emergencyPhrases?: string[]
}

export interface TenantWhatsAppConfig {
  /** Explicit tenant opt-in. Omission remains compatible with legacy fromEnv-only configs. */
  enabled?: boolean
  /** Exact tenant-scoped env var containing the official WhatsApp sender. */
  fromEnv?: string
}

export interface TenantCatalogLabels {
  entity?: string    // e.g. 'especialidade' (default) — how a catalog "specialty" is called for this tenant
  provider?: string  // e.g. 'profissional' (default) — how a catalog "professional" is called for this tenant
  unit?: string      // e.g. 'unidade' (default) — how a catalog "unit"/location is called for this tenant
}

export interface TenantConfig {
  slug: string
  /** IANA timezone; required only when this tenant connects Google Calendar. */
  timezone?: string
  googleCalendar?: {
    includePatientDetailsInDescription?: boolean
    includeClinicNameInTitle?: boolean
    includeSpecialtyInTitle?: boolean
    includePatientNameInTitle?: boolean
  }
  persona: TenantPersona
  llm: TenantLLM
  rag: TenantRAG
  ui: TenantUI
  tools?: string[]
  agent?: TenantAgentConfig
  whatsapp?: TenantWhatsAppConfig
  notifications?: TenantNotificationTemplates
  secretHash?: string // bcrypt hash of the tenant secret — when set, JWT auth is required
  /**
   * @deprecated F1a — replaced by the dynamic per-tenant `User` model + passwordless
   * email+OTP admin login (see server/src/services/user-auth.service.ts). `auth.service.login()`
   * no longer reads this field; kept only so existing `configs/<slug>/config.json` files with
   * this field still parse. Safe to remove once all tenants have migrated to `User` documents.
   */
  roleSecretHashes?: {
    knowledge_manager?: string
    super_admin?: string
  }
  phoneCountryCode?: string  // BCP-47 country dial code without +, e.g. '351' for Portugal
  publicChat?: boolean       // when true, allows anonymous JWT issuance without a secret
  // T1-03: optional labels so the Admin catalog UI can display domain-appropriate terms
  // (default when absent: PT/medical terms, matching existing tenants — retrocompatible).
  catalogLabels?: TenantCatalogLabels
  // Widget embed allowlist: exact scheme+host (e.g. 'https://demo.quantumtechwld.com') allowed
  // to request a public chat token for this tenant. When absent/empty, no origin check is
  // enforced (retrocompatible with existing public-chat tenants using the SPA directly).
  allowedOrigins?: string[]
  payment?: TenantPaymentConfig
}

export interface TenantPaymentConfig {
  enabled: boolean
  mandatory?: boolean           // when true, reservar_consulta blocks until paid
  provider: string              // 'stripe' — extensible via registry
  currency: string              // ISO 4217 — 'EUR' | 'BRL' | 'USD'
  methods?: string[]            // hints: 'mb_way' | 'multibanco' | 'card' | 'pix'
  expiryMinutes?: number        // how long slot is held in pending_payment (default 30)
  returnUrl?: string            // base URL for success/cancel redirect (default: /<tenantSlug>)
  refund?: { autoSupported: boolean }
  deposit?: {
    enabled: boolean
    mode: 'percent' | 'fixed'  // percent: 0-100; fixed: value in cents
    value: number
  }

  stripe?: {
    amountIncludesIof?: 'never' | 'always'  // Pix IOF handling for non-BR accounts
    secretKeyEnv?: string
    webhookSecretEnv?: string
  }

}

export interface ManagedCatalogOffer {
  id: string
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
  priceCents: number
  eligibilityRequired: boolean
  returnEligibilityRole: 'none' | 'qualifying_origin' | 'eligible_return'
  active: boolean
}

export interface ManagedCatalogEntity {
  id: string
  name: string
  active: boolean
}

export interface ManagedCatalogUnit extends ManagedCatalogEntity {
  /** Optional IANA timezone override for calendar events at this unit. */
  timezone?: string
}

export interface ManagedCatalogService extends ManagedCatalogEntity {
  /** Optional appointment duration in minutes. */
  durationMinutes?: number
}

export interface ManagedCatalogProfessional extends ManagedCatalogEntity {
  specialtyId: string
  unitIds: string[]
}

export type AppointmentCalendarSyncStatus =
  | 'not_required'
  | 'pending'
  | 'processing'
  | 'synced'
  | 'retry'
  | 'failed'
  | 'disconnected'

/** Public connection state only; encrypted credentials are never part of API types. */
export interface ProfessionalCalendarConnection {
  tenantSlug: string
  professionalId: string
  email: string
  connectedAt: string
}

export interface CatalogOffersResponse {
  tenant: string
  offers: ManagedCatalogOffer[]
  units: ManagedCatalogUnit[]
  specialties: ManagedCatalogEntity[]
  professionals: ManagedCatalogProfessional[]
  services: ManagedCatalogService[]
  currency: string
  locale: string
}

// ─── Tool Contract ─────────────────────────────────────────────────────────────

export interface ToolFunction {
  name: string
  description: string
  parameters?: Record<string, unknown>
}

export interface ToolCall {
  function: string
  arguments: Record<string, unknown>
  tenantSlug: string
  tenantConfig?: TenantConfig
  sessionId?: string
  actorKey?: string
  channel?: 'web' | 'whatsapp'
  /** Literal latest user turn supplied by the transport boundary; never model-generated. */
  userTurnText?: string
  /** Set only by a validated structured button/action at the HTTP boundary. */
  explicitProposalConfirmation?: boolean
  /** Proposal visible as pending before this turn began; model tool output cannot set this. */
  pendingProposalIdAtTurnStart?: string
  scheduleOfferId?: string
}

// Minimum interface a tenant tools.js module must export
export interface ToolContract {
  name: string
  functions: ToolFunction[]
  handler: (call: ToolCall) => Promise<unknown>
}

// ─── Chat ──────────────────────────────────────────────────────────────────────

export type MessageRole = 'user' | 'assistant' | 'system'

export interface Message {
  role: MessageRole
  content: string
  senderType?: 'patient' | 'bot' | 'human'
  actor?: string
  messageSid?: string
  audioTranscribed?: boolean
  paymentConfirmationKey?: string
  createdAt?: string | Date
  clientMessageId?: string
  deliveryStatus?: 'pending' | 'sent' | 'failed' | 'delivery_unknown'
  deliveryErrorCode?: string
}

// ─── API Shapes ────────────────────────────────────────────────────────────────

export interface ChatRequest {
  messages: Message[]
  sessionId?: string
}

/** Short-lived scheduling selection kept while the server asks for a missing catalog field. */
export interface PendingAppointmentTime {
  pendingTime?: string
  pendingTimeDate?: string
  pendingTimeExpiresAt?: Date
  pendingTimeAttempts?: number
}

export interface ChatChunk {
  delta: string
  done: boolean
  error?: string
  bookingCode?: string
  opcoes?: {
    tipo: 'horario'
    data: string
    scheduleOfferId?: string
    grupos: Array<{
      periodo: 'manha' | 'tarde'
      itens: Array<{ rotulo: string; valor: string }>
    }>
  }
  proposta?: {
    id: string
    resumo: {
      servico: string
      profissional: string
      data: string
      hora: string
      unidade?: string
      morada?: string
      especialidade?: string
    }
    expiresAt?: string
  }
}

export interface ApiError {
  error: {
    code: string
    message: string
    traceId: string
  }
}
