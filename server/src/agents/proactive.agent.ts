import { logger } from '../logger'
import { getActiveAppointmentsForDate } from '@repositories/reminder.repository'
import { sendReminderNotification } from '@services/notification.service'
import { env } from '../env'
import { loadAllTenantConfigs } from '@services/tenant.service'

export interface ReminderResult {
  tenantSlug: string
  date: string
  sent: number
  skipped: number // no phone number
  errors: number
}

/**
 * ProactiveAgent — sends SMS reminders for appointments scheduled for `targetDate`.
 *
 * Called by cron-scheduler.ts daily at the configured time.
 * Can also be called directly for manual triggers or testing.
 *
 * Priority: appointments with noShowRisk='high' are processed first.
 *
 * @param targetDate  YYYY-MM-DD — defaults to tomorrow
 */
export async function sendDailyReminders(targetDate?: string): Promise<ReminderResult[]> {
  if (!env.NOTIFICATIONS_ENABLED) {
    logger.info(
      { event: 'proactive.skipped', reason: 'NOTIFICATIONS_ENABLED=false' },
      'Reminders skipped — notifications disabled',
    )
    return []
  }

  const date = targetDate ?? getTomorrowDate()
  logger.info({ event: 'proactive.start', date }, 'Starting daily reminder job')

  // Load all tenant configs to get notification templates
  const tenantConfigs = await loadAllTenantConfigs()
  const configMap = new Map(tenantConfigs.map((c) => [c.slug, c.notifications]))

  // Fetch all appointments for the target date (all tenants)
  const appointments = await getActiveAppointmentsForDate(date)

  if (appointments.length === 0) {
    logger.info(
      { event: 'proactive.noAppointments', date },
      'No active appointments found for date',
    )
    return []
  }

  // Sort: high risk first, then medium, then unknown
  const sorted = [...appointments].sort((a, b) => {
    const order = { high: 0, medium: 1, low: 2, undefined: 3 }
    return (
      (order[a.noShowRisk as keyof typeof order] ?? 3) -
      (order[b.noShowRisk as keyof typeof order] ?? 3)
    )
  })

  // Group results by tenant
  const results = new Map<string, ReminderResult>()

  for (const appt of sorted) {
    if (!results.has(appt.tenantSlug)) {
      results.set(appt.tenantSlug, {
        tenantSlug: appt.tenantSlug,
        date,
        sent: 0,
        skipped: 0,
        errors: 0,
      })
    }
    const result = results.get(appt.tenantSlug)!

    if (!appt.telefone) {
      result.skipped++
      continue
    }

    const templates = configMap.get(appt.tenantSlug)

    try {
      await sendReminderNotification(
        {
          // SMS destinado ao paciente — usa o shortCode amigável, não o ObjectId interno.
          consultaId: appt.shortCode,
          paciente: appt.paciente,
          date: appt.date,
          time: appt.time,
          tenantSlug: appt.tenantSlug,
          telefone: appt.telefone,
        },
        templates,
      )
      result.sent++
      logger.info(
        {
          event: 'proactive.sent',
          tenant: appt.tenantSlug,
          paciente: appt.paciente,
          date,
          noShowRisk: appt.noShowRisk,
        },
        'Reminder sent',
      )
    } catch (err) {
      result.errors++
      logger.error(
        { event: 'proactive.error', tenant: appt.tenantSlug, paciente: appt.paciente, err },
        'Failed to send reminder',
      )
    }
  }

  const summary = Array.from(results.values())
  logger.info({ event: 'proactive.complete', date, summary }, 'Daily reminder job complete')
  return summary
}

function getTomorrowDate(): string {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  return d.toISOString().slice(0, 10)
}
