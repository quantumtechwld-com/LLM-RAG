import pino from 'pino'
import { env } from './env'

const pinoOptions: pino.LoggerOptions = {
  level: env.NODE_ENV === 'production' ? 'info' : 'debug',
  redact: [
    'req.headers.authorization',
    'req.headers.cookie',
    'req.headers["stripe-signature"]',
    'openaiApiKey',
  ],
}

export const logger =
  env.NODE_ENV === 'development'
    ? pino({ ...pinoOptions, transport: { target: 'pino-pretty', options: { colorize: true } } })
    : // Em produção: stdout recebe tudo (PM2 → access.log);
      // stderr recebe warn+ (PM2 → error.log) para alertas reais serem visíveis.
      pino(
        pinoOptions,
        pino.multistream([{ stream: process.stdout }, { level: 'warn', stream: process.stderr }]),
      )
