import { logger } from '../logger'
import { sendAlert } from './notification.service'
import type { Message, TenantConfig } from '@shared/types'
import type { ClassificationResult } from '../agents/triage.agent'

const DEFAULT_ALERT_TEMPLATE =
  '🚨 *Escalation — {tenant}*\nReason: {reasoning}\nConfidence: {confidence}%\nIntent: {intent}\nLast message:\n"{preview}"'

function interpolate(template: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce((t, [k, v]) => t.replaceAll(`{${k}}`, v), template)
}

export async function escalate(
  messages: Message[],
  classification: ClassificationResult,
  escalationPhone: string,
  config: TenantConfig,
): Promise<void> {
  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user')
  const preview = lastUserMsg?.content.slice(0, 200) ?? '(no message)'

  const body = interpolate(config.notifications?.escalationAlert ?? DEFAULT_ALERT_TEMPLATE, {
    tenant: config.slug,
    reasoning: classification.reasoning,
    confidence: String(Math.round(classification.confidence * 100)),
    intent: classification.intent,
    preview,
  })

  logger.warn(
    {
      event: 'escalation.triggered',
      intent: classification.intent,
      confidence: classification.confidence,
      tenantSlug: config.slug,
      preview,
    },
    'Escalation triggered — flagging for human review',
  )

  await sendAlert(escalationPhone, body)
}
