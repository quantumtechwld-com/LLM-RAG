const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])
const TENANT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export interface ChatBookingLocalSmokeEnvironment {
  NODE_ENV?: string
  MONGODB_URI?: string
  NOTIFICATIONS_ENABLED?: string
  OTP_ENABLED?: string
  RUN_CHAT_BOOKING_LOCAL_SMOKE?: string
  SMOKE_CHAT_BOOKING_BASE_URL?: string
  SMOKE_CHAT_BOOKING_TENANT?: string
  LOCAL_SMOKE_ENV_TOKEN?: string
}

export interface ChatBookingLocalSmokeConfiguration {
  baseUrl: string
  mongoUri: string
  tenantSlug: string
  localSmokeEnvToken: string
}

export interface SseEvent {
  data: string
}

export interface ChatResponse {
  sessionId: string
  assistantContent: string
}

function isLoopbackUrl(value: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(value).hostname)
  } catch {
    return false
  }
}

function isLoopbackMongoUri(value: string): boolean {
  try {
    const hostPart =
      value
        .replace(/^mongodb(?:\+srv)?:\/\//, '')
        .split('/')[0]
        ?.split('@')
        .at(-1) ?? ''
    return hostPart.split(',').every((host) =>
      LOOPBACK_HOSTS.has(
        host
          .trim()
          .replace(/^\[|\]$/g, '')
          .split(':')[0] ?? '',
      ),
    )
  } catch {
    return false
  }
}

export function validateChatBookingLocalSmokeEnvironment(
  environment: ChatBookingLocalSmokeEnvironment,
): ChatBookingLocalSmokeConfiguration {
  if (environment.NODE_ENV === 'production')
    throw new Error('O smoke de jornada local nao pode ser executado em producao.')
  if (environment.RUN_CHAT_BOOKING_LOCAL_SMOKE !== 'true') {
    throw new Error(
      'Defina RUN_CHAT_BOOKING_LOCAL_SMOKE=true para executar a jornada conversacional local.',
    )
  }
  if (environment.NOTIFICATIONS_ENABLED !== 'false') {
    throw new Error(
      'NOTIFICATIONS_ENABLED=false e obrigatorio para impedir notificacoes adicionais.',
    )
  }
  if (environment.OTP_ENABLED !== 'true') {
    throw new Error('OTP_ENABLED=true e obrigatorio: o executor nao usa bypass de OTP.')
  }

  const baseUrl = environment.SMOKE_CHAT_BOOKING_BASE_URL?.trim()
  if (!baseUrl || !isLoopbackUrl(baseUrl))
    throw new Error('SMOKE_CHAT_BOOKING_BASE_URL deve apontar para uma API loopback local.')

  const mongoUri = environment.MONGODB_URI?.trim()
  if (!mongoUri || !isLoopbackMongoUri(mongoUri))
    throw new Error('MONGODB_URI deve apontar para MongoDB loopback local.')

  const tenantSlug = environment.SMOKE_CHAT_BOOKING_TENANT?.trim()
  if (!tenantSlug || !TENANT_SLUG_PATTERN.test(tenantSlug)) {
    throw new Error('SMOKE_CHAT_BOOKING_TENANT deve ser um slug de tenant valido.')
  }

  // CR-001: a shared token is the minimum bar — it is only trusted after a live cross-check
  // (see assertLocalSmokeEnvironmentIdentity) against a marker planted in MongoDB by the server.
  const localSmokeEnvToken = environment.LOCAL_SMOKE_ENV_TOKEN?.trim()
  if (!localSmokeEnvToken) {
    throw new Error(
      'LOCAL_SMOKE_ENV_TOKEN e obrigatorio: prova que a API e o MongoDB pertencem ao mesmo ambiente local.',
    )
  }

  return { baseUrl: baseUrl.replace(/\/$/, ''), mongoUri, tenantSlug, localSmokeEnvToken }
}

export interface LocalSmokeHealthResponse {
  localSmoke?: {
    token?: unknown
    bootId?: unknown
  }
}

export interface LocalSmokeMarkerRecord {
  token: string
  bootId: string
}

/**
 * CR-001 — the actual isolation proof. Loopback hostnames are necessary but not sufficient:
 * they do not prove the API process and the MongoDB the script connected to are the same
 * environment (a loopback port could be forwarded to a remote host). This requires BOTH:
 *   1. The live API (/health) reports a localSmoke token that matches the script's own token.
 *   2. The exact same boot id is found as a marker document in the MongoDB the script connected
 *      to directly — proving the API's MongoDB connection and the script's MongoDB connection
 *      are the same database, planted by the same server boot.
 * Throws (never silently continues) if either check fails.
 */
export function assertLocalSmokeEnvironmentIdentity(
  expectedToken: string,
  health: LocalSmokeHealthResponse,
  marker: LocalSmokeMarkerRecord | null,
): void {
  const reportedToken = health.localSmoke?.token
  const reportedBootId = health.localSmoke?.bootId
  if (
    typeof reportedToken !== 'string' ||
    typeof reportedBootId !== 'string' ||
    !reportedToken ||
    !reportedBootId
  ) {
    throw new Error(
      'A API local nao expos o marcador de ambiente de smoke em /health; configure LOCAL_SMOKE_ENV_TOKEN no processo do servidor.',
    )
  }
  if (reportedToken !== expectedToken) {
    throw new Error(
      'O token de ambiente de smoke devolvido pela API nao corresponde ao LOCAL_SMOKE_ENV_TOKEN local.',
    )
  }
  if (!marker) {
    throw new Error(
      'Nao foi encontrado marcador de ambiente de smoke no MongoDB indicado; API e MongoDB podem nao pertencer ao mesmo ambiente.',
    )
  }
  if (marker.token !== expectedToken || marker.bootId !== reportedBootId) {
    throw new Error(
      'O marcador de ambiente no MongoDB nao corresponde ao boot atual da API; API e MongoDB nao pertencem ao mesmo processo/ambiente.',
    )
  }
}

export function parseSseEvents(body: string): SseEvent[] {
  const events: SseEvent[] = []
  let dataLines: string[] = []
  const flush = (): void => {
    if (dataLines.length > 0) events.push({ data: dataLines.join('\n') })
    dataLines = []
  }

  for (const line of body.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (line === '') {
      flush()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''))
    }
  }
  flush()
  return events
}

export function parseChatSseResponse(sessionId: string | null, body: string): ChatResponse {
  if (!sessionId) throw new Error('A resposta SSE nao incluiu X-Session-Id.')
  let assistantContent = ''
  let completed = false
  for (const event of parseSseEvents(body)) {
    let payload: unknown
    try {
      payload = JSON.parse(event.data)
    } catch {
      continue
    }
    if (!payload || typeof payload !== 'object') continue
    const chunk = payload as { delta?: unknown; done?: unknown; error?: unknown }
    if (typeof chunk.error === 'string') throw new Error(`A API SSE devolveu ${chunk.error}.`)
    if (typeof chunk.delta === 'string') assistantContent += chunk.delta
    if (chunk.done === true) completed = true
  }
  if (!completed) throw new Error('O stream SSE terminou sem evento done.')
  return { sessionId, assistantContent }
}

export function resolveStableSessionId(
  currentSessionId: string | undefined,
  responseSessionId: string,
): string {
  if (currentSessionId && currentSessionId !== responseSessionId) {
    throw new Error('A API alterou o X-Session-Id durante a jornada.')
  }
  return responseSessionId
}

/**
 * CR-002 (preflight) — o telefone de teste tem de ser exclusivo. O indice unico de
 * PatientProfileModel e { telefone, tenantSlug } — nome NAO faz parte da chave — logo um
 * perfil pre-existente pode ter um nome diferente do gerado por este smoke. Se o smoke nao
 * abortar antes de iniciar a conversa, o cleanup final poderia apagar (ou o fluxo real poderia
 * sobrescrever) dados de um paciente real. Esta funcao e a fronteira: nunca inicia o chat nem
 * cria nada se qualquer conflito for detectado.
 */
export interface PatientDataConflict {
  hasExistingProfile: boolean
  hasActiveAppointment: boolean
}

export function assertNoConflictingPatientData(conflict: PatientDataConflict): void {
  if (conflict.hasExistingProfile) {
    throw new Error(
      'Ja existe um perfil de paciente para este telefone neste tenant; utilize um telefone de teste exclusivo (nao vamos sobrescrever nem apagar dados existentes).',
    )
  }
  if (conflict.hasActiveAppointment) {
    throw new Error(
      'Ja existe uma consulta ativa para este telefone neste tenant; utilize um telefone de teste exclusivo (nao vamos sobrescrever nem apagar dados existentes).',
    )
  }
}

/**
 * CR-002 (cleanup determinista) — o upsert do perfil de paciente no fluxo real e
 * fire-and-forget; o cleanup nao pode assumir que ja foi persistido assim que a conversa
 * termina. Faz poll ate ao timeout em vez de tentar apagar imediatamente (o que poderia nao
 * encontrar nada) ou esperar um tempo fixo arbitrario (fragil/lento).
 */
export interface PollOptions {
  timeoutMs: number
  intervalMs: number
}

export interface PollDependencies {
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

export async function pollUntil<T>(
  poll: () => Promise<T | null>,
  options: PollOptions,
  dependencies: PollDependencies = {},
): Promise<T | null> {
  const sleep =
    dependencies.sleep ??
    ((ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = dependencies.now ?? Date.now
  const deadline = now() + options.timeoutMs
  for (;;) {
    const result = await poll()
    if (result !== null) return result
    if (now() >= deadline) return null
    await sleep(options.intervalMs)
  }
}

/**
 * CR-004 — a jornada conversacional deve criar a consulta correspondente EXACTAMENTE a
 * selecao feita na conversa (oferta + slot), nao apenas "alguma consulta ativa" para o
 * paciente/telefone. Compara campo a campo e falha com uma mensagem que identifica os
 * campos divergentes.
 */
export interface ExpectedAppointmentSelection {
  slotId: string
  date: string
  time: string
  offerId: string
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
}

export interface AppointmentSelectionSnapshot {
  slotId: string
  date: string
  time: string
  offerId?: string
  unitId?: string
  specialtyId?: string
  professionalId?: string
  serviceId?: string
}

export function assertAppointmentMatchesSelection(
  expected: ExpectedAppointmentSelection,
  actual: AppointmentSelectionSnapshot,
): void {
  const fields: Array<keyof ExpectedAppointmentSelection> = [
    'slotId',
    'date',
    'time',
    'offerId',
    'unitId',
    'specialtyId',
    'professionalId',
    'serviceId',
  ]
  const mismatched = fields.filter((field) => expected[field] !== actual[field])
  if (mismatched.length > 0) {
    throw new Error(
      `A consulta criada nao corresponde a selecao feita na conversa (campos divergentes: ${mismatched.join(', ')}).`,
    )
  }
}

export interface CleanupOperations {
  deleteAppointments: () => Promise<number>
  deleteSession: () => Promise<number>
  deleteOtpVerifications: () => Promise<number>
  deleteProfile: () => Promise<number>
}

export async function cleanupChatBookingLocalSmoke(operations: CleanupOperations): Promise<void> {
  const results = await Promise.allSettled([
    operations.deleteAppointments(),
    operations.deleteSession(),
    operations.deleteOtpVerifications(),
    operations.deleteProfile(),
  ])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed?.status === 'rejected') throw failed.reason
}
