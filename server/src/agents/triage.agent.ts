import OpenAI from 'openai'
import { env } from '../env'
import { logger } from '../logger'
import type { Message, TenantConfig, TenantAgentIntent } from '@shared/types'

const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY })

export interface ClassificationResult {
  intent: string
  confidence: number
  reasoning: string
}

const DEFAULT_INTENTS: TenantAgentIntent[] = [
  {
    name: 'scheduling',
    description:
      'book, cancel, reschedule appointments, check availability, waitlist, view or check existing appointments/bookings, appointment history',
  },
  {
    name: 'faq',
    description: 'questions about the clinic, services, doctors, prices, opening hours, insurance',
  },
  {
    name: 'complaint',
    description: 'dissatisfaction, complaint, problem with the service, negative feedback',
  },
  {
    name: 'escalation',
    description:
      'explicit request for human agent, medical emergency, topic outside the assistant scope',
  },
]

function buildTriagePrompt(config: TenantConfig): string {
  if (config.agent?.triagePrompt) return config.agent.triagePrompt

  const intents = config.agent?.intents ?? DEFAULT_INTENTS
  const intentLines = intents.map((i) => `- ${i.name}: ${i.description}`).join('\n')
  const intentNames = intents.map((i) => `"${i.name}"`).join(' | ')

  return `You are an intent classifier for the ${config.persona.name} assistant.
Classify the user's intent based on the last message into one of these categories:
${intentLines}

Analyse the full conversation but focus on the user's last message.

Reply with ONLY valid JSON, no markdown:
{
  "intent": ${intentNames},
  "confidence": <number between 0.0 and 1.0>,
  "reasoning": "<one sentence explaining the classification>"
}`
}

export async function classifyIntent(
  messages: Message[],
  config: TenantConfig,
  signal?: AbortSignal,
): Promise<ClassificationResult> {
  const validIntents = (config.agent?.intents ?? DEFAULT_INTENTS).map((i) => i.name)
  const fallbackIntent = config.agent?.fallbackIntent ?? 'faq'

  const openaiMessages: OpenAI.ChatCompletionMessageParam[] = [
    { role: 'system', content: buildTriagePrompt(config) },
    ...messages.map((m) => ({ role: m.role, content: m.content })),
  ]

  // Triagem é apenas classificação JSON rígida — não precisa da capacidade do modelo
  // principal do tenant. Usar um modelo dedicado (mais barato/rápido) reduz o consumo de
  // TPM da conta OpenAI por turno, sem afetar a qualidade da resposta final gerada pelo
  // especialista (que continua a usar config.llm.model). Configurável via agent.triageModel;
  // cai para llm.model quando ausente (retrocompatível).
  const triageModel = config.agent?.triageModel ?? config.llm.model

  const startedAt = Date.now()
  const response = await openai.chat.completions.create(
    {
      model: triageModel,
      temperature: 0,
      max_tokens: 150,
      messages: openaiMessages,
      response_format: { type: 'json_object' },
    },
    { signal },
  )
  const durationMs = Date.now() - startedAt
  logger.info(
    { event: 'llm.call', stage: 'triage', model: triageModel, durationMs },
    'OpenAI triage completion finished',
  )
  if (durationMs > 8000) {
    logger.warn(
      { event: 'llm.call.slow', stage: 'triage', model: triageModel, durationMs },
      'Chamada OpenAI de triagem demorou mais que o esperado',
    )
  }

  const raw = response.choices[0]?.message.content ?? '{}'

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const intent = parsed['intent']
    const confidence = parsed['confidence']
    const reasoning = parsed['reasoning']

    if (
      typeof intent === 'string' &&
      validIntents.includes(intent) &&
      typeof confidence === 'number' &&
      typeof reasoning === 'string'
    ) {
      logger.debug(
        { event: 'triage.classified', intent, confidence, reasoning },
        'Intent classified',
      )
      return { intent, confidence, reasoning }
    }
  } catch {
    // fall through to fallback
  }

  logger.warn({ event: 'triage.fallback', raw }, 'Triage classification failed — using fallback')
  return {
    intent: fallbackIntent,
    confidence: 0.3,
    reasoning: 'Classification failed — using fallback',
  }
}
