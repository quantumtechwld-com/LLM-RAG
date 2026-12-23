/**
 * Reconciles only cancelled appointments whose Calendar delete exhausted or
 * queued retries. Dry-run is the default; --apply is required to update MongoDB.
 * No event content, token, email or patient data is printed.
 */
import { config } from 'dotenv'
config({ quiet: true })

import { connect, disconnect } from 'mongoose'
import { env } from '../env'
import { AppointmentModel } from '../models/appointment.model'
import { ProfessionalCalendarConnectionModel } from '../models/professional-calendar.model'
import { refreshProfessionalCalendarAccessToken } from '../services/google-calendar.service'
import { inspectCalendarEventForDeletion } from '../services/google-calendar-sync.service'
import { invalidateCalendarAvailabilityCache } from '../services/google-calendar-availability.service'

const apply = process.argv.includes('--apply')

async function run(): Promise<void> {
  await connect(env.MONGODB_URI)
  let inspected = 0
  let eligible = 0
  let applied = 0
  let skippedActiveEvent = 0
  let errors = 0

  try {
    const appointments = await AppointmentModel.find({
      status: 'cancelled',
      'calendarSync.operation': 'delete',
      'calendarSync.status': { $in: ['retry', 'failed'] },
    })
      .select({ tenantSlug: 1, professionalId: 1, date: 1, calendarSync: 1 })
      .lean()

    for (const appointment of appointments) {
      inspected++
      const eventId = appointment.calendarSync?.eventId
      if (!eventId || !appointment.professionalId) {
        errors++
        continue
      }
      const connection = await ProfessionalCalendarConnectionModel.findOne({
        tenantSlug: appointment.tenantSlug,
        professionalId: appointment.professionalId,
      })
      if (!connection) {
        errors++
        continue
      }

      try {
        const accessToken = await refreshProfessionalCalendarAccessToken(connection)
        const disposition = await inspectCalendarEventForDeletion({
          accessToken,
          eventId,
          timeoutMs: 10_000,
        })
        if (disposition !== 'already_deleted') {
          skippedActiveEvent++
          continue
        }
        eligible++
        if (!apply) continue

        await AppointmentModel.updateOne(
          {
            _id: appointment._id,
            status: 'cancelled',
            'calendarSync.operation': 'delete',
            'calendarSync.status': { $in: ['retry', 'failed'] },
          },
          {
            $set: { 'calendarSync.status': 'not_required', 'calendarSync.attempts': 0 },
            $unset: {
              'calendarSync.eventId': 1,
              'calendarSync.nextAttemptAt': 1,
              'calendarSync.operation': 1,
            },
          },
        ).exec()
        invalidateCalendarAvailabilityCache({
          tenantSlug: appointment.tenantSlug,
          professionalId: appointment.professionalId,
          date: appointment.date,
        })
        applied++
      } catch {
        errors++
      }
    }
  } finally {
    await disconnect()
  }

  process.stdout.write(
    `${JSON.stringify({
      dryRun: !apply,
      inspected,
      eligible,
      applied,
      skippedActiveEvent,
      errors,
    })}\n`,
  )
  if (errors > 0) process.exitCode = 1
}

run().catch(() => {
  process.stderr.write(`${JSON.stringify({ error: 'calendar_delete_reconciliation_failed' })}\n`)
  process.exitCode = 1
})
