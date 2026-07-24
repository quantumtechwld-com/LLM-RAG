import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { addToWaitlist, getWaitlist } from '@repositories/waitlist.repository'
import { asyncRoute } from '@core/async-route'
import { requireRole } from '@middleware/require-role'
import { getActiveOfferBySelection } from '@services/operational-catalog.service'
import { isOtpVerified } from '@services/otp.service'

// SEC-016: mergeParams exposes req.params['tenant'] set by app.use('/waitlist/:tenant', ...)
const router = Router({ mergeParams: true })

const AddSchema = z.object({
  paciente: z.string().min(1),
  telefone: z.string().min(1),
  sessionId: z.string().min(1),
  dataPref: z.string().optional(),
  unitId: z.string().min(1),
  specialtyId: z.string().min(1),
  professionalId: z.string().min(1),
  serviceId: z.string().min(1),
  acceptAnyEligibleUnit: z.boolean().optional().default(false),
})

router.post(
  '/',
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenantSlug = req.params['tenant']
    if (!tenantSlug) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Tenant slug is required' } })
      return
    }

    const parsed = AddSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'BAD_REQUEST',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        },
      })
      return
    }

    const {
      paciente,
      telefone,
      sessionId,
      dataPref,
      unitId,
      specialtyId,
      professionalId,
      serviceId,
      acceptAnyEligibleUnit,
    } = parsed.data
    if (!(await isOtpVerified(tenantSlug, sessionId, telefone))) {
      res.status(403).json({
        error: {
          code: 'PHONE_NOT_VERIFIED',
          message: 'Verificação de identidade necessária para entrar na lista de espera.',
        },
      })
      return
    }
    const offer = await getActiveOfferBySelection(tenantSlug, {
      unitId,
      specialtyId,
      professionalId,
      serviceId,
    })
    if (!offer) {
      res.status(422).json({
        error: {
          code: 'INVALID_OFFER',
          message: 'A combinação de oferta não está ativa para este tenant.',
        },
      })
      return
    }

    const id = await addToWaitlist({
      tenantSlug,
      paciente,
      telefone,
      ...(dataPref ? { dataPref } : {}),
      offer: { offerId: offer.id, unitId, specialtyId, professionalId, serviceId },
      acceptAnyEligibleUnit,
    })

    res.status(201).json({ id, paciente, status: 'waiting' })
  }),
)

router.get(
  '/',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenantSlug = req.params['tenant']
    if (!tenantSlug) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Tenant slug is required' } })
      return
    }

    const { entries, total } = await getWaitlist(tenantSlug)
    res.json({ total, entries })
  }),
)

export { router as waitlistRouter }
