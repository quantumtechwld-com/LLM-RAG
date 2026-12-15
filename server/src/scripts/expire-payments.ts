/**
 * expire-payments.ts — Payment expiry cron job
 *
 * Runs every 5 minutes as a standalone PM2 process (see deploy/ecosystem.config.cjs).
 * Cancels pending_payment appointments whose expiry window has elapsed.
 * Also cancels orphan pending_payment appointments that have no associated Payment record
 * (DB-006 — can occur if Node crashes between createAppointment and createPayment).
 *
 * IMPORTANTE #1: dotenv.config() MUST be called before importing env — PM2 fork mode does
 * not inject .env automatically (see Incidente 2 in AGENTS.md).
 *
 * IMPORTANTE #2: always runs once and exits — PM2 cron_restart handles scheduling.
 * Never use node-cron or any self-scheduling mechanism here (see Incidente 2).
 */

import { config } from 'dotenv'
config({ quiet: true })

import { connect, disconnect } from 'mongoose'
import { env } from '../env'
import { logger } from '../logger'
import { expireStalePayments } from '../services/payment/payment.service'
import {
  findOrphanPendingPaymentAppointments,
  cancelAppointment,
} from '../repositories/appointment.repository'
import { findPaymentByAppointment } from '../repositories/payment.repository'
import { promoteWaitlistAfterCancellation } from '../services/waitlist-automatic.service'

const ORPHAN_GRACE_MINUTES = 35 // slightly above max expiryMinutes (30) to avoid false positives

async function cancelOrphanAppointments(): Promise<number> {
  const cutoff = new Date(Date.now() - ORPHAN_GRACE_MINUTES * 60 * 1000)
  const orphans = await findOrphanPendingPaymentAppointments(cutoff)

  let cancelled = 0
  for (const appt of orphans) {
    const payment = await findPaymentByAppointment(appt.tenantSlug, appt.id)

    if (!payment) {
      const cancellation = await cancelAppointment(appt.id, appt.tenantSlug)
      if (cancellation) await promoteWaitlistAfterCancellation(appt.tenantSlug, cancellation)
      logger.warn(
        { event: 'payment.orphan_cancelled', tenantSlug: appt.tenantSlug, appointmentId: appt.id },
        'Orphan pending_payment appointment cancelled — no Payment record found',
      )
      cancelled++
    }
  }
  return cancelled
}

async function runOnce(): Promise<void> {
  logger.info({ event: 'expire-payments.start' }, 'Payment expiry cron starting')

  await connect(env.MONGODB_URI)
  logger.info({ event: 'expire-payments.db_connected' }, 'MongoDB connected')

  try {
    await expireStalePayments()
    const orphansCancelled = await cancelOrphanAppointments()

    logger.info(
      { event: 'expire-payments.complete', orphansCancelled },
      `Payment expiry complete. Orphans cancelled: ${orphansCancelled}`,
    )
  } finally {
    await disconnect()
    logger.info({ event: 'expire-payments.db_disconnected' }, 'MongoDB disconnected')
  }
}

runOnce()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    logger.error({ err }, 'Payment expiry cron failed')
    process.exit(1)
  })
