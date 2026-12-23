import express, { Request, Response, NextFunction } from 'express'
import helmet from 'helmet'
import cors from 'cors'
import rateLimit from 'express-rate-limit'
import { pinoHttp } from 'pino-http'
import mongoose from 'mongoose'
import { env } from './env'
import { logger } from './logger'
import { asyncRoute } from './core/async-route'
import { errorHandler } from './middleware/error-handler'
import { authenticate } from './middleware/authenticate'
import { verifyOriginForPublicChat } from './middleware/verify-origin'
import { authRouter } from './routes/auth.route'
import { chatRouter } from './routes/chat.route'
import { tenantRouter } from './routes/tenant.route'
import { waitlistRouter } from './routes/waitlist.route'
import { adminRouter } from './routes/admin.route'
import { feedbackRouter } from './routes/feedback.route'
import { knowledgeRouter } from './routes/knowledge.route'
import {
  paymentWebhookRouter,
  paymentPublicRouter,
  paymentAdminRouter,
  stripeWebhookRouter,
  paymentStatusRouter,
} from './routes/payment.route'
import adminPaymentsRouter from './routes/admin-payments.route'
import { whatsappRouter } from './routes/whatsapp.route'
import { contactRouter, contactFormLimiter } from './routes/contact.route'
import { getActiveLocalSmokeEnvironmentMarker } from '@services/local-smoke-environment.service'
import {
  googleCalendarCallbackRouter,
  professionalCalendarRouter,
} from './routes/professional-calendar.route'

// Strict limit for auth endpoints — prevents brute-force on login/refresh
// Skips /public-token/* which has its own generous limiter below
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => process.env['NODE_ENV'] === 'test' || req.path.startsWith('/public-token'),
  message: {
    error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests, please try again later' },
  },
})

// Generous limit for /auth/public-token — anonymous JWT for public chats
// No brute-force risk (no secret checked); allows multiple tabs/reloads
const publicTokenLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env['NODE_ENV'] === 'test',
  message: {
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many token requests, please try again later',
    },
  },
})

// Per-IP limit for chat — each SSE stream is one request, so 60/min is generous
const chatLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env['NODE_ENV'] === 'test',
  message: {
    error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests, please try again later' },
  },
})

// General limit for all other routes
const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env['NODE_ENV'] === 'test',
  message: {
    error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests, please try again later' },
  },
})

// Webhook endpoint called by PSPs (Stripe, etc.) — no auth, tighter limit to block replay attacks
const paymentWebhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env['NODE_ENV'] === 'test',
  message: {
    error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many webhook requests' },
  },
})

// WhatsApp webhook — Twilio always uses same IPs; generous limit but separate from chatLimiter
const whatsappWebhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env['NODE_ENV'] === 'test',
  message: {
    error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many webhook requests' },
  },
})

export function getHelmetOptions(nodeEnv: string): Parameters<typeof helmet>[0] | undefined {
  if (nodeEnv !== 'production') return undefined

  return {
    // In production, Nginx is the canonical source for edge-facing browser security headers.
    // Keep Helmet for CSP and app hardening, but avoid duplicate/conflicting policy values at the proxy boundary.
    strictTransportSecurity: false,
    frameguard: false,
    noSniff: false,
    referrerPolicy: false,
    crossOriginOpenerPolicy: false,
  }
}

export function createApp(): express.Application {
  const app = express()

  // Trust first proxy (Nginx) — required for express-rate-limit with X-Forwarded-For
  app.set('trust proxy', 1)
  // API responses are tenant-scoped and may contain changing operational/admin state.
  // Disable Express validators so authenticated API reads cannot turn into 304 responses.
  app.disable('etag')

  app.use(helmet(getHelmetOptions(env.NODE_ENV)))
  app.use(cors({ origin: env.CORS_ORIGIN }))
  // Capture raw body via verify callback — avoids double-read conflict with express.json()
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        if (req.url?.includes('/webhook/')) {
          // PAY-008: store raw buffer for Stripe signature verification
          ;(req as Request & { rawBody?: Buffer }).rawBody = buf
        }
      },
    }),
  )
  // Twilio webhooks are sent as application/x-www-form-urlencoded
  app.use(express.urlencoded({ extended: false }))
  app.use(
    pinoHttp({
      logger,
      autoLogging: {
        // Google OAuth query parameters contain one-time codes and CSRF state.
        // Payment cancel tokens are short-lived bearer credentials and must never be logged.
        ignore: (req) =>
          req.url?.startsWith('/integrations/google-calendar/callback') === true ||
          req.url?.includes('cancelToken=') === true,
      },
    }),
  )

  // Never cache authenticated Admin/Knowledge/Payment responses or the Google OAuth callback.
  // This must run before authentication and route handlers so error responses receive the
  // same policy as successful JSON responses.
  app.use((req, res, next) => {
    if (
      req.path.startsWith('/admin/') ||
      req.path.startsWith('/knowledge/') ||
      req.path.startsWith('/payments/') ||
      req.path.startsWith('/integrations/')
    ) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate')
      res.setHeader('Pragma', 'no-cache')
      res.setHeader('Expires', '0')
    }
    next()
  })

  app.get('/health', generalLimiter, (_req, res) => {
    const dbState = mongoose.connection.readyState // 0=disconnected 1=connected 2=connecting 3=disconnecting
    const dbOk = Number(dbState) === 1
    const status = dbOk ? 'ok' : 'degraded'
    // CR-001: never exposed in production — only present when the local chat-booking smoke
    // configured LOCAL_SMOKE_ENV_TOKEN and the server planted a boot marker for it.
    const localSmoke =
      env.NODE_ENV !== 'production' ? getActiveLocalSmokeEnvironmentMarker() : undefined
    res.status(dbOk ? 200 : 503).json({
      status,
      timestamp: new Date().toISOString(),
      services: {
        db: dbOk ? 'connected' : `state:${dbState}`,
      },
      ...(localSmoke ? { localSmoke } : {}),
    })
  })

  // Public-token uses a generous limiter (authLimiter skips it via its skip fn)
  app.use('/auth/public-token', publicTokenLimiter)
  app.use('/auth', authLimiter, authRouter)
  // SEC-016: include :tenant in path so authenticate() receives req.params['tenant']
  // verifyOriginForPublicChat: extra check for public_chat-scoped tokens only — blocks
  // direct API calls (curl/Postman) from outside the tenant's allowedOrigins, on top of
  // the check already done when the token was issued (defense-in-depth, not primary auth).
  app.use(
    '/chat/:tenant',
    chatLimiter,
    asyncRoute(authenticate),
    asyncRoute(verifyOriginForPublicChat),
    chatRouter,
  )
  app.use('/tenant', generalLimiter, tenantRouter)
  app.use('/waitlist/:tenant', generalLimiter, asyncRoute(authenticate), waitlistRouter)
  app.use('/admin/:tenant', generalLimiter, asyncRoute(authenticate), adminRouter)
  app.use(
    '/admin/:tenant/calendar',
    generalLimiter,
    asyncRoute(authenticate),
    professionalCalendarRouter,
  )
  app.use('/integrations/google-calendar/callback', generalLimiter, googleCalendarCallbackRouter)
  app.use(
    '/feedback/:tenant',
    generalLimiter,
    asyncRoute(authenticate),
    asyncRoute(verifyOriginForPublicChat),
    feedbackRouter,
  )
  app.use('/knowledge/:tenant', generalLimiter, asyncRoute(authenticate), knowledgeRouter)
  // Payment webhooks (no auth — called by Stripe) and payment admin endpoints (auth required)
  // PAY-001: separate webhook router (no auth) and admin router (with auth)
  app.use('/payments/:tenant/webhook', paymentWebhookLimiter, paymentWebhookRouter)
  app.use('/webhook/stripe/:tenant', paymentWebhookLimiter, stripeWebhookRouter)
  app.use('/payments/:tenant/status', generalLimiter, asyncRoute(authenticate), paymentStatusRouter)
  app.use('/payments/:tenant', generalLimiter, paymentPublicRouter)
  app.use('/payments/:tenant', generalLimiter, asyncRoute(authenticate), paymentAdminRouter)
  // TASK-07: admin payment management routes (list, detail, settle-balance)
  app.use('/admin/:tenant/payments', generalLimiter, asyncRoute(authenticate), adminPaymentsRouter)
  // WhatsApp bidirectional webhook — no auth (validated via X-Twilio-Signature)
  app.use('/webhook/whatsapp/:tenant', whatsappWebhookLimiter, whatsappRouter)
  app.use('/contact', contactFormLimiter, contactRouter)

  app.use((_req: Request, res: Response, _next: NextFunction) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } })
  })

  app.use(errorHandler)

  return app
}
