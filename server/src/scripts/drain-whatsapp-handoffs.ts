/** Dry-run by default. --apply drains only waiting_human/human_active sessions to bot. */
import { config } from 'dotenv'
config({ quiet: true })
import { connect, disconnect } from 'mongoose'
import { env } from '../env'
import { SessionModel } from '../models/session.model'
import { AuditLogModel } from '../models/audit-log.model'

const apply = process.argv.includes('--apply')

async function run(): Promise<void> {
  await connect(env.MONGODB_URI)
  try {
    const sessions = await SessionModel.find({
      channel: 'whatsapp',
      handoffStatus: { $in: ['waiting_human', 'human_active'] },
    })
      .select({ _id: 1, tenantSlug: 1, sessionId: 1, handoffStatus: 1 })
      .lean()
    let applied = 0
    if (apply) {
      for (const session of sessions) {
        const result = await SessionModel.updateOne(
          { _id: session._id, handoffStatus: { $in: ['waiting_human', 'human_active'] } },
          {
            $set: { handoffStatus: 'bot', handoffLastTransitionReason: 'rollback_drain' },
            $unset: { handoffAssignedTo: 1, handoffPausedUntil: 1 },
          },
        ).exec()
        if (result.modifiedCount === 1) {
          applied++
          await AuditLogModel.create({
            tenant: session.tenantSlug,
            action: 'whatsapp_handoff_drained',
            source: session.sessionId,
            actor: 'rollback',
            details: { previousStatus: session.handoffStatus },
          })
        }
      }
    }
    const remaining = apply
      ? await SessionModel.countDocuments({
          channel: 'whatsapp',
          handoffStatus: { $in: ['waiting_human', 'human_active'] },
        })
      : undefined
    if (apply && remaining && remaining > 0) {
      process.exitCode = 1
    }
    process.stdout.write(
      `${JSON.stringify({
        dryRun: !apply,
        candidates: sessions.length,
        applied,
        ...(remaining !== undefined ? { remaining } : {}),
        ...(remaining && remaining > 0
          ? { instruction: 'Desative a entrada WhatsApp e execute o drain novamente.' }
          : {}),
      })}\n`,
    )
  } finally {
    await disconnect()
  }
}

run().catch(() => {
  process.exitCode = 1
})
