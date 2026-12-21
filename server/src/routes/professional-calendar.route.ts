import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { asyncRoute } from '@core/async-route'
import { requireRole } from '@middleware/require-role'
import { logger } from '../logger'
import {
  CalendarIntegrationError,
  completeProfessionalCalendarAuthorization,
  consumeProfessionalCalendarOAuthState,
  createProfessionalCalendarAuthorization,
  getProfessionalCalendarConnectionStatus,
  listProfessionalCalendarConnectionStatuses,
  revokeProfessionalCalendarConnection,
  setProfessionalCalendarAvailabilityEnabled,
} from '@services/google-calendar.service'

const ProfessionalParamsSchema = z.object({
  tenant: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  professionalId: z.string().trim().min(1).max(100),
})

const TenantSlugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const AvailabilityBodySchema = z.object({ enabled: z.boolean() })

const CallbackQuerySchema = z
  .object({
    code: z.string().min(1).max(4096).optional(),
    state: z.string().min(1).max(256).optional(),
    error: z.string().min(1).max(100).optional(),
  })
  .superRefine((query, context) => {
    if (!query.state) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['state'],
        message: 'state obrigatório',
      })
    }
    if (!query.error && !query.code) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['code'], message: 'code obrigatório' })
    }
  })

function getCalendarAdminRedirect(
  tenantSlug: string,
  professionalId: string,
  outcome: 'connected' | 'error',
): string {
  const query = new URLSearchParams({
    googleCalendar: outcome,
    professionalId,
  })
  return `/${tenantSlug}/admin?${query.toString()}`
}

function sendCalendarError(response: Response, error: unknown): void {
  if (error instanceof CalendarIntegrationError) {
    response.status(error.statusCode).json({
      data: null,
      error: { code: error.code, message: error.message },
    })
    return
  }
  response.status(502).json({
    data: null,
    error: {
      code: 'CALENDAR_UNAVAILABLE',
      message: 'Google Calendar está temporariamente indisponível.',
    },
  })
}

export const professionalCalendarRouter = Router({ mergeParams: true })

professionalCalendarRouter.get(
  '/professionals',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = TenantSlugSchema.safeParse(req.params['tenant'])
    if (!tenant.success) {
      res.status(400).json({
        data: [],
        error: { code: 'BAD_REQUEST', message: 'Tenant inválido.' },
      })
      return
    }
    res.setHeader('Cache-Control', 'no-store')
    const data = await listProfessionalCalendarConnectionStatuses(tenant.data)
    res.status(200).json({ data, error: null })
  }),
)

professionalCalendarRouter.patch(
  '/professionals/:professionalId/availability',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const params = ProfessionalParamsSchema.safeParse(req.params)
    const body = AvailabilityBodySchema.safeParse(req.body)
    if (!params.success || !body.success) {
      res.status(400).json({
        data: null,
        error: { code: 'BAD_REQUEST', message: 'Parâmetros de disponibilidade inválidos.' },
      })
      return
    }
    try {
      const data = await setProfessionalCalendarAvailabilityEnabled(
        params.data.tenant,
        params.data.professionalId,
        body.data.enabled,
      )
      res.setHeader('Cache-Control', 'no-store')
      res.json({ data, error: null })
    } catch (error) {
      sendCalendarError(res, error)
    }
  }),
)

professionalCalendarRouter.post(
  '/professionals/:professionalId/connect',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const params = ProfessionalParamsSchema.safeParse(req.params)
    if (!params.success) {
      res.status(400).json({
        data: null,
        error: { code: 'BAD_REQUEST', message: 'Tenant ou profissional inválido.' },
      })
      return
    }
    const actorId: unknown = res.locals['actorEmail']
    if (typeof actorId !== 'string' || !actorId) {
      res.status(403).json({
        data: null,
        error: {
          code: 'ACTOR_ID_REQUIRED',
          message: 'É necessária uma conta individual de administrador.',
        },
      })
      return
    }
    try {
      const data = await createProfessionalCalendarAuthorization(
        params.data.tenant,
        params.data.professionalId,
        actorId,
      )
      res.json({ data, error: null })
    } catch (error) {
      if (!(error instanceof CalendarIntegrationError)) {
        logger.error(
          {
            event: 'calendar.oauth.start_failed',
            tenantSlug: params.data.tenant,
            professionalId: params.data.professionalId,
          },
          'Unable to start Google Calendar authorization',
        )
      }
      sendCalendarError(res, error)
    }
  }),
)

professionalCalendarRouter.get(
  '/professionals/:professionalId',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const params = ProfessionalParamsSchema.safeParse(req.params)
    if (!params.success) {
      res.status(400).json({
        data: null,
        error: { code: 'BAD_REQUEST', message: 'Tenant ou profissional inválido.' },
      })
      return
    }
    const data = await getProfessionalCalendarConnectionStatus(
      params.data.tenant,
      params.data.professionalId,
    )
    if (!data.connected && !('status' in data)) {
      res.status(404).json({
        data: null,
        error: {
          code: 'CALENDAR_NOT_CONNECTED',
          message: 'Calendar não ligado para este profissional.',
        },
      })
      return
    }
    res.json({ data, error: null })
  }),
)

professionalCalendarRouter.delete(
  '/professionals/:professionalId',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const params = ProfessionalParamsSchema.safeParse(req.params)
    if (!params.success) {
      res.status(400).json({
        data: null,
        error: { code: 'BAD_REQUEST', message: 'Tenant ou profissional inválido.' },
      })
      return
    }
    const data = await revokeProfessionalCalendarConnection(
      params.data.tenant,
      params.data.professionalId,
    )
    if (!data.revoked) {
      res.status(404).json({
        data: null,
        error: {
          code: 'CALENDAR_NOT_CONNECTED',
          message: 'Calendar não ligado para este profissional.',
        },
      })
      return
    }
    res.json({ data, error: null })
  }),
)

export const googleCalendarCallbackRouter = Router()

googleCalendarCallbackRouter.get(
  '/',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const query = CallbackQuerySchema.safeParse(req.query)
    if (!query.success) {
      res.status(400).json({
        data: null,
        error: { code: 'BAD_REQUEST', message: 'Parâmetros de callback inválidos.' },
      })
      return
    }
    if (!query.data.state) {
      res.status(400).json({
        data: null,
        error: { code: 'BAD_REQUEST', message: 'Parâmetros de callback inválidos.' },
      })
      return
    }

    let validatedState: Awaited<ReturnType<typeof consumeProfessionalCalendarOAuthState>>
    try {
      validatedState = await consumeProfessionalCalendarOAuthState(query.data.state)
    } catch {
      res.status(400).json({
        data: null,
        error: {
          code: 'INVALID_OAUTH_STATE',
          message: 'A autorização expirou ou já não é válida. Inicie novamente a ligação.',
        },
      })
      return
    }

    const tenantSlug = TenantSlugSchema.safeParse(validatedState.tenantSlug)
    if (!tenantSlug.success) {
      res.status(400).json({
        data: null,
        error: { code: 'INVALID_OAUTH_STATE', message: 'A autorização já não é válida.' },
      })
      return
    }

    if (query.data.error) {
      res.redirect(
        303,
        getCalendarAdminRedirect(tenantSlug.data, validatedState.professionalId, 'error'),
      )
      return
    }
    if (!query.data.code) {
      res.status(400).json({
        data: null,
        error: { code: 'BAD_REQUEST', message: 'Parâmetros de callback inválidos.' },
      })
      return
    }

    try {
      await completeProfessionalCalendarAuthorization(query.data.code, validatedState)
    } catch {
      res.redirect(
        303,
        getCalendarAdminRedirect(tenantSlug.data, validatedState.professionalId, 'error'),
      )
      return
    }
    res.redirect(
      303,
      getCalendarAdminRedirect(tenantSlug.data, validatedState.professionalId, 'connected'),
    )
  }),
)
