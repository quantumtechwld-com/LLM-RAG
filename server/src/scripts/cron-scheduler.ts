/**
 * cron-scheduler.ts — Daily reminder cron job
 *
 * Runs as a standalone process managed by PM2 (see deploy/ecosystem.config.cjs).
 * Connects to MongoDB, sends appointment reminders for tomorrow, then exits.
 * O agendamento diário (18:00 UTC) é feito externamente pelo `cron_restart` do PM2 —
 * este script NÃO deve auto-agendar-se (ver nota abaixo sobre bug corrigido em 2026-07-21).
 *
 * Usage (manual trigger):
 *   npx tsx --tsconfig tsconfig.json scripts/cron-scheduler.ts
 *
 * Usage (as PM2 cron):
 *   pm2 start ecosystem.config.cjs (includes cron_restart: '0 18 * * *')
 *
 * IMPORTANTE #1: PM2 (fork mode / cron_restart) não injecta o ficheiro .env automaticamente —
 * só passa as chaves definidas em `env_production` no ecosystem.config.cjs (NODE_ENV/PORT/HOST).
 * Por isso este ficheiro tem de carregar o dotenv explicitamente ANTES de importar `env`,
 * tal como server.ts faz. Sem isto, o processo sobe sem MONGODB_URI/JWT secrets/OPENAI_API_KEY
 * e o envalid em ../env força process.exit(1) de imediato (bug corrigido em 2026-07-21 — ver
 * /memories/repo/demo-engine-roadmap.md).
 *
 * IMPORTANTE #2: este ficheiro NUNCA é importado como módulo por outro código (confirmado por
 * grep em server/src/**) — é sempre o entry-point directo do processo `demo-engine-reminders`
 * do PM2. A antiga lógica `if (process.argv[1]?.includes('cron-scheduler'))` para distinguir
 * "invocado directamente" vs. "importado como módulo" NÃO funciona sob PM2 fork mode: o PM2
 * carrega o script internamente via require() em vez de spawnar `node script.js`, pelo que
 * `process.argv[1]` nunca contém 'cron-scheduler' em produção — o processo caía sempre no ramo
 * "else" (auto-agendamento via node-cron interno), ficando residente e a ser morto/reiniciado
 * pelo `cron_restart` do PM2 antes de disparar de forma fiável (bug corrigido em 2026-07-21).
 * Por isso agora corre sempre uma vez e sai — sem branch nem node-cron interno.
 */

import { config } from 'dotenv'
config({ quiet: true })

import { connect, disconnect } from 'mongoose'
import { env } from '../env'
import { logger } from '../logger'
import { sendDailyReminders } from '../agents/proactive.agent'

async function runOnce(): Promise<void> {
  logger.info({ event: 'cron.start' }, 'Reminder cron job starting')

  await connect(env.MONGODB_URI)
  logger.info({ event: 'cron.db_connected' }, 'MongoDB connected for cron job')

  try {
    const results = await sendDailyReminders()
    const totalSent = results.reduce((s, r) => s + r.sent, 0)
    const totalErrors = results.reduce((s, r) => s + r.errors, 0)
    logger.info(
      { event: 'cron.complete', totalSent, totalErrors, tenants: results.length },
      `Reminders complete: ${totalSent} sent, ${totalErrors} errors across ${results.length} tenants`,
    )
  } finally {
    await disconnect()
    logger.info({ event: 'cron.db_disconnected' }, 'MongoDB disconnected')
  }
}

// Executado sempre pelo PM2 como processo cron_restart standalone — corre uma vez e sai.
runOnce()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    logger.error({ err }, 'Cron job failed')
    process.exit(1)
  })
