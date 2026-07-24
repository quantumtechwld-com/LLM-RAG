import mongoose from 'mongoose'
import { env } from './env'
import { logger } from './logger'

export async function connectDatabase(): Promise<void> {
  mongoose.connection.on('connected', () => logger.info('MongoDB connected'))
  mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'))
  mongoose.connection.on('error', (err: unknown) =>
    logger.error({ err }, 'MongoDB connection error'),
  )

  await mongoose.connect(env.MONGODB_URI)
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect()
}
