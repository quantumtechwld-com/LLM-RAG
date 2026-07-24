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
import { getActiveLocalSmokeEnvironmentMarker } from '@services/local-smoke-environment.service'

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

  app.use(helmet(getHelmetOptions(env.NODE_ENV)))
  app.use(cors({ origin: env.CORS_ORIGIN }))
  app.use(express.json({ limit: '1mb' }))
  app.use(pinoHttp({ logger }))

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
    '/feedback/:tenant',
    generalLimiter,
    asyncRoute(authenticate),
    asyncRoute(verifyOriginForPublicChat),
    feedbackRouter,
  )
  app.use('/knowledge/:tenant', generalLimiter, asyncRoute(authenticate), knowledgeRouter)

  app.use((_req: Request, res: Response, _next: NextFunction) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } })
  })

  app.use(errorHandler)

  return app
}
