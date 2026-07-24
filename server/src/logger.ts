import pino from 'pino'
import { env } from './env'

export const logger = pino({
  level: env.NODE_ENV === 'production' ? 'info' : 'debug',
  // Pretty-print in development only — production emits raw JSON for log aggregators
  ...(env.NODE_ENV === 'development' && {
    transport: {
      target: 'pino-pretty',
      options: { colorize: true },
    },
  }),
  // Strip sensitive fields before writing to any output
  redact: ['req.headers.authorization', 'req.headers.cookie', 'openaiApiKey'],
})
