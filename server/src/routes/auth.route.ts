import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { login, refresh, logout, publicLogin } from '@services/auth.service'
import { requestAdminLoginOtp, verifyAdminLoginOtp } from '@services/user-auth.service'
import { asyncRoute } from '@core/async-route'
import { verifyOrigin } from '../middleware/verify-origin'

const router = Router()

const LoginSchema = z.object({
  tenantSlug: z.string().min(1),
  secret: z.string().min(1),
  role: z.enum(['tenant_editor', 'knowledge_manager', 'super_admin']).optional(),
})

const RefreshSchema = z.object({
  refreshToken: z.string().min(1),
})

const LogoutSchema = z.object({
  refreshToken: z.string().min(1),
})

const RequestAdminOtpSchema = z.object({
  tenantSlug: z.string().min(1),
  email: z.string().email(),
})

const VerifyAdminOtpSchema = z.object({
  tenantSlug: z.string().min(1),
  email: z.string().email(),
  code: z.string().min(1),
})

router.post(
  '/login',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const body = LoginSchema.safeParse(req.body)
    if (!body.success) {
      res
        .status(400)
        .json({ error: { code: 'BAD_REQUEST', message: 'tenantSlug and secret are required' } })
      return
    }

    const result = await login(body.data.tenantSlug, body.data.secret, body.data.role)
    if (!result.ok) {
      res
        .status(result.error.statusHttp)
        .json({ error: { code: result.error.code, message: result.error.message } })
      return
    }

    res.json(result.value)
  }),
)

router.post(
  '/refresh',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const body = RefreshSchema.safeParse(req.body)
    if (!body.success) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'refreshToken is required' } })
      return
    }

    const result = await refresh(body.data.refreshToken)
    if (!result.ok) {
      res
        .status(result.error.statusHttp)
        .json({ error: { code: result.error.code, message: result.error.message } })
      return
    }

    res.json(result.value)
  }),
)

router.post(
  '/logout',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const body = LogoutSchema.safeParse(req.body)
    if (!body.success) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'refreshToken is required' } })
      return
    }

    await logout(body.data.refreshToken)
    res.status(204).send()
  }),
)

// POST /auth/public-token/:tenant — issues anonymous chat JWT for public tenants
router.post(
  '/public-token/:tenant',
  asyncRoute(verifyOrigin),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const { tenant } = req.params as { tenant: string }
    if (!tenant) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'tenant is required' } })
      return
    }

    const result = await publicLogin(tenant)
    if (!result.ok) {
      res.status(result.error.statusHttp).json({
        error: { code: result.error.code, message: result.error.message },
      })
      return
    }

    res.json(result.value) // { accessToken: string }
  }),
)

// F1a — passwordless admin login (email + OTP). Rate-limited via the shared `authLimiter`
// applied to the whole /auth router in app.ts.
router.post(
  '/admin/request-otp',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const body = RequestAdminOtpSchema.safeParse(req.body)
    if (!body.success) {
      res
        .status(400)
        .json({
          error: { code: 'BAD_REQUEST', message: 'tenantSlug and a valid email are required' },
        })
      return
    }

    await requestAdminLoginOtp(body.data.tenantSlug, body.data.email)
    // Always 204 — never reveals whether the email is registered (prevents enumeration)
    res.status(204).send()
  }),
)

router.post(
  '/admin/verify-otp',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const body = VerifyAdminOtpSchema.safeParse(req.body)
    if (!body.success) {
      res
        .status(400)
        .json({
          error: { code: 'BAD_REQUEST', message: 'tenantSlug, email and code are required' },
        })
      return
    }

    const result = await verifyAdminLoginOtp(body.data.tenantSlug, body.data.email, body.data.code)
    if (!result.ok) {
      res
        .status(result.error.statusHttp)
        .json({ error: { code: result.error.code, message: result.error.message } })
      return
    }

    res.json(result.value)
  }),
)

export { router as authRouter }
