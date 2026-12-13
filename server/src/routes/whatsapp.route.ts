import { Router } from 'express'
import { z } from 'zod'
import { verifyTwilioSignature } from '@middleware/verify-twilio-signature'
import { processWhatsAppMessage } from '@services/whatsapp.service'
import { logger } from '../logger'
import { asyncRoute } from '@core/async-route'

const router = Router({ mergeParams: true })

const TwilioWebhookSchema = z.object({
  From: z.string().startsWith('whatsapp:'),
  Body: z.string().min(1).max(4000),
  MessageSid: z.string().min(1),
})

// POST /webhook/whatsapp/:tenant
// Responds 200 TwiML immediately (Twilio timeout = 10s); processes async via setImmediate
router.post(
  '/',
  verifyTwilioSignature,
  asyncRoute(async (req, res) => {
    const parsed = TwilioWebhookSchema.safeParse(req.body)
    if (!parsed.success) {
      logger.warn(
        { event: 'whatsapp.webhook.invalid_body', errors: parsed.error.issues },
        'Invalid Twilio webhook body',
      )
      res.status(400).send('<Response/>')
      return
    }

    // Acknowledge immediately — processing happens in background
    res.set('Content-Type', 'text/xml').status(200).send('<Response/>')

    const { From, Body, MessageSid } = parsed.data
    const tenantSlug = req.params['tenant'] as string

    setImmediate(() => {
      processWhatsAppMessage(tenantSlug, From, Body, MessageSid).catch((err: unknown) =>
        logger.error({ event: 'whatsapp.process.unhandled', err }, 'processWhatsAppMessage threw'),
      )
    })
  }),
)

export { router as whatsappRouter }
