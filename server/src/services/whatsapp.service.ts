import { env } from '../env'
import { logger } from '../logger'
import { getTenant } from '@services/tenant.service'
import { assembleContext } from '@services/context-assembly.service'
import { evaluateOperationalResponse } from '@services/operational-catalog.service'
import { detectSessionLanguage } from '@services/language.service'
import { streamChat } from '@services/llm.service'
import { routeMessage } from '@core/agent-router'
import { getTools } from '../tools/registry'
import {
  getHistory,
  appendMessage,
  findOrCreateWhatsAppSession,
  getSessionConsent,
  getSessionJourney,
  updateSessionJourney,
  recordSessionConsent,
  getWhatsAppHandoff,
  reserveWhatsAppHumanMessage,
  finishWhatsAppHumanMessage,
  prepareExistingWhatsAppBotMessage,
  getWhatsAppBotMessageByClientMessageId,
} from '@repositories/session.repository'
import { toE164 } from '@services/otp.service'
import { extractPatientNameFromOtpTurn } from '@services/patient-identity.service'
import { savePatientBirthDate } from '@repositories/patient-profile.repository'
import { transcribeWhatsAppAudio } from '@services/whatsapp-audio.service'
import type { WhatsAppInboundMedia } from '@services/whatsapp-audio.service'
import {
  combineWhatsAppTextAndTranscript,
  isSupportedWhatsAppAudioContentType,
} from './whatsapp-audio.utils'
import type { Message, ChatChunk } from '@shared/types'
import type { Result } from '@core/result'
import type { AppError } from '@core/errors'
import {
  getCurrentProposal,
  invalidatePendingForNewUserTurn,
  isUnambiguousProposalAffirmation,
} from '@services/appointment-proposal.service'
import type { ProposalScope } from '@repositories/appointment-proposal.repository'
import { confirmProposalAtTransportBoundary } from '../tools/agenda.tool'
import { sendTenantWhatsAppMessage } from './whatsapp-outbound.service'
import { AuditLogModel } from '@models/audit-log.model'
import { detectEmergency, emergencyResponse } from './emergency.service'
import { getOperationalCatalog } from '@repositories/operational-catalog.repository'
import { missingServiceForProfessional } from './scheduling-context.service'
import { extractExplicitCatalogIntent } from './operational-catalog.service'
import {
  markWhatsAppInboundPrepared,
  markWhatsAppInboundRetry,
  markWhatsAppInboundTerminal,
  WHATSAPP_JOB_MAX_ATTEMPTS,
  markWhatsAppInboundSendStarted,
} from '@repositories/whatsapp-inbound-job.repository'

const AUDIO_FALLBACK =
  'Não consegui processar o áudio. Por favor, envie a mensagem por texto ou um áudio curto.'
const WHATSAPP_CONSENT_ACCEPTANCE = 'aceito o tratamento dos meus dados pessoais'
let activeTrackedReply: ((body: string) => Promise<void>) | undefined

function getWhatsAppConsentText(tenantSlug: string): string {
  const baseUrl = env.APP_BASE_URL.replace(/\/$/, '')
  const privacyLink = baseUrl
    ? `${baseUrl}/${encodeURIComponent(tenantSlug)}/privacy`
    : 'Solicite à clínica a Política de Privacidade.'
  return `Para continuar com marcações, precisamos tratar o seu nome e telefone. Se enviar áudio, este poderá ser transcrito por um fornecedor externo. Consulte a Política de Privacidade: ${privacyLink}. Para aceitar, responda exatamente: ACEITO O TRATAMENTO DOS MEUS DADOS PESSOAIS.`
}

function isWhatsAppConsentAcceptance(text: string): boolean {
  const normalized = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-PT')
    .trim()
    .replace(/[.!]+$/u, '')
    .trim()
  return normalized === WHATSAPP_CONSENT_ACCEPTANCE
}

function extractBirthDate(text: string): string | null {
  const match =
    text.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/) ?? text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/)
  if (!match) return null
  const iso = match[0].includes('/') ? `${match[3]}-${match[2]}-${match[1]}` : match[0]
  const date = new Date(`${iso}T00:00:00.000Z`)
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso ? null : iso
}
async function collectResponse(gen: AsyncGenerator<ChatChunk>): Promise<string> {
  let result = ''
  for await (const chunk of gen) {
    if (!chunk.done && chunk.delta) result += chunk.delta
  }
  return result.trim()
}

async function sendWhatsAppReplyTransport(
  tenantSlug: string,
  to: string,
  body: string,
): Promise<string | undefined> {
  const result = await sendTenantWhatsAppMessage(tenantSlug, to.replace(/^whatsapp:/i, ''), body)
  return result.messageSids[0]
}

async function sendWhatsAppReply(
  tenantSlug: string,
  to: string,
  body: string,
): Promise<string | undefined> {
  if (activeTrackedReply) {
    await activeTrackedReply(body)
    return undefined
  }
  return sendWhatsAppReplyTransport(tenantSlug, to, body)
}

type WhatsAppProcessOptions = { jobId?: string; leaseId?: string }

function transientTwilioError(error: unknown): boolean {
  const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0
  return status === 429 || status >= 500
}

function ambiguousTransportError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
  return /timeout|timed out|network|socket|econnreset|eai_again|esockettimedout|socket hang up|aborterror/i.test(
    `${message} ${code}`,
  )
}

function errorCode(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return error.code.slice(0, 80)
  }
  return fallback
}

export async function deliverPreparedWhatsAppReply(input: {
  jobId: string
  tenantSlug: string
  to: string
  sessionId: string
  actorKey: string
  clientMessageId: string
  body: string
  attempts: number
  sendAttemptedAt?: Date
}): Promise<void> {
  if (input.sendAttemptedAt) {
    await finishWhatsAppHumanMessage({
      sessionId: input.sessionId,
      tenantSlug: input.tenantSlug,
      clientMessageId: input.clientMessageId,
      status: 'delivery_unknown',
      errorCode: 'WHATSAPP_SEND_ATTEMPT_UNKNOWN',
    })
    await markWhatsAppInboundTerminal(
      input.jobId,
      'delivery_unknown',
      'WHATSAPP_SEND_ATTEMPT_UNKNOWN',
    )
    return
  }
  try {
    const handoff = await getWhatsAppHandoff(input.sessionId, input.tenantSlug)
    if (handoff?.status === 'human_active') {
      await finishWhatsAppHumanMessage({
        sessionId: input.sessionId,
        tenantSlug: input.tenantSlug,
        clientMessageId: input.clientMessageId,
        status: 'failed',
        errorCode: 'WHATSAPP_BOT_SUPPRESSED_HUMAN_ACTIVE',
      })
      await markWhatsAppInboundTerminal(
        input.jobId,
        'completed',
        'WHATSAPP_BOT_SUPPRESSED_HUMAN_ACTIVE',
      )
      return
    }
    const leaseOwned = await markWhatsAppInboundSendStarted(input.jobId)
    if (!leaseOwned) return
    const sent = await sendWhatsAppReplyTransport(input.tenantSlug, input.to, input.body)
    await finishWhatsAppHumanMessage({
      sessionId: input.sessionId,
      tenantSlug: input.tenantSlug,
      clientMessageId: input.clientMessageId,
      status: 'sent',
      ...(sent ? { messageSid: sent } : {}),
    })
    await markWhatsAppInboundTerminal(input.jobId, 'completed')
  } catch (error) {
    const code = errorCode(
      error,
      transientTwilioError(error) ? 'WHATSAPP_TRANSIENT_ERROR' : 'WHATSAPP_SEND_FAILED',
    )
    const ambiguous = ambiguousTransportError(error)
    if (
      !ambiguous &&
      transientTwilioError(error) &&
      input.attempts + 1 < WHATSAPP_JOB_MAX_ATTEMPTS
    ) {
      await markWhatsAppInboundRetry(input.jobId, code)
      return
    }
    const status = ambiguous ? 'delivery_unknown' : 'failed'
    await finishWhatsAppHumanMessage({
      sessionId: input.sessionId,
      tenantSlug: input.tenantSlug,
      clientMessageId: input.clientMessageId,
      status,
      errorCode: code,
    })
    await markWhatsAppInboundTerminal(
      input.jobId,
      status === 'failed' ? 'dead_letter' : status,
      code,
    )
  }
}

export async function processWhatsAppMessage(
  tenantSlug: string,
  from: string,
  body: string,
  messageSid: string,
  media?: WhatsAppInboundMedia,
  options?: WhatsAppProcessOptions,
): Promise<void> {
  const logCtx = { event: 'whatsapp.process', tenantSlug, messageSid }

  try {
    const tenantResult = await getTenant(tenantSlug)
    if (!tenantResult.ok) {
      logger.warn({ ...logCtx, err: tenantResult.error }, 'Tenant not found for WhatsApp webhook')
      return
    }
    const config = tenantResult.value

    const normalizedPhone = toE164(from.replace(/^whatsapp:/i, ''))
    const { sessionId, actorKey } = await findOrCreateWhatsAppSession(tenantSlug, normalizedPhone)
    activeTrackedReply = async (responseBody: string): Promise<void> => {
      const clientMessageId = options?.jobId
        ? `whatsapp-job:${options.jobId}`
        : `whatsapp-message:${messageSid}`
      if (options?.jobId) {
        const existingPrepared = await prepareExistingWhatsAppBotMessage({
          sessionId,
          tenantSlug,
          clientMessageId,
          body: responseBody,
        })
        if (!existingPrepared) {
          const reservation = await reserveWhatsAppHumanMessage({
            sessionId,
            tenantSlug,
            actorKey,
            clientMessageId,
            body: responseBody,
            actor: 'bot',
            senderType: 'bot',
          })
          if (!reservation.reserved) return
        }
        await markWhatsAppInboundPrepared({
          jobId: options.jobId,
          ...(options.leaseId ? { leaseId: options.leaseId } : {}),
          responseBody,
          sessionId,
          actorKey,
          outboundIdempotencyKey: clientMessageId,
        })
        await deliverPreparedWhatsAppReply({
          jobId: options.jobId,
          tenantSlug,
          to: from,
          sessionId,
          actorKey,
          clientMessageId,
          body: responseBody,
          attempts: 0,
        })
        return
      }

      const reservation = await reserveWhatsAppHumanMessage({
        sessionId,
        tenantSlug,
        actorKey,
        clientMessageId,
        body: responseBody,
        actor: 'bot',
        senderType: 'bot',
      })
      if (!reservation.reserved) return
      try {
        const messageSid = await sendWhatsAppReplyTransport(tenantSlug, from, responseBody)
        await finishWhatsAppHumanMessage({
          sessionId,
          tenantSlug,
          clientMessageId,
          status: 'sent',
          ...(messageSid ? { messageSid } : {}),
        })
      } catch (error) {
        await finishWhatsAppHumanMessage({
          sessionId,
          tenantSlug,
          clientMessageId,
          status: ambiguousTransportError(error) ? 'delivery_unknown' : 'failed',
          errorCode: errorCode(error, 'WHATSAPP_SEND_FAILED'),
        })
      }
    }
    const schedulingCatalog = await getOperationalCatalog(tenantSlug)
    const journeyAtTurnStart = await getSessionJourney(sessionId, tenantSlug, actorKey)
    const nameFromTurn = extractPatientNameFromOtpTurn(body)
    const birthDateFromTurn = extractBirthDate(body)
    if (nameFromTurn) {
      if (!journeyAtTurnStart?.patientName) {
        await updateSessionJourney(sessionId, tenantSlug, actorKey, {
          patientName: nameFromTurn,
        })
      }
    }
    if (birthDateFromTurn) {
      await updateSessionJourney(sessionId, tenantSlug, actorKey, { birthDate: birthDateFromTurn })
      const identityName = nameFromTurn ?? journeyAtTurnStart?.patientName
      if (identityName) {
        await savePatientBirthDate({
          telefone: normalizedPhone,
          tenantSlug,
          nome: identityName,
          birthDate: birthDateFromTurn,
        })
      }
    }
    const explicitIntent = schedulingCatalog
      ? extractExplicitCatalogIntent(schedulingCatalog, body)
      : {}
    if (explicitIntent.professionalId) {
      await updateSessionJourney(sessionId, tenantSlug, actorKey, {
        pendingProfessionalId: explicitIntent.professionalId,
        pendingSpecialtyId: explicitIntent.specialtyId ?? null,
        pendingUnitId: explicitIntent.unitId ?? null,
        pendingServiceId: explicitIntent.serviceId ?? null,
        resolvedProfessionalId: null,
        resolvedSpecialtyId: null,
        resolvedUnitId: null,
        resolvedServiceId: null,
        resolvedDate: null,
        resolvedTime: null,
        pendingTime: null,
        pendingTimeDate: null,
        pendingTimeExpiresAt: null,
        pendingTimeAttempts: null,
        pendingPaymentReplacementAppointmentId: null,
        pendingPaymentReplacementDate: null,
        pendingPaymentReplacementTime: null,
        pendingPaymentReplacementExpiresAt: null,
      })
      await invalidatePendingForNewUserTurn(
        { tenantSlug, sessionId, actorKey, channel: 'whatsapp' },
        body,
      )
    }
    const hasNewDateReference =
      /\b(hoje|amanh(?:ã|a)|depois de amanh(?:ã|a)|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo|20\d{2}-\d{2}-\d{2})\b/i.test(
        body,
      )
    const today = new Date().toISOString().slice(0, 10)
    if (
      journeyAtTurnStart?.resolvedDate &&
      journeyAtTurnStart.resolvedDate < today &&
      !hasNewDateReference
    ) {
      await updateSessionJourney(sessionId, tenantSlug, actorKey, {
        resolvedUnitId: null,
        resolvedSpecialtyId: null,
        resolvedProfessionalId: null,
        resolvedServiceId: null,
        pendingProfessionalId: null,
        pendingSpecialtyId: null,
        pendingUnitId: null,
        pendingServiceId: null,
        pendingCatalogIntentUpdatedAt: null,
        resolvedDate: null,
        resolvedTime: null,
        pendingTime: null,
        pendingTimeDate: null,
        pendingTimeExpiresAt: null,
        pendingTimeAttempts: null,
      })
    }
    const appendBotMessageIfDirect = (_content: string): void => undefined
    if (options?.jobId) {
      const clientMessageId = `whatsapp-job:${options.jobId}`
      const existing = await getWhatsAppBotMessageByClientMessageId({
        sessionId,
        tenantSlug,
        clientMessageId,
      })
      if (existing) {
        if (existing.deliveryStatus === 'sent') {
          await markWhatsAppInboundTerminal(options.jobId, 'completed')
          return
        }
        if (existing.deliveryStatus === 'failed') {
          await markWhatsAppInboundTerminal(options.jobId, 'dead_letter', 'WHATSAPP_SEND_FAILED')
          return
        }
        if (existing.deliveryStatus === 'delivery_unknown') {
          await markWhatsAppInboundTerminal(
            options.jobId,
            'delivery_unknown',
            'WHATSAPP_SEND_ATTEMPT_UNKNOWN',
          )
          return
        }
        if (existing.deliveryStatus === 'pending') {
          await markWhatsAppInboundPrepared({
            jobId: options.jobId,
            ...(options.leaseId ? { leaseId: options.leaseId } : {}),
            responseBody: existing.content,
            sessionId,
            actorKey,
            outboundIdempotencyKey: clientMessageId,
          })
          await deliverPreparedWhatsAppReply({
            jobId: options.jobId,
            tenantSlug,
            to: from,
            sessionId,
            actorKey,
            clientMessageId,
            body: existing.content,
            attempts: 0,
          })
          return
        }
      }
    }

    const emergencyNumber = detectEmergency(config, body)
    if (emergencyNumber) {
      const response = emergencyResponse(config, emergencyNumber)
      await appendMessage(sessionId, tenantSlug, actorKey, {
        role: 'user',
        content: body,
        senderType: 'patient',
        messageSid,
      })
      await AuditLogModel.create({
        tenant: tenantSlug,
        action: 'whatsapp_emergency_detected',
        source: sessionId,
        actor: 'system',
        details: {
          reasonCode: 'deterministic_emergency',
          countryCode: config.phoneCountryCode ?? 'default',
        },
      })
      await sendWhatsAppReply(tenantSlug, from, response)
      return
    }

    if (!(await getSessionConsent(sessionId, tenantSlug, actorKey))) {
      if (!isWhatsAppConsentAcceptance(body)) {
        await sendWhatsAppReply(tenantSlug, from, getWhatsAppConsentText(tenantSlug))
        return
      }
      const consent = await recordSessionConsent({
        sessionId,
        tenantSlug,
        actorKey,
        channel: 'whatsapp',
      })
      if (consent === 'conflict') {
        await sendWhatsAppReply(
          tenantSlug,
          from,
          'Não foi possível validar esta sessão. Contacte a clínica.',
        )
        return
      }
      await appendMessage(sessionId, tenantSlug, actorKey, {
        role: 'user',
        content: body,
        senderType: 'patient',
        messageSid,
      })
      const accepted = 'Consentimento registado. Como posso ajudar com a sua marcação?'
      appendBotMessageIfDirect(accepted)
      await sendWhatsAppReply(tenantSlug, from, accepted)
      return
    }

    let userContent = body
    let audioTranscribed = false
    if (media && media.numMedia > 0) {
      if (!env.WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED) {
        await sendWhatsAppReply(
          tenantSlug,
          from,
          'O processamento de áudio está desativado. Por favor, envie a sua mensagem por texto.',
        )
        return
      }
      if (
        media.numMedia !== 1 ||
        media.items.length !== 1 ||
        !isSupportedWhatsAppAudioContentType(media.items[0]?.contentType ?? '')
      ) {
        await sendWhatsAppReply(tenantSlug, from, AUDIO_FALLBACK)
        return
      }

      const attachment = media.items[0]
      if (!attachment) {
        await sendWhatsAppReply(tenantSlug, from, AUDIO_FALLBACK)
        return
      }

      let transcript: string
      try {
        transcript = await transcribeWhatsAppAudio(attachment.url, attachment.contentType)
      } catch (error) {
        logger.warn(
          { ...logCtx, errorName: error instanceof Error ? error.name : 'UnknownError' },
          'WhatsApp audio could not be transcribed',
        )
        await sendWhatsAppReply(tenantSlug, from, AUDIO_FALLBACK)
        return
      }

      if (transcript.trim().length === 0) {
        await sendWhatsAppReply(tenantSlug, from, AUDIO_FALLBACK)
        return
      }
      userContent = combineWhatsAppTextAndTranscript(body, transcript)
      audioTranscribed = true
    }

    const handoff = await getWhatsAppHandoff(sessionId, tenantSlug)
    if (handoff?.expired) {
      const expiryMessage =
        config.agent?.humanHandoff?.closedMessage ??
        'O prazo para atendimento humano terminou. O assistente voltou a ficar disponível para ajudar.'
      await appendMessage(sessionId, tenantSlug, actorKey, {
        role: 'user',
        content: userContent,
        senderType: 'patient',
        messageSid,
      })
      const clientMessageId = `handoff-expiry:${messageSid}`
      const reservation = await reserveWhatsAppHumanMessage({
        sessionId,
        tenantSlug,
        actorKey,
        clientMessageId,
        body: expiryMessage,
        actor: 'system',
        senderType: 'bot',
      })
      if (reservation.reserved) {
        try {
          let sent: { messageSids: string[] } | undefined
          for (let attempt = 0; attempt < 2 && !sent; attempt += 1) {
            try {
              sent = await sendTenantWhatsAppMessage(
                tenantSlug,
                from.replace(/^whatsapp:/i, ''),
                expiryMessage,
              )
            } catch (error) {
              const status =
                error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0
              if (attempt === 0 && (status === 429 || status >= 500)) continue
              throw error
            }
          }
          await finishWhatsAppHumanMessage({
            sessionId,
            tenantSlug,
            clientMessageId,
            status: 'sent',
            ...(sent?.messageSids[0] ? { messageSid: sent.messageSids[0] } : {}),
          })
        } catch (error) {
          await finishWhatsAppHumanMessage({
            sessionId,
            tenantSlug,
            clientMessageId,
            status: 'failed',
            errorCode: 'WHATSAPP_EXPIRY_MESSAGE_FAILED',
          })
          logger.warn(
            { ...logCtx, errorName: error instanceof Error ? error.name : 'UnknownError' },
            'WhatsApp handoff expiry message failed',
          )
        }
      }
      await AuditLogModel.create({
        tenant: tenantSlug,
        action: 'whatsapp_handoff_expired',
        source: sessionId,
        actor: 'system',
        details: { reasonCode: 'sla_expired' },
      })
      return
    }
    if (handoff?.status === 'human_active') {
      await appendMessage(sessionId, tenantSlug, actorKey, {
        role: 'user',
        content: userContent,
        senderType: 'patient',
        messageSid,
        ...(audioTranscribed ? { audioTranscribed: true } : {}),
      })
      return
    }

    const history = await getHistory(sessionId, tenantSlug)
    const lastUserMessage: Message = { role: 'user', content: userContent }
    const proposalScope: ProposalScope = {
      tenantSlug,
      sessionId,
      actorKey,
      channel: 'whatsapp',
    }
    const pendingProposal = await getCurrentProposal(proposalScope)
    if (pendingProposal) {
      if (isUnambiguousProposalAffirmation(userContent)) {
        const result = await confirmProposalAtTransportBoundary(
          {
            function: 'confirmar_proposta_consulta',
            arguments: { propostaId: pendingProposal.proposalId },
            tenantSlug,
            tenantConfig: config,
            sessionId,
            actorKey,
            channel: 'whatsapp',
            userTurnText: userContent,
            pendingProposalIdAtTurnStart: pendingProposal.proposalId,
          },
          pendingProposal.proposalId,
        )
        const resultData =
          result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
        const response =
          resultData['confirmado'] === true
            ? typeof resultData['mensagem'] === 'string'
              ? resultData['mensagem']
              : resultData['status'] === 'pending_payment'
                ? 'A pré-marcação foi criada e está pendente de pagamento. A consulta ainda não está confirmada.'
                : `Consulta confirmada${typeof resultData['consultaId'] === 'string' ? `: ${resultData['consultaId']}` : ''}.`
            : resultData['code'] === 'PROPOSAL_EXPIRED'
              ? 'A proposta expirou. Podemos preparar uma nova opção.'
              : 'Não foi possível confirmar a proposta. Podemos preparar uma nova opção.'
        await appendMessage(sessionId, tenantSlug, actorKey, {
          ...lastUserMessage,
          senderType: 'patient',
          messageSid,
        })
        appendBotMessageIfDirect(response)
        await sendWhatsAppReply(tenantSlug, from, response)
        return
      }

      const state = await invalidatePendingForNewUserTurn(proposalScope, userContent)
      if (state === 'confirming') {
        const response =
          'A confirmação anterior ainda está a ser processada. Não iniciei outra alteração.'
        await appendMessage(sessionId, tenantSlug, actorKey, {
          ...lastUserMessage,
          senderType: 'patient',
          messageSid,
        })
        appendBotMessageIfDirect(response)
        await sendWhatsAppReply(tenantSlug, from, response)
        return
      }
    }

    // Passos 1–7: assemblar contexto RAG com paridade total face ao Web Chat
    const assembly = await assembleContext(userContent, tenantSlug, config)
    if (assembly.injectionDetected) {
      logger.warn({ ...logCtx }, 'Prompt injection detectado — mensagem WhatsApp rejeitada')
      await sendWhatsAppReply(tenantSlug, from, 'Não foi possível processar a sua mensagem.')
      return
    }

    // Guardrail do catálogo operacional (canal-específico: fallback enviado via Twilio)
    const allMessages: Message[] = [...history, lastUserMessage]
    const hasAgendaTool = config.tools?.includes('agenda') ?? false
    const missingServiceMessage = schedulingCatalog
      ? missingServiceForProfessional(
          schedulingCatalog,
          await getSessionJourney(sessionId, tenantSlug, actorKey),
        )
      : null
    if (missingServiceMessage && /hor[aá]rio|disponib|marcar/i.test(userContent)) {
      await appendMessage(sessionId, tenantSlug, actorKey, {
        ...lastUserMessage,
        senderType: 'patient',
        messageSid,
        ...(audioTranscribed ? { audioTranscribed: true } : {}),
      })
      appendBotMessageIfDirect(missingServiceMessage)
      await sendWhatsAppReply(tenantSlug, from, missingServiceMessage)
      return
    }
    const operationalGuardrail = await evaluateOperationalResponse(tenantSlug, userContent, {
      allowAvailabilityToolDeferral: hasAgendaTool,
    })
    if (operationalGuardrail.kind === 'fallback') {
      await appendMessage(sessionId, tenantSlug, actorKey, {
        ...lastUserMessage,
        senderType: 'patient',
        messageSid,
        ...(audioTranscribed ? { audioTranscribed: true } : {}),
      })
      appendBotMessageIfDirect(operationalGuardrail.message)
      await sendWhatsAppReply(tenantSlug, from, operationalGuardrail.message)
      logger.info({ ...logCtx, sessionId }, 'Operational fallback sent via WhatsApp')
      return
    }

    const guardrailContext =
      operationalGuardrail.kind === 'ambiguous' ||
      operationalGuardrail.kind === 'confirmed' ||
      operationalGuardrail.kind === 'deferred-to-tool'
        ? operationalGuardrail.context
        : undefined
    const finalContext = [guardrailContext, assembly.context].filter(Boolean).join('\n\n')

    const tools = getTools(config.tools ?? [])
    const detectedLang = detectSessionLanguage(allMessages)

    let generatorResult: Result<AsyncGenerator<ChatChunk>, AppError>
    if (config.agent?.enabled) {
      generatorResult = await routeMessage(
        allMessages,
        finalContext,
        config,
        tools,
        sessionId,
        detectedLang,
        actorKey,
        'whatsapp',
      )
    } else {
      generatorResult = await streamChat(
        allMessages,
        finalContext,
        config,
        tools,
        sessionId,
        detectedLang,
        actorKey,
        'whatsapp',
      )
    }

    if (!generatorResult.ok) {
      logger.error({ ...logCtx, err: generatorResult.error }, 'Agent pipeline error')
      await sendWhatsAppReply(tenantSlug, from, 'Ocorreu um erro. Por favor tente novamente.')
      return
    }

    const response = await collectResponse(generatorResult.value)
    if (!response) {
      logger.warn({ ...logCtx, sessionId }, 'Empty LLM response — not replying')
      return
    }

    const beforeSendHandoff = await getWhatsAppHandoff(sessionId, tenantSlug)
    if (beforeSendHandoff?.status === 'human_active') {
      await appendMessage(sessionId, tenantSlug, actorKey, {
        ...lastUserMessage,
        senderType: 'patient',
        messageSid,
        ...(audioTranscribed ? { audioTranscribed: true } : {}),
      })
      // A conversation that is already human-active remains silent for the bot.
      return
    }
    await appendMessage(sessionId, tenantSlug, actorKey, {
      ...lastUserMessage,
      senderType: 'patient',
      messageSid,
      ...(audioTranscribed ? { audioTranscribed: true } : {}),
    })
    appendBotMessageIfDirect(response)

    await sendWhatsAppReply(tenantSlug, from, response)
    logger.info({ ...logCtx, sessionId, responseLength: response.length }, 'WhatsApp reply sent')
  } catch (err) {
    logger.error(
      { ...logCtx, errorName: err instanceof Error ? err.name : 'UnknownError' },
      'Unhandled error processing WhatsApp message',
    )
    try {
      await sendWhatsAppReply(
        tenantSlug,
        from,
        'Ocorreu um erro inesperado. Por favor tente mais tarde.',
      )
    } catch (replyError) {
      logger.warn(
        {
          ...logCtx,
          event: 'whatsapp.reply.failed',
          errorName: replyError instanceof Error ? replyError.name : 'UnknownError',
        },
        'Unable to send WhatsApp fallback reply',
      )
    }
  } finally {
    activeTrackedReply = undefined
  }
}
