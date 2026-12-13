import type { Request, Response, NextFunction } from 'express'
import twilio from 'twilio'
import { env } from '../env'
import { logger } from '../logger'

// SEC-WA-001: validates X-Twilio-Signature to prevent spoofed webhook calls (OWASP A01)
export function verifyTwilioSignature(req: Request, res: Response, next: NextFunction): void {
  if (!env.WHATSAPP_ENABLED) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } })
    return
  }

  // Bypass signature validation in development — Twilio sandbox uses different signing keys
  if (env.NODE_ENV === 'development') {
    next()
    return
  }

  const signature = req.headers['x-twilio-signature'] as string | undefined
  if (!signature) {
    logger.warn({ event: 'whatsapp.webhook.missing_signature' }, 'Missing X-Twilio-Signature')
    res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Missing signature' } })
    return
  }

  // In production behind Nginx, trust proxy is set — req.protocol is https
  const url = `${req.protocol}://${req.get('host') ?? ''}${req.originalUrl}`
  const params = req.body as Record<string, string>
  const valid = twilio.validateRequest(env.TWILIO_AUTH_TOKEN, signature, url, params)

  if (!valid) {
    logger.warn({ event: 'whatsapp.webhook.invalid_signature', url }, 'Invalid Twilio signature')
    res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Invalid signature' } })
    return
  }

  next()
}
