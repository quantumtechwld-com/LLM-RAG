import { Router } from 'express'
import { z } from 'zod'
import { verifyTwilioSignature } from '@middleware/verify-twilio-signature'
import { processWhatsAppMessage } from '@services/whatsapp.service'
import { claimWhatsAppMessage } from '@repositories/whatsapp-message-idempotency.repository'
import { logger } from '../logger'
import { asyncRoute } from '@core/async-route'
import type { WhatsAppInboundMedia } from '@services/whatsapp-audio.service'
import { validateWhatsAppWebhookTarget } from '@services/tenant.service'

const router = Router({ mergeParams: true })
const MAX_MEDIA_ATTACHMENTS = 10

const TwilioWebhookSchema = z
  .object({
    From: z.string().startsWith('whatsapp:').max(64),
    To: z.string().optional(),
    Body: z.string().max(4000).optional().default(''),
    MessageSid: z.string().min(1).max(128),
    NumMedia: z.preprocess(
      (value: unknown) => (value === undefined ? '0' : value),
      z
        .string()
        .regex(/^\d+$/)
        .transform((value) => Number(value))
        .pipe(z.number().int().min(0).max(MAX_MEDIA_ATTACHMENTS)),
    ),
  })
  .passthrough()
  .superRefine((data, context) => {
    const form = data as typeof data & Record<string, unknown>
    for (let index = 0; index < data.NumMedia; index += 1) {
      for (const prefix of ['MediaUrl', 'MediaContentType']) {
        const key = `${prefix}${index}`
        if (typeof form[key] !== 'string' || form[key] === '') {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `Missing ${key}`,
          })
        }
      }
    }
    if (data.Body.trim().length === 0 && data.NumMedia === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['Body'],
        message: 'A text body or media attachment is required',
      })
    }
  })

const TenantSlugSchema = z.string().min(1).max(100)

function getMediaItems(form: Record<string, unknown>, numMedia: number): WhatsAppInboundMedia {
  const items = Array.from({ length: numMedia }, (_, index) => ({
    url: form[`MediaUrl${index}`] as string,
    contentType: form[`MediaContentType${index}`] as string,
  }))
  return { numMedia, items }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError'
}

// POST /webhook/whatsapp/:tenant
// Twilio is acknowledged only after the persistent receipt has been claimed.
router.post(
  '/',
  verifyTwilioSignature,
  asyncRoute(async (req, res) => {
    const parsed = TwilioWebhookSchema.safeParse(req.body)
    const parsedTenant = TenantSlugSchema.safeParse(req.params['tenant'])
    if (!parsed.success || !parsedTenant.success) {
      logger.warn(
        {
          event: 'whatsapp.webhook.invalid_body',
          issues: parsed.success ? undefined : parsed.error.issues,
        },
        'Invalid Twilio webhook input',
      )
      res.status(400).send('<Response/>')
      return
    }

    const { From, Body, MessageSid, NumMedia } = parsed.data
    const tenantSlug = parsedTenant.data
    const target = await validateWhatsAppWebhookTarget(tenantSlug, parsed.data.To)
    if (!target.ok) {
      logger.warn(
        {
          event: 'whatsapp.webhook.rejected',
          tenantSlug,
          reasonCode: target.reasonCode,
          messageSid: MessageSid,
        },
        'WhatsApp webhook rejected by tenant configuration gate',
      )
      res.status(403).end()
      return
    }
    const media = getMediaItems(parsed.data, NumMedia)

    let claimed: boolean
    try {
      claimed = await claimWhatsAppMessage(tenantSlug, MessageSid)
    } catch (error) {
      logger.error(
        {
          event: 'whatsapp.webhook.receipt_failed',
          tenantSlug,
          errorName: errorName(error),
        },
        'Unable to persist WhatsApp webhook receipt',
      )
      res.set('Content-Type', 'text/xml').status(503).send('<Response/>')
      return
    }

    res.set('Content-Type', 'text/xml').status(200).send('<Response/>')
    if (!claimed) {
      logger.info(
        { event: 'whatsapp.webhook.duplicate', tenantSlug },
        'Duplicate receipt acknowledged',
      )
      return
    }

    setImmediate(() => {
      processWhatsAppMessage(tenantSlug, From, Body, MessageSid, media).catch((error: unknown) =>
        logger.error(
          {
            event: 'whatsapp.process.unhandled',
            tenantSlug,
            errorName: errorName(error),
          },
          'WhatsApp background processing failed',
        ),
      )
    })
  }),
)

export { router as whatsappRouter }
