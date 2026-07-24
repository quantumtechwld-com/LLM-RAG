import { AppointmentModel } from '@models/appointment.model'

export interface ReminderAppointment {
  _id: string
  shortCode: string
  tenantSlug: string
  paciente: string
  date: string
  time: string
  telefone?: string
  noShowRisk?: string
}

/**
 * Returns all active appointments for a given date across all tenants
 * (or a specific tenant if provided).
 * Used by the proactive reminder cron job.
 */
export async function getActiveAppointmentsForDate(
  date: string, // YYYY-MM-DD
  tenantSlug?: string, // if omitted, fetches for all tenants
): Promise<ReminderAppointment[]> {
  const query: Record<string, unknown> = { date, status: 'active' }
  if (tenantSlug) query['tenantSlug'] = tenantSlug

  const docs = await AppointmentModel.find(query)
    .select('tenantSlug paciente date time telefone noShowRisk shortCode')
    .lean()
    .exec()

  return docs.map((d) => ({
    _id: (d._id as { toString(): string }).toString(),
    shortCode: d.shortCode,
    tenantSlug: d.tenantSlug,
    paciente: d.paciente,
    date: d.date,
    time: d.time,
    ...(d.telefone ? { telefone: d.telefone } : {}),
    ...(d.noShowRisk ? { noShowRisk: d.noShowRisk } : {}),
  }))
}
