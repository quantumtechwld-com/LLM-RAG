import { config } from 'dotenv'
config({ quiet: true })
import { createApp } from './app'
import { connectDatabase } from './db'
import { env } from './env'
import { logger } from './logger'
import { plantLocalSmokeEnvironmentMarker } from '@services/local-smoke-environment.service'
import { startCalendarSyncWorker } from '@services/google-calendar-sync.service'
import {
  startWhatsAppInboundWorker,
  stopWhatsAppInboundWorker,
} from '@services/whatsapp-inbound.worker'

async function bootstrap(): Promise<void> {
  await connectDatabase()

  // CR-001: only planted outside production, and only when a smoke run configured the token —
  // never runs in normal dev/test startup (LOCAL_SMOKE_ENV_TOKEN defaults to empty).
  if (env.NODE_ENV !== 'production' && env.LOCAL_SMOKE_ENV_TOKEN) {
    await plantLocalSmokeEnvironmentMarker(env.LOCAL_SMOKE_ENV_TOKEN)
  }

  const app = createApp()
  startCalendarSyncWorker()
  startWhatsAppInboundWorker()

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ event: 'server.shutdown', signal }, 'Server shutdown requested')
    await stopWhatsAppInboundWorker()
    process.exit(0)
  }
  process.once('SIGTERM', () => void shutdown('SIGTERM'))
  process.once('SIGINT', () => void shutdown('SIGINT'))

  app.listen(env.PORT, env.HOST, () => {
    logger.info({ port: env.PORT, host: env.HOST, env: env.NODE_ENV }, 'Server started')
    // Signal PM2 that the process is ready (required for wait_ready: true)
    if (process.send) process.send('ready')
  })
}

bootstrap().catch((err: unknown) => {
  logger.fatal({ err }, 'Failed to start server')
  process.exit(1)
})
