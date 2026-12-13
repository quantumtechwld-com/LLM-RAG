import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { asyncRoute } from '../core/async-route'
import { env } from '../env'
import { logger } from '../logger'

export const contactRouter = Router()

// Strict limit: 5 demo requests per IP per hour
export const contactFormLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env['NODE_ENV'] === 'test',
  message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests' } },
})

const DemoRequestSchema = z.object({
  name: z.string().min(2).max(100).trim(),
  business: z.string().min(2).max(150).trim(),
  email: z.string().email().toLowerCase().trim(),
  sector: z.string().max(80).trim().default(''),
  lang: z.enum(['pt', 'en', 'es']).default('pt'),
})

async function sendEmail(to: string, subject: string, html: string): Promise<boolean> {
  if (!env.RESEND_API_KEY) {
    logger.warn({ event: 'resend.contact.misconfigured' }, 'RESEND_API_KEY not set')
    return false
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, html }),
    })
    if (!res.ok) {
      logger.error({ event: 'resend.contact.failed', status: res.status }, 'Resend returned error')
      return false
    }
    return true
  } catch (err) {
    logger.error({ event: 'resend.contact.error', err }, 'Resend fetch failed')
    return false
  }
}

const LANDING_URL = 'https://activaai.quantumtechwld.com'

// Language strings — no emojis, no markdown, professional tone
const copy = {
  pt: {
    subject: 'Pedido de demonstração recebido — ActivaAI',
    greeting: (n: string) => `Caro/a ${n},`,
    body: 'Recebemos o seu pedido de demonstração do ActivaAI. A nossa equipa entrará em contacto nas próximas 24 horas para agendar uma sessão à medida do seu negócio.',
    cta: 'Ver as funcionalidades do ActivaAI',
    sig: 'Equipa ActivaAI',
    noReply: 'Este é um email automático gerado pelo sistema. Por favor, não responda directamente a esta mensagem.',
  },
  en: {
    subject: 'Demo request received — ActivaAI',
    greeting: (n: string) => `Dear ${n},`,
    body: 'We have received your ActivaAI demo request. Our team will contact you within 24 hours to schedule a session tailored to your business.',
    cta: 'View ActivaAI features',
    sig: 'ActivaAI Team',
    noReply: 'This is an automated message. Please do not reply directly to this email.',
  },
  es: {
    subject: 'Solicitud de demo recibida — ActivaAI',
    greeting: (n: string) => `Estimado/a ${n},`,
    body: 'Hemos recibido su solicitud de demostración de ActivaAI. Nuestro equipo se pondrá en contacto en las próximas 24 horas para programar una sesión adaptada a su negocio.',
    cta: 'Ver las funcionalidades de ActivaAI',
    sig: 'Equipo ActivaAI',
    noReply: 'Este es un mensaje automático del sistema. Por favor, no responda directamente a este correo.',
  },
} as const

type Lang = keyof typeof copy

function leadHtml(data: z.infer<typeof DemoRequestSchema>): string {
  const t = copy[data.lang as Lang]
  const utmLink = `${LANDING_URL}?utm_source=email&utm_medium=transactional&utm_campaign=demo-confirmation&utm_content=cta-button`
  return `<!DOCTYPE html>
<html lang="${data.lang}">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t.subject}</title></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f4f5;padding:40px 16px">
<tr><td align="center">
<table width="100%" style="max-width:540px" cellpadding="0" cellspacing="0" border="0">
  <tr><td style="background:#7c3aed;padding:26px 36px;border-radius:8px 8px 0 0">
    <span style="font-size:19px;font-weight:700;color:#ffffff;letter-spacing:-0.3px">ActivaAI</span>
    <span style="font-size:12px;color:rgba(255,255,255,0.55);margin-left:8px;font-weight:400">by Quantum Tech</span>
  </td></tr>
  <tr><td style="background:#ffffff;padding:36px 36px 28px;border:1px solid #e4e4e7;border-top:none">
    <p style="margin:0 0 18px;font-size:15px;color:#27272a;font-weight:400">${t.greeting(data.name)}</p>
    <p style="margin:0 0 28px;font-size:15px;line-height:1.72;color:#52525b">${t.body}</p>
    <table cellpadding="0" cellspacing="0" border="0"><tr><td>
      <a href="${utmLink}"
         style="display:inline-block;background:#7c3aed;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:11px 26px;border-radius:6px;letter-spacing:-0.1px">${t.cta}</a>
    </td></tr></table>
  </td></tr>
  <tr><td style="background:#fafafa;padding:20px 36px 24px;border:1px solid #e4e4e7;border-top:1px solid #f0f0f0;border-radius:0 0 8px 8px">
    <p style="margin:0 0 2px;font-size:13px;color:#52525b">${t.sig}</p>
    <p style="margin:0 0 14px;font-size:12px;color:#a1a1aa">Quantum Tech &middot; quantumtechwld.com</p>
    <p style="margin:0;font-size:11px;color:#a1a1aa;line-height:1.5">${t.noReply}</p>
  </td></tr>
</table>
</td></tr></table>
</body></html>`
}

function adminHtml(data: z.infer<typeof DemoRequestSchema>): string {
  const ts = new Date().toISOString().replace('T', ' ').substring(0, 19) + ' UTC'
  const row = (label: string, value: string) =>
    `<tr><td style="color:#71717a;font-size:13px;padding:5px 20px 5px 0;vertical-align:top;white-space:nowrap">${label}</td><td style="color:#18181b;font-size:13px;padding:5px 0">${value}</td></tr>`
  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"></head>
<body style="font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;color:#18181b;padding:32px 24px;max-width:480px">
<h2 style="font-size:15px;font-weight:600;margin:0 0 20px;padding-bottom:14px;border-bottom:1px solid #e4e4e7;color:#18181b">
  Novo pedido de demo recebido
</h2>
<table cellpadding="0" cellspacing="0" border="0">
  ${row('Nome', data.name)}
  ${row('Negócio', data.business)}
  ${row('Email', `<a href="mailto:${data.email}" style="color:#7c3aed;text-decoration:none">${data.email}</a>`)}
  ${row('Sector', data.sector || '(não indicado)')}
  ${row('Idioma', data.lang.toUpperCase())}
  ${row('Data/hora', `<span style="color:#71717a">${ts}</span>`)}
</table>
</body></html>`
}

contactRouter.post(
  '/demo-request',
  asyncRoute(async (req, res): Promise<void> => {
    const parsed = DemoRequestSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid form data' } })
      return
    }

    const data = parsed.data
    const t = copy[data.lang as Lang]

    const [leadSent, adminSent] = await Promise.all([
      sendEmail(data.email, t.subject, leadHtml(data)),
      env.CONTACT_EMAIL
        ? sendEmail(
            env.CONTACT_EMAIL,
            `[Demo] ${data.name} — ${data.business}`,
            adminHtml(data),
          )
        : Promise.resolve(false),
    ])

    logger.info(
      { event: 'contact.demo_request', email: data.email, lang: data.lang, leadSent, adminSent },
      'Demo request processed',
    )

    res.json({ ok: true })
  }),
)
