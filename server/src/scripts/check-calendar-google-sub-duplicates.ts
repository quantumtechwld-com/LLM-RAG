/**
 * Read-only pre-index diagnostic for Google Calendar connections.
 *
 * It intentionally prints no googleSub, email, token, URI or other credential.
 * Run this before creating the partial unique tenantSlug+googleSub index.
 */
import { config } from 'dotenv'
config({ quiet: true })

import { createHash } from 'node:crypto'
import { connect, disconnect } from 'mongoose'
import { env } from '../env'
import { ProfessionalCalendarConnectionModel } from '../models/professional-calendar.model'

type DuplicateGroup = {
  _id: { tenantSlug: string; googleSub: string }
  count: number
  professionals: string[]
}

type TenantCount = { _id: string; count: number }

function activeConnectionFilter(): Record<string, unknown> {
  return {
    $or: [{ status: 'connected' }, { status: { $exists: false } }],
  }
}

function sanitizedIdentifier(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12)
}

async function runOnce(): Promise<void> {
  await connect(env.MONGODB_URI)

  try {
    const active = activeConnectionFilter()
    const duplicateGroups = await ProfessionalCalendarConnectionModel.aggregate<DuplicateGroup>([
      { $match: { ...active, googleSub: { $exists: true, $type: 'string', $ne: '' } } },
      {
        $group: {
          _id: { tenantSlug: '$tenantSlug', googleSub: '$googleSub' },
          count: { $sum: 1 },
          professionals: { $addToSet: '$professionalId' },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $sort: { '_id.tenantSlug': 1 } },
    ]).exec()

    const missingGoogleSubByTenant =
      await ProfessionalCalendarConnectionModel.aggregate<TenantCount>([
        {
          $match: {
            ...active,
            $or: [{ googleSub: { $exists: false } }, { googleSub: null }, { googleSub: '' }],
          },
        },
        { $group: { _id: '$tenantSlug', count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]).exec()

    process.stdout.write(
      `${JSON.stringify(
        {
          readOnly: true,
          activeConnectionsWithoutGoogleSub: missingGoogleSubByTenant.reduce(
            (total, item) => total + item.count,
            0,
          ),
          missingGoogleSubByTenant: missingGoogleSubByTenant.map((item) => ({
            tenantSlug: item._id,
            count: item.count,
          })),
          duplicateGroups: duplicateGroups.map((group) => ({
            tenantSlug: group._id.tenantSlug,
            count: group.count,
            professionalIdentifiers: group.professionals.sort().map(sanitizedIdentifier),
          })),
          duplicateGroupCount: duplicateGroups.length,
          indexCreationAllowed: duplicateGroups.length === 0,
        },
        null,
        2,
      )}\n`,
    )
  } finally {
    await disconnect()
  }
}

runOnce().catch((error: unknown) => {
  process.stderr.write(
    `${JSON.stringify({
      readOnly: true,
      error: 'calendar_google_sub_diagnostic_failed',
      errorType: error instanceof Error ? error.name : 'UnknownError',
    })}\n`,
  )
  process.exitCode = 1
})
