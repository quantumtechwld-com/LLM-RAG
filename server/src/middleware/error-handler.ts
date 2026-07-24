import { Request, Response, NextFunction } from 'express'
import { AppError } from '@core/errors'
import { logger } from '../logger'

// Centralised error handler — all thrown errors reach here via next(err)
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  // req.id is injected by pino-http as the trace identifier
  const traceId = (req as Request & { id?: string }).id ?? 'unknown'

  if (err instanceof AppError) {
    logger.warn({ err, traceId, tenantSlug: req.params['tenant'] }, 'Application error')
    res.status(err.statusHttp).json({
      error: {
        code: err.code,
        message: err.message,
        traceId,
      },
    })
    return
  }

  // body-parser SyntaxError — malformed JSON in request body
  if (err instanceof SyntaxError && 'status' in err && (err as { status: number }).status === 400) {
    res.status(400).json({
      error: {
        code: 'BAD_REQUEST',
        message: 'Invalid JSON in request body',
        traceId,
      },
    })
    return
  }

  logger.error({ err, traceId }, 'Unhandled error')
  res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred',
      traceId,
    },
  })
}
