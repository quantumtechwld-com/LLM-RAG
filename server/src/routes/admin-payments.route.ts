import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { asyncRoute } from '@core/async-route'
import { requireRole } from '@middleware/require-role'
import { paginationQueryFields, resolvePagination } from '@core/pagination'
import { resolveActor } from '@core/audit-actor'
import { listPayments, findPaymentById } from '@repositories/payment.repository'
import { settlePaymentBalance } from '@services/payment/payment.service'
import type { PaymentStatus } from '@models/payment.model'

const router = Router({ mergeParams: true })

const PAYMENT_STATUSES = [
  'pending',
  'paid',
  'failed',
  'expired',
  'cancelled',
  'refund_pending',
  'refunded',
  'refund_failed',
] as const

// T07-004: ISO 8601 datetime strings for date range filters
const ListPaymentsQuerySchema = z.object({
  status: z.enum(PAYMENT_STATUSES).optional(),
  method: z.string().optional(),
  dateFrom: z.string().datetime({ offset: true }).optional(),
  dateTo: z.string().datetime({ offset: true }).optional(),
  ...paginationQueryFields,
})

// ── GET /admin/:tenant/payments ───────────────────────────────────────────────
router.get(
  '/',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response) => {
    const tenant = req.params['tenant'] ?? ''
    const query = ListPaymentsQuerySchema.safeParse(req.query)
    if (!query.success) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: query.error.message } })
      return
    }
    const { status, method, dateFrom, dateTo } = query.data
    const pagination = resolvePagination(query.data)
    const { payments, total } = await listPayments(
      tenant,
      {
        ...(status ? { status: status as PaymentStatus } : {}),
        ...(method ? { method } : {}),
        ...(dateFrom ? { dateFrom } : {}),
        ...(dateTo ? { dateTo } : {}),
      },
      pagination,
    )
    // T07-008: consistent envelope — data field wraps paginated results
    res.json({ data: payments, total, page: pagination.page, limit: pagination.limit })
  }),
)

// ── GET /admin/:tenant/payments/:id ──────────────────────────────────────────
router.get(
  '/:id',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response) => {
    const tenant = req.params['tenant'] ?? ''
    const id = req.params['id'] ?? ''
    const payment = await findPaymentById(tenant, id)
    if (!payment) {
      res
        .status(404)
        .json({ error: { code: 'PAYMENT_NOT_FOUND', message: `Payment ${id} not found` } })
      return
    }
    res.json({ data: payment })
  }),
)

// ── PATCH /admin/:tenant/payments/:id/settle-balance ─────────────────────────
router.patch(
  '/:id/settle-balance',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response) => {
    const tenant = req.params['tenant'] ?? ''
    const id = req.params['id'] ?? ''
    const actor = resolveActor(res)
    const result = await settlePaymentBalance(tenant, id, actor)

    if (result === 'not_found') {
      res
        .status(404)
        .json({ error: { code: 'PAYMENT_NOT_FOUND', message: `Payment ${id} not found` } })
      return
    }
    if (result === 'not_a_deposit') {
      res.status(422).json({
        error: {
          code: 'NOT_A_DEPOSIT',
          message: 'This payment is not a deposit — no balance to settle',
        },
      })
      return
    }
    if (result === 'already_settled') {
      res
        .status(409)
        .json({ error: { code: 'ALREADY_SETTLED', message: 'Balance already settled' } })
      return
    }

    const payment = await findPaymentById(tenant, id)
    res.json({ data: payment })
  }),
)

export default router
