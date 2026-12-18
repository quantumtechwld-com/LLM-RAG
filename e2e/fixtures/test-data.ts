/**
 * Demo Engine — E2E Test Data Fixtures
 *
 * All data is fictitious — no PII, deterministic across runs.
 * Names follow pattern "XNome Teste" to be easily identifiable in screenshots.
 *
 * IMPORTANT: keep in sync with the API shapes in:
 *   client/src/api/admin.ts
 *   shared/types.ts
 */

// ─── Appointments ─────────────────────────────────────────────────────────────

export const E2E_FIXED_NOW = '2026-07-12T12:00:00.000Z'
const APPOINTMENT_DATE_ANCHOR = '2026-08-04T12:00:00.000Z'

function appointmentDateOffset(days: number): string {
  const d = new Date(APPOINTMENT_DATE_ANCHOR)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export const mockAppointments = [
  {
    _id: 'appt-001',
    paciente: 'Ana Teste',
    date: appointmentDateOffset(2),
    time: '10:00',
    telefone: '+351 900 000 001',
    status: 'active',
    unidade: 'Central',
    noShowScore: undefined,
    noShowRisk: undefined,
    noShowFactors: [],
  },
  {
    _id: 'appt-002',
    paciente: 'Bruno Teste',
    date: appointmentDateOffset(1),
    time: '14:30',
    telefone: '+351 900 000 002',
    status: 'attended',
    unidade: 'Norte',
    noShowScore: 0.55,
    noShowRisk: 'medium',
    noShowFactors: ['Histórico de faltas'],
  },
  {
    _id: 'appt-003',
    paciente: 'Carla Teste',
    date: appointmentDateOffset(0),
    time: '09:00',
    telefone: '+351 900 000 003',
    status: 'no_show',
    unidade: 'Sul',
    noShowScore: 0.85,
    noShowRisk: 'high',
    noShowFactors: ['Histórico de faltas', 'Consulta de manhã'],
  },
  {
    _id: 'appt-004',
    paciente: 'David Teste',
    date: appointmentDateOffset(-1),
    time: '16:00',
    telefone: '+351 900 000 004',
    status: 'cancelled',
    unidade: 'Oeste',
    noShowScore: undefined,
    noShowRisk: undefined,
    noShowFactors: [],
  },
]

// ─── Waitlist ─────────────────────────────────────────────────────────────────

export const mockWaitlist = [
  {
    _id: 'wait-001',
    paciente: 'Eva Teste',
    telefone: '+351 900 000 005',
    especialidade: 'Cardiologia',
    status: 'waiting',
    humanFollowUpRequired: true,
    createdAt: '2026-07-10T09:00:00.000Z',
  },
  {
    _id: 'wait-002',
    paciente: 'Fernando Teste',
    telefone: '+351 900 000 006',
    especialidade: 'Dermatologia',
    status: 'notified',
    humanFollowUpRequired: false,
    createdAt: '2026-07-09T11:00:00.000Z',
  },
  {
    _id: 'wait-003',
    paciente: 'Gisela Teste',
    telefone: '+351 900 000 007',
    especialidade: 'Ortopedia',
    status: 'booked',
    humanFollowUpRequired: false,
    createdAt: '2026-07-08T14:00:00.000Z',
  },
]

export interface MockWhatsAppConversation {
  sessionId: string
  tenantSlug: string
  phone: string
  handoffStatus: 'bot' | 'waiting_human' | 'human_active'
  handoffPausedUntil?: string
  handoffSummary: { intent: string; collectedData: Record<string, string>; transferReason: string }
  messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string; senderType: 'patient' | 'bot' | 'human'; audioTranscribed?: boolean; actor?: string; createdAt?: string }>
  lastMessage?: { role: 'user' | 'assistant' | 'system'; content: string; senderType: 'patient' | 'bot' | 'human'; audioTranscribed?: boolean; actor?: string; createdAt?: string }
  updatedAt: string
}

export const mockWhatsAppConversations: MockWhatsAppConversation[] = [
  {
    sessionId: 'whatsapp:cmp:+351900000099',
    tenantSlug: 'cmp',
    phone: '+351900000099',
    handoffStatus: 'waiting_human',
    handoffSummary: {
      intent: 'scheduling',
      collectedData: { especialidade: 'Cardiologia', data: '2026-12-20' },
      transferReason: 'O paciente pediu confirmação humana.',
    },
    messages: [
      { role: 'user', content: 'Envio um áudio com os detalhes.', senderType: 'patient', audioTranscribed: true, createdAt: '2026-12-17T10:00:00.000Z' },
      { role: 'assistant', content: 'A sua mensagem foi encaminhada para a recepção.', senderType: 'bot', createdAt: '2026-12-17T10:00:01.000Z' },
    ],
    lastMessage: { role: 'user', content: 'Envio um áudio com os detalhes.', senderType: 'patient', audioTranscribed: true },
    updatedAt: '2026-12-17T10:00:01.000Z',
  },
]

// ─── Analytics ────────────────────────────────────────────────────────────────

export const mockAnalytics = {
  sessions: {
    total: 34,
    last7days: [
      { date: '2026-07-06', count: 5 },
      { date: '2026-07-07', count: 3 },
      { date: '2026-07-08', count: 9 },
      { date: '2026-07-09', count: 4 },
      { date: '2026-07-10', count: 6 },
      { date: '2026-07-11', count: 5 },
      { date: '2026-07-12', count: 4 },
    ],
  },
  appointments: {
    active: 12,
    attended: 45,
    no_show: 3,
    cancelled: 5,
  },
  waitlistCount: 7,
}

// ─── Feedback ────────────────────────────────────────────────────────────────

export const mockFeedback = [
  {
    _id: 'fb-001',
    sessionId: 'sess-001',
    tenantSlug: 'cmp',
    rating: 'up' as const,
    question: 'Qual o horário de funcionamento?',
    answer: 'Funcionamos de segunda a sexta das 8h às 20h.',
    ragChunks: ['horarios.md'],
    markedAsGap: false,
    createdAt: '2026-07-11T10:00:00.000Z',
  },
  {
    _id: 'fb-002',
    sessionId: 'sess-002',
    tenantSlug: 'cmp',
    rating: 'down' as const,
    question: 'Têm consultas de alergologia?',
    answer: 'Não encontrei informação sobre alergologia.',
    ragChunks: [],
    markedAsGap: true,
    createdAt: '2026-07-10T15:00:00.000Z',
  },
]

// ─── Price Table ──────────────────────────────────────────────────────────────

export const mockPriceTable = [
  { especialidade: 'Cardiologia', particular: '80€', adse: '40€', seguro: '20€', notas: '' },
  { especialidade: 'Dermatologia', particular: '70€', adse: '35€', seguro: '18€', notas: '' },
  { especialidade: 'Ortopedia', particular: '90€', adse: '45€', seguro: '22€', notas: 'Inclui raio-x' },
]

// ─── Doc Drafts ───────────────────────────────────────────────────────────────

export const mockDocDrafts = [
  {
    source: 'protocolo-triagem',
    title: 'Protocolo de Triagem 2026',
    chunkCount: 5,
    uploadedBy: 'teste@clinica.pt',
    preview: 'Este protocolo define os critérios de triagem...',
    createdAt: '2026-07-11T08:00:00.000Z',
  },
]

// ─── Active Sources ───────────────────────────────────────────────────────────

export const mockActiveSources = [
  {
    source: 'horarios.md',
    title: 'Horários das Unidades',
    chunkCount: 8,
    updatedAt: '2026-07-06T10:00:00.000Z',
  },
  {
    source: 'especialidades.md',
    title: 'Especialidades Disponíveis',
    chunkCount: 12,
    updatedAt: '2026-07-06T10:00:00.000Z',
  },
]

// ─── Patients ─────────────────────────────────────────────────────────────────

export const mockPatients = [
  {
    telefone: '+351 900 000 001',
    nome: 'Ana Teste',
    tenantSlug: 'cmp',
    unidadeHabitual: 'Central',
    especialidadesFrequentes: [],
    totalConsultas: 3,
    ultimaConsulta: '2026-07-12',
    ultimaUnidade: 'Central',
    createdAt: '2026-07-01T10:00:00.000Z',
    updatedAt: '2026-07-12T10:00:00.000Z',
  },
  {
    telefone: '+351 900 000 002',
    nome: 'Bruno Teste',
    tenantSlug: 'cmp',
    unidadeHabitual: 'Norte',
    especialidadesFrequentes: [],
    totalConsultas: 1,
    ultimaConsulta: '2026-07-11',
    ultimaUnidade: 'Norte',
    createdAt: '2026-07-05T10:00:00.000Z',
    updatedAt: '2026-07-11T14:30:00.000Z',
  },
]

// ─── Tenant Config (public) ───────────────────────────────────────────────────

export const mockTenantConfig = {
  slug: 'cmp',
  persona: { name: 'Ana' },
  ui: {
    logo: '/logos/cmp.svg',
    primaryColor: '#005b99',
    placeholder: 'Como posso ajudá-lo?',
    displayName: 'Grupo Saúde Plus — Ana',
  },
  agent: { enabled: true },
}

// ─── Payments ─────────────────────────────────────────────────────────────────

export const mockPayments = [
  {
    _id: 'pay-001',
    appointmentId: 'appt-001',
    provider: 'stripe',
    method: 'card',
    providerRef: 'cs_test_001',
    amountCents: 5000,
    currency: 'EUR',
    status: 'refund_pending',
    paidAt: '2026-07-12T10:00:00Z',
    refundedAmountCents: 5000,
    humanFollowUpRequired: true,
    humanFollowUpReason: 'Reconciliar manualmente com Stripe',
    createdAt: '2026-07-12T09:45:00Z',
  },
  {
    _id: 'pay-002',
    appointmentId: 'appt-002',
    provider: 'stripe',
    method: 'mb_way',
    providerRef: 'cs_test_002',
    amountCents: 2500,
    currency: 'EUR',
    status: 'pending',
    isDeposit: true,
    totalAmountCents: 5000,
    balanceDueCents: 2500,
    createdAt: '2026-07-13T08:00:00Z',
  },
  {
    // TASK08-001: paid deposit — triggers the "Marcar como liquidado" button in E2E
    _id: 'pay-004',
    appointmentId: 'appt-004',
    provider: 'stripe',
    method: 'card',
    providerRef: 'cs_test_004',
    amountCents: 2000,
    currency: 'EUR',
    status: 'paid',
    isDeposit: true,
    totalAmountCents: 4000,
    balanceDueCents: 2000,
    paidAt: '2026-07-14T10:00:00Z',
    createdAt: '2026-07-14T09:30:00Z',
  },
  {
    _id: 'pay-003',
    appointmentId: 'appt-003',
    provider: 'stripe',
    method: 'multibanco',
    providerRef: 'cs_test_003',
    amountCents: 4500,
    currency: 'EUR',
    status: 'failed',
    createdAt: '2026-07-11T14:30:00Z',
  },
]
