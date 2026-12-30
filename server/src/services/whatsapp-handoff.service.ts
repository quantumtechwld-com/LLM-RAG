import { env } from '../env'
import { logger } from '../logger'
import type { TenantConfig } from '@shared/types'

const DEFAULT_WAITING =
  'Recebemos o seu pedido de atendimento humano. A equipa da clínica será avisada e responderá assim que possível.'
const DEFAULT_OUTSIDE_HOURS =
  'Recebemos o seu pedido. A clínica está fora do horário de atendimento; a equipa será avisada no próximo período de funcionamento.'

function localWeekdayAndMinutes(
  date: Date,
  timezone: string,
): { weekday: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const weekday = parts.find((part) => part.type === 'weekday')?.value ?? 'Mon'
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0')
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0')
  const isoWeekday: Record<string, string> = {
    Mon: '1',
    Tue: '2',
    Wed: '3',
    Thu: '4',
    Fri: '5',
    Sat: '6',
    Sun: '7',
  }
  return { weekday: isoWeekday[weekday] ?? '1', minutes: (hour ?? 0) * 60 + (minute ?? 0) }
}

function toMinutes(value: string): number | null {
  const pieces = value.split(':').map(Number)
  const hour = pieces[0] ?? NaN
  const minute = pieces[1] ?? NaN
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour > 23 || minute > 59) return null
  return hour * 60 + minute
}

export function isTenantWithinHumanHours(config: TenantConfig, now = new Date()): boolean {
  const hours = config.agent?.humanHandoff?.businessHours
  if (!hours || Object.keys(hours).length === 0) return true
  if (!config.timezone) return false
  const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone }).format(now)
  if (config.agent?.humanHandoff?.holidays?.includes(localDate)) return false
  const local = localWeekdayAndMinutes(now, config.timezone)
  const window = hours[local.weekday]
  if (!window) return false
  const open = toMinutes(window.open)
  const close = toMinutes(window.close)
  if (open === null || close === null) return false
  return close >= open
    ? local.minutes >= open && local.minutes < close
    : local.minutes >= open || local.minutes < close
}

export function humanHandoffMessage(config: TenantConfig, now = new Date()): string {
  const handoff = config.agent?.humanHandoff
  if (!isTenantWithinHumanHours(config, now)) {
    const message = handoff?.outsideHoursMessage ?? DEFAULT_OUTSIDE_HOURS
    const fallback = handoff?.fallbackContact ?? handoff?.fallbackPhone
    return fallback ? `${message} Se for urgente, contacte ${fallback}.` : message
  }
  return handoff?.waitingMessage ?? DEFAULT_WAITING
}

export function humanHandoffSlaDeadline(config: TenantConfig, now = new Date()): Date {
  const minutes = config.agent?.humanHandoff?.slaMinutes ?? 10
  if (!config.agent?.humanHandoff?.businessHours || !config.timezone)
    return new Date(now.getTime() + minutes * 60_000)
  let cursor = new Date(now)
  let counted = 0
  for (let i = 0; i < 60 * 24 * 14 && counted < minutes; i += 1) {
    cursor = new Date(cursor.getTime() + 60_000)
    if (isTenantWithinHumanHours(config, cursor)) counted += 1
  }
  return cursor
}

function recipientFor(config: TenantConfig): string | undefined {
  const name = config.agent?.humanHandoff?.emailEnv
  return name ? process.env[name] : undefined
}

/** Sends only operational metadata; patient message content and phone numbers are never logged. */
export async function notifyHumanHandoffByEmail(
  config: TenantConfig,
  input: { sessionId: string; reason: string },
): Promise<boolean> {
  const recipient = recipientFor(config)
  if (!recipient || !env.RESEND_API_KEY) {
    logger.warn(
      { event: 'whatsapp.handoff.email_not_configured', tenantSlug: config.slug },
      'Human handoff email is not configured',
    )
    return false
  }
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [recipient],
        subject: `Novo pedido de atendimento humano — ${config.slug}`,
        html: `<p>Foi solicitado atendimento humano.</p><p>Tenant: ${config.slug}</p><p>Referência: ${input.sessionId}</p><p>Motivo: ${input.reason}</p>`,
      }),
    })
    if (!response.ok) throw new Error(`Resend HTTP ${response.status}`)
    return true
  } catch (error) {
    logger.warn(
      {
        event: 'whatsapp.handoff.email_failed',
        tenantSlug: config.slug,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      },
      'Human handoff email failed',
    )
    return false
  }
}
