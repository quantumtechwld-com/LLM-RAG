import { classifyIntent } from '../agents/triage.agent'
import { handleScheduling } from '../agents/scheduling.agent'
import { handleFAQ } from '../agents/faq.agent'
import { handleComplaint } from '../agents/complaint.agent'
import { compressHistory } from '../services/memory.service'
import { escalate } from '../services/escalation.service'
import { streamChat } from '../services/llm.service'
import { getSessionJourney } from '@repositories/session.repository'
import {
  requestWhatsAppHumanHandoff,
  claimWhatsAppHandoffNotification,
  claimWhatsAppLowConfidenceAlert,
} from '@repositories/session.repository'
import {
  humanHandoffMessage,
  humanHandoffSlaDeadline,
  notifyHumanHandoffByEmail,
} from '../services/whatsapp-handoff.service'
import { logger } from '../logger'
import { AuditLogModel } from '@models/audit-log.model'
import type { TenantConfig, Message, ChatChunk, ToolContract } from '@shared/types'
import { ok, type Result } from './result'
import type { AppError } from './errors'
import type { DetectedLanguage } from '@services/language.service'

const DEFAULT_CONFIDENCE_THRESHOLD = 0.4
const DEFAULT_MEMORY_MAX_TOKENS = 3000
const DEFAULT_ESCALATION_INTENT = 'escalation'
const DEFAULT_TOOL_INTENTS = ['scheduling']

async function* immediateResponse(content: string): AsyncGenerator<ChatChunk> {
  await Promise.resolve()
  yield { delta: content, done: false }
  yield { delta: '', done: true }
}

// BUG-FIX (2026-07-24 — misclassificação de turno intermédio quebra fluxo OTP/marcação):
// a classificação de intenção é feita a CADA mensagem, isoladamente, sem olhar ao estado real
// da conversa. Uma resposta curta e ambígua a meio de um fluxo de marcação (ex.: "não recebi o
// código") pode ser classificada para um intent diferente de "scheduling" — perdendo nesse turno
// tanto o overlay que proíbe explicitamente contornar a verificação OTP como o acesso às tools
// de agenda (`handleFAQ`/`handleComplaint` não recebem `tools`), levando o LLM a improvisar uma
// resposta enganosa (mesmo sem conseguir efectivamente saltar o gate OTP no servidor). Enquanto
// a sessão tiver um fluxo de identidade/marcação em curso (`otp_pending`/`otp_verified`, ainda
// não `appointment_reserved`), forçar sempre a rota `scheduling` independentemente da classificação
// desse turno.
const JOURNEY_STAGES_REQUIRING_SCHEDULING = new Set(['otp_pending', 'otp_verified'])

export async function routeMessage(
  messages: Message[],
  context: string,
  config: TenantConfig,
  tools: ToolContract[] | undefined,
  sessionId?: string,
  detectedLanguage?: DetectedLanguage,
  actorKey?: string,
  channel?: 'web' | 'whatsapp',
  signal?: AbortSignal,
  forceToolName?: string,
  forcedToolArguments?: Record<string, unknown>,
  clientCapabilities?: readonly string[],
  persistedPaymentState?:
    | 'pending'
    | 'awaiting_confirmation'
    | 'paid'
    | 'expired'
    | 'cancelled'
    | 'stripe_unavailable',
): Promise<Result<AsyncGenerator<ChatChunk>, AppError>> {
  const agentConfig = config.agent

  const escalationIntent = agentConfig?.escalationIntent ?? DEFAULT_ESCALATION_INTENT
  const toolIntents = agentConfig?.toolIntents ?? DEFAULT_TOOL_INTENTS

  // 1. Compress history if it exceeds the token budget
  const maxTokens = agentConfig?.memoryMaxTokens ?? DEFAULT_MEMORY_MAX_TOKENS
  const compressed = signal
    ? await compressHistory(messages, config, maxTokens, signal)
    : await compressHistory(messages, config, maxTokens)

  // 2. Classify intent — fall back to direct chat if triage itself fails
  let classification
  try {
    classification = signal
      ? await classifyIntent(compressed, config, signal)
      : await classifyIntent(compressed, config)
  } catch (err) {
    if (signal?.aborted) throw err
    logger.error(
      { event: 'agent-router.triage.error', err },
      'Triage failed — falling back to direct chat',
    )
    return signal
      ? streamChat(
          compressed,
          context,
          config,
          tools,
          sessionId,
          detectedLanguage,
          actorKey,
          channel,
          signal,
          forceToolName,
          forcedToolArguments,
          ...(clientCapabilities === undefined ? [] : [clientCapabilities]),
          ...(persistedPaymentState === undefined ? [] : [persistedPaymentState]),
        )
      : streamChat(
          compressed,
          context,
          config,
          tools,
          sessionId,
          detectedLanguage,
          actorKey,
          channel,
          signal,
          forceToolName,
          forcedToolArguments,
          ...(clientCapabilities === undefined ? [] : [clientCapabilities]),
          ...(persistedPaymentState === undefined ? [] : [persistedPaymentState]),
        )
  }

  // 2b. Sessão com fluxo de identidade/marcação em curso — não confiar cegamente na
  // classificação deste turno isolado (ver BUG-FIX acima). Best-effort: uma falha a ler a
  // sessão nunca deve impedir a resposta, apenas mantém a classificação original.
  if (sessionId && !toolIntents.includes(classification.intent)) {
    try {
      const journey = await getSessionJourney(sessionId, config.slug)
      if (journey && JOURNEY_STAGES_REQUIRING_SCHEDULING.has(journey.currentStage)) {
        logger.info(
          {
            event: 'agent-router.journey_override',
            originalIntent: classification.intent,
            journeyStage: journey.currentStage,
            tenantSlug: config.slug,
          },
          'Sessão com fluxo de marcação/OTP em curso — a forçar rota scheduling independentemente da classificação do turno',
        )
        classification = {
          ...classification,
          intent: toolIntents[0] ?? 'scheduling',
          confidence: 1,
        }
      }
    } catch (err) {
      logger.error(
        { event: 'agent-router.journey_lookup.error', err },
        'Falha ao ler journey da sessão — a manter classificação original',
      )
    }
  }

  const threshold = agentConfig?.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD

  // 3. WhatsApp human handoff is explicit and channel-scoped. Low confidence alone
  // alerts the team but does not silence the bot or change the conversation state.
  const explicitHumanRequest =
    classification.intent === escalationIntent && classification.confidence >= threshold
  const lowConfidence = classification.confidence < threshold
  if (channel === 'whatsapp' && sessionId && agentConfig?.humanHandoff?.enabled === true) {
    if (explicitHumanRequest) {
      const transition = await requestWhatsAppHumanHandoff(
        sessionId,
        config.slug,
        'patient_request',
        classification.reasoning || 'Pedido explícito de atendimento humano',
        { intent: classification.intent, transferReason: classification.reasoning },
        humanHandoffSlaDeadline(config),
      )
      if (transition.transitioned) {
        const shouldNotify = await claimWhatsAppHandoffNotification(sessionId, config.slug)
        const emailSent =
          shouldNotify && agentConfig?.humanHandoff?.emailAlertsEnabled !== false
            ? await notifyHumanHandoffByEmail(config, {
                sessionId,
                reason: classification.reasoning || 'pedido_explicito',
              })
            : false
        try {
          await AuditLogModel.create({
            tenant: config.slug,
            action: 'whatsapp_handoff_requested',
            source: sessionId,
            actor: 'patient',
            details: { reasonCode: 'patient_request', emailSent },
          })
          await AuditLogModel.create({
            tenant: config.slug,
            action: emailSent ? 'whatsapp_handoff_email_sent' : 'whatsapp_handoff_email_failed',
            source: sessionId,
            actor: 'system',
            details: { reasonCode: emailSent ? 'resend_sent' : 'resend_unavailable' },
          })
        } catch (error) {
          logger.warn(
            {
              event: 'whatsapp.handoff.audit_failed',
              tenantSlug: config.slug,
              errorName: error instanceof Error ? error.name : 'UnknownError',
            },
            'Unable to persist handoff audit',
          )
        }
        logger.info(
          { event: 'whatsapp.handoff.requested', tenantSlug: config.slug, sessionId, emailSent },
          'WhatsApp human handoff requested',
        )
        return ok(immediateResponse(humanHandoffMessage(config)))
      }
    } else if (lowConfidence) {
      const shouldNotify = await claimWhatsAppLowConfidenceAlert(sessionId, config.slug)
      const emailSent =
        shouldNotify && agentConfig?.humanHandoff?.emailAlertsEnabled !== false
          ? await notifyHumanHandoffByEmail(config, { sessionId, reason: 'low_confidence' })
          : false
      logger.info(
        { event: 'whatsapp.handoff.low_confidence', tenantSlug: config.slug, sessionId, emailSent },
        'Low confidence signalled without silencing bot',
      )
    }
  } else if (
    channel !== 'whatsapp' &&
    (lowConfidence || classification.intent === escalationIntent) &&
    agentConfig?.escalationPhone
  ) {
    // Preserve the legacy Web Chat escalation behaviour; Etapa 1 does not change it.
    escalate(compressed, classification, agentConfig.escalationPhone, config).catch(
      (err: unknown) =>
        logger.error({ event: 'agent-router.escalation.error', err }, 'Escalation failed'),
    )
  }

  logger.info(
    {
      event: 'agent-router.routed',
      intent: classification.intent,
      confidence: classification.confidence,
      tenantSlug: config.slug,
    },
    `Routing to ${classification.intent} agent`,
  )

  // 4. Route to specialist agent based on intent
  if (toolIntents.includes(classification.intent)) {
    if (signal) {
      return forceToolName
        ? handleScheduling(
            compressed,
            context,
            config,
            tools,
            classification.intent,
            sessionId,
            detectedLanguage,
            actorKey,
            channel,
            signal,
            forceToolName,
            forcedToolArguments,
            ...(clientCapabilities === undefined ? [] : [clientCapabilities]),
            ...(persistedPaymentState === undefined ? [] : [persistedPaymentState]),
          )
        : handleScheduling(
            compressed,
            context,
            config,
            tools,
            classification.intent,
            sessionId,
            detectedLanguage,
            actorKey,
            channel,
            signal,
            undefined,
            undefined,
            ...(clientCapabilities === undefined ? [] : [clientCapabilities]),
            ...(persistedPaymentState === undefined ? [] : [persistedPaymentState]),
          )
    }
    if (!forceToolName && clientCapabilities === undefined && !signal) {
      return handleScheduling(
        compressed,
        context,
        config,
        tools,
        classification.intent,
        sessionId,
        detectedLanguage,
        actorKey,
        channel,
      )
    }
    return forceToolName
      ? handleScheduling(
          compressed,
          context,
          config,
          tools,
          classification.intent,
          sessionId,
          detectedLanguage,
          actorKey,
          channel,
          undefined,
          forceToolName,
          forcedToolArguments,
          ...(clientCapabilities === undefined ? [] : [clientCapabilities]),
          ...(persistedPaymentState === undefined ? [] : [persistedPaymentState]),
        )
      : handleScheduling(
          compressed,
          context,
          config,
          tools,
          classification.intent,
          sessionId,
          detectedLanguage,
          actorKey,
          channel,
          undefined,
          undefined,
          undefined,
          ...(clientCapabilities === undefined ? [] : [clientCapabilities]),
          ...(persistedPaymentState === undefined ? [] : [persistedPaymentState]),
        )
  }

  if (classification.intent === 'complaint' || classification.intent === escalationIntent) {
    return signal
      ? handleComplaint(
          compressed,
          context,
          config,
          classification.intent,
          sessionId,
          detectedLanguage,
          signal,
        )
      : handleComplaint(
          compressed,
          context,
          config,
          classification.intent,
          sessionId,
          detectedLanguage,
        )
  }

  // Default: faq handler (covers 'faq' and any unknown/custom intent)
  return signal
    ? handleFAQ(
        compressed,
        context,
        config,
        classification.intent,
        sessionId,
        detectedLanguage,
        signal,
      )
    : handleFAQ(compressed, context, config, classification.intent, sessionId, detectedLanguage)
}
