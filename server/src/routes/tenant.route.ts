import { Router, type Request, type Response } from 'express'
import { getTenant } from '@services/tenant.service'
import { asyncRoute } from '@core/async-route'

const router = Router()

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/

router.get(
  '/:slug',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const { slug } = req.params
    if (!slug) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Tenant slug required' } })
      return
    }
    if (!SLUG_RE.test(slug)) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Invalid tenant slug' } })
      return
    }
    const result = await getTenant(slug)
    if (!result.ok) {
      res.status(result.error.statusHttp).json({
        error: { code: result.error.code, message: result.error.message },
      })
      return
    }
    res.json({ name: result.value.persona.name, ui: result.value.ui })
  }),
)

export { router as tenantRouter }
