import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import OpenAI from 'openai'
import { asyncRoute } from '@core/async-route'
import { resolveActor } from '@core/audit-actor'
import { logger } from '../logger'
import { requireRole } from '@middleware/require-role'
import {
  listAppointments,
  updateAppointmentStatus,
  getAppointmentStats,
  cancelAppointment,
} from '@repositories/appointment.repository'
import { markAppointmentAttended } from '@services/return-grant.service'
import { listActiveOffers } from '@services/operational-catalog.service'
import {
  createManualAppointment,
  listAvailableSlotsForAdmin,
  rescheduleManualAppointment,
} from '@services/appointment-admin.service'
import {
  getWaitlist,
  getWaitlistCount,
  getWaitlistEntryById,
  cancelWaitlistEntry,
} from '@repositories/waitlist.repository'
import { getOperationalCatalog } from '@repositories/operational-catalog.repository'
import {
  offerSpecificWaitlistEntry,
  promoteWaitlistAfterCancellation,
} from '@services/waitlist-automatic.service'
import { sendManualCancellationNotification } from '@services/notification.service'
import { getSessionStats } from '@repositories/session.repository'
import { listPatientProfiles, deletePatientProfile } from '@repositories/patient-profile.repository'
import {
  listUsers,
  createUser,
  updateUser,
  deleteUser,
  findUserByEmail,
  findUserById,
  countActiveSuperAdmins,
} from '@repositories/user.repository'
import type { IUser } from '@models/user.model'
import { AppointmentModel } from '@models/appointment.model'
import { SessionModel } from '@models/session.model'
import { WaitlistModel } from '@models/waitlist.model'
import { FeedbackModel } from '@models/feedback.model'
import { AuditLogModel, AUDIT_ACTIONS } from '@models/audit-log.model'
import { listAuditLogs } from '@repositories/audit-log.repository'
import { getTenant } from '@services/tenant.service'
import {
  createProfessionalAbsence,
  listProfessionalAbsences,
  removeProfessionalAbsence,
} from '@services/professional-absence.service'
import { paginationQueryFields, resolvePagination } from '@core/pagination'
import { cancelPaymentForAppointment } from '@services/payment/payment.service'
import {
  getWhatsAppConversation,
  getWhatsAppHandoff,
  listWhatsAppConversations,
  setWhatsAppHandoff,
  reserveWhatsAppHumanMessage,
  finishWhatsAppHumanMessage,
  appendMessage,
} from '@repositories/session.repository'
import { sendTenantWhatsAppMessage } from '@services/whatsapp-outbound.service'

const QUERY_STATUSES = ['active', 'attended', 'no_show', 'cancelled', 'pending_payment'] as const
const UPDATE_STATUSES = ['active', 'attended', 'no_show', 'cancelled'] as const

const AppointmentsQuerySchema = z.object({
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  status: z.enum(QUERY_STATUSES).optional(),
  ...paginationQueryFields,
})

const UpdateAppointmentStatusBodySchema = z.object({
  status: z.enum(UPDATE_STATUSES),
  notify: z.boolean().optional(),
})

const DeleteGdprParamsSchema = z
  .object({
    telefone: z.string().min(1),
  })
  .transform(({ telefone }) => {
    const normalized = telefone.replace(/\D/g, '')
    return { normalized }
  })
  .refine(({ normalized }) => normalized.length >= 9, {
    message: 'Telefone inválido.',
  })

const ADMIN_USER_ROLES = ['knowledge_manager', 'super_admin'] as const

const WaitlistQuerySchema = z.object(paginationQueryFields)

const PatientsQuerySchema = z.object(paginationQueryFields)

const UsersQuerySchema = z.object(paginationQueryFields)

const AbsencesQuerySchema = z.object(paginationQueryFields)

const ConversationsQuerySchema = z.object({
  status: z.enum(['bot', 'waiting_human', 'human_active']).optional(),
  ...paginationQueryFields,
})

const HumanMessageSchema = z.object({
  body: z
    .string()
    .trim()
    .min(1, 'A mensagem não pode estar vazia')
    .max(16000, 'Mensagem demasiado longa'),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
})

const CreateUserBodySchema = z.object({
  email: z.string().email(),
  name: z.string().trim().min(1).max(200),
  role: z.enum(ADMIN_USER_ROLES),
})

const UpdateUserBodySchema = z
  .object({
    role: z.enum(ADMIN_USER_ROLES).optional(),
    active: z.boolean().optional(),
    name: z.string().trim().min(1).max(200).optional(),
  })
  .refine(
    (data) => data.role !== undefined || data.active !== undefined || data.name !== undefined,
    {
      message: 'role, active or name is required',
    },
  )

const AuditLogQuerySchema = z.object({
  action: z.enum(AUDIT_ACTIONS).optional(),
  actor: z.string().min(1).optional(),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
})

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/

const CreateAbsenceBodySchema = z
  .object({
    professionalId: z.string().min(1),
    dateFrom: z.string().regex(DATE_ONLY_REGEX, 'dateFrom deve ter o formato YYYY-MM-DD'),
    dateTo: z.string().regex(DATE_ONLY_REGEX, 'dateTo deve ter o formato YYYY-MM-DD'),
    reason: z.string().max(500).optional(),
  })
  .refine((data) => data.dateFrom <= data.dateTo, {
    message: 'dateFrom deve ser anterior ou igual a dateTo',
    path: ['dateTo'],
  })

// F3 — CRUD manual de consultas (Admin)
const AvailableSlotsQuerySchema = z.object({
  professionalId: z.string().min(1),
  date: z.string().regex(DATE_ONLY_REGEX, 'date deve ter o formato YYYY-MM-DD'),
})

const CreateManualAppointmentBodySchema = z.object({
  offerId: z.string().min(1),
  paciente: z.string().min(1),
  telefone: z.string().min(1).optional(),
  data: z.string().regex(DATE_ONLY_REGEX, 'data deve ter o formato YYYY-MM-DD'),
  hora: z.string().regex(/^\d{2}:\d{2}$/, 'hora deve ter o formato HH:mm'),
  notify: z.boolean(),
})

const RescheduleAppointmentBodySchema = z
  .object({
    data: z.string().regex(DATE_ONLY_REGEX, 'data deve ter o formato YYYY-MM-DD').optional(),
    hora: z
      .string()
      .regex(/^\d{2}:\d{2}$/, 'hora deve ter o formato HH:mm')
      .optional(),
    professionalId: z.string().min(1).optional(),
    notify: z.boolean(),
  })
  .refine((d) => d.data !== undefined || d.hora !== undefined || d.professionalId !== undefined, {
    message: 'Indique pelo menos um de: data, hora ou professionalId.',
  })

// Acções manuais do Admin sobre a fila de espera (cancelar entrada / reenviar notificação de vaga)
const NotifyWaitlistBodySchema = z.object({
  data: z.string().regex(DATE_ONLY_REGEX, 'data deve ter o formato YYYY-MM-DD'),
  hora: z.string().regex(/^\d{2}:\d{2}$/, 'hora deve ter o formato HH:mm'),
})

const router = Router({ mergeParams: true })

// GET /admin/:tenant/appointments?dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD&status=active
router.get(
  '/appointments',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const query = AppointmentsQuerySchema.safeParse(req.query)
    if (!query.success) {
      res.status(400).json({
        error: {
          code: 'BAD_REQUEST',
          message: `status inválido. Valores aceites: ${QUERY_STATUSES.join(', ')}`,
        },
      })
      return
    }

    const { dateFrom, dateTo, status } = query.data
    const pagination = resolvePagination(query.data)

    const { appointments, total } = await listAppointments(
      tenant,
      {
        ...(dateFrom ? { dateFrom } : {}),
        ...(dateTo ? { dateTo } : {}),
        ...(status ? { status } : {}),
      },
      pagination,
    )
    res.json({ tenant, total, page: pagination.page, limit: pagination.limit, appointments })
  }),
)

// PATCH /admin/:tenant/appointments/:id/status  body: { status }
router.patch(
  '/appointments/:id/status',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const id = req.params['id'] ?? ''
    const body = UpdateAppointmentStatusBodySchema.safeParse(req.body)
    if (!body.success) {
      res.status(400).json({
        error: {
          code: 'BAD_REQUEST',
          message: `status obrigatório. Valores aceites: ${UPDATE_STATUSES.join(', ')}`,
        },
      })
      return
    }

    const { status, notify } = body.data

    if (status === 'cancelled') {
      const cancelled = await cancelAppointment(id, tenant)
      if (!cancelled) {
        res.status(404).json({
          error: {
            code: 'NOT_FOUND',
            message: `Consulta ${id} não encontrada para o tenant ${tenant}`,
          },
        })
        return
      }
      // Se estava em pending_payment, marcar o registo de pagamento como cancelled também.
      if (cancelled.originalStatus === 'pending_payment') {
        cancelPaymentForAppointment(tenant, id).catch((err: unknown) =>
          logger.error({ err }, 'Failed to cancel payment record for admin-cancelled appointment'),
        )
      }
      if (notify && cancelled.telefone) {
        sendManualCancellationNotification({
          // SMS destinado ao paciente — usa o shortCode amigável, não o ObjectId da rota.
          consultaId: cancelled.shortCode,
          paciente: cancelled.paciente,
          date: cancelled.date,
          time: cancelled.time,
          tenantSlug: tenant,
          telefone: cancelled.telefone,
        }).catch((err: unknown) =>
          logger.error({ err }, 'Failed to send manual cancellation notification'),
        )
      }
      await promoteWaitlistAfterCancellation(tenant, cancelled)
      res.json({ id, status })
      return
    }

    const actor = resolveActor(res)
    const updated =
      status === 'attended'
        ? await markAppointmentAttended(id, tenant, actor)
        : await updateAppointmentStatus(id, tenant, status)
    if (!updated) {
      res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          message: `Consulta ${id} não encontrada para o tenant ${tenant}`,
        },
      })
      return
    }

    res.json({ id, status })
  }),
)

// ─── F3 — CRUD manual de consultas ───────────────────────────────────────────
// Permite ao Admin criar e reagendar consultas directamente (sem passar pelo chat/LLM),
// reaproveitando toda a validação de oferta e de conflito de slot já usada pelo agente
// (ver server/src/services/appointment-admin.service.ts). Acesso liberado a qualquer
// role autenticado (tenant_editor), ao contrário do resto da gestão de agenda.

// GET /admin/:tenant/appointments/offers
router.get(
  '/appointments/offers',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const offers = await listActiveOffers(tenant)
    res.json({ tenant, total: offers.length, offers })
  }),
)

// GET /admin/:tenant/appointments/available-slots?professionalId=&date=YYYY-MM-DD
router.get(
  '/appointments/available-slots',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const query = AvailableSlotsQuerySchema.safeParse(req.query)
    if (!query.success) {
      res.status(400).json({
        error: {
          code: 'BAD_REQUEST',
          message: query.error.issues[0]?.message ?? 'Parâmetros inválidos.',
        },
      })
      return
    }

    const slots = await listAvailableSlotsForAdmin(
      tenant,
      query.data.professionalId,
      query.data.date,
    )
    res.json({ tenant, professionalId: query.data.professionalId, date: query.data.date, slots })
  }),
)

// POST /admin/:tenant/appointments  body: { offerId, paciente, telefone?, data, hora, notify }
router.post(
  '/appointments',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const body = CreateManualAppointmentBodySchema.safeParse(req.body)
    if (!body.success) {
      res.status(400).json({
        error: {
          code: 'BAD_REQUEST',
          message: body.error.issues[0]?.message ?? 'Dados de consulta inválidos.',
        },
      })
      return
    }

    const actor = resolveActor(res)

    const result = await createManualAppointment(tenant, body.data)
    if (!result.ok) {
      res.status(409).json({ error: { code: 'CONFLICT', message: result.error } })
      return
    }

    await AuditLogModel.create({
      tenant,
      action: 'appointment_created_manual',
      source: `appointment:${result.appointmentId}`,
      actor,
      details: { offerId: body.data.offerId, data: body.data.data, hora: body.data.hora },
    })

    res.status(201).json({ id: result.appointmentId })
  }),
)

// PATCH /admin/:tenant/appointments/:id/reschedule  body: { data?, hora?, professionalId?, notify }
router.patch(
  '/appointments/:id/reschedule',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const id = req.params['id'] ?? ''
    const body = RescheduleAppointmentBodySchema.safeParse(req.body)
    if (!body.success) {
      res.status(400).json({
        error: {
          code: 'BAD_REQUEST',
          message: body.error.issues[0]?.message ?? 'Dados de reagendamento inválidos.',
        },
      })
      return
    }

    const actor = resolveActor(res)

    const result = await rescheduleManualAppointment(tenant, id, body.data)
    if (!result.ok) {
      const notFound = result.error.startsWith('Consulta não encontrada')
      res
        .status(notFound ? 404 : 409)
        .json({ error: { code: notFound ? 'NOT_FOUND' : 'CONFLICT', message: result.error } })
      return
    }

    await AuditLogModel.create({
      tenant,
      action: 'appointment_rescheduled_manual',
      source: `appointment:${id}`,
      actor,
      details: {
        ...(body.data.data ? { data: body.data.data } : {}),
        ...(body.data.hora ? { hora: body.data.hora } : {}),
        ...(body.data.professionalId ? { professionalId: body.data.professionalId } : {}),
      },
    })

    res.json({ id: result.appointmentId })
  }),
)

// GET /admin/:tenant/waitlist?page=&limit=
router.get(
  '/waitlist',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const query = WaitlistQuerySchema.safeParse(req.query)
    if (!query.success) {
      res
        .status(400)
        .json({ error: { code: 'BAD_REQUEST', message: 'Parâmetros de paginação inválidos.' } })
      return
    }
    const pagination = resolvePagination(query.data)

    const [{ entries, total }, catalog] = await Promise.all([
      getWaitlist(tenant, pagination),
      getOperationalCatalog(tenant),
    ])
    const specialtyNameById = new Map((catalog?.specialties ?? []).map((s) => [s.id, s.name]))
    const enrichedEntries = entries.map((entry) => ({
      ...entry,
      ...(entry.specialtyId
        ? { specialtyName: specialtyNameById.get(entry.specialtyId) ?? entry.specialtyId }
        : {}),
    }))
    res.json({
      tenant,
      total,
      page: pagination.page,
      limit: pagination.limit,
      entries: enrichedEntries,
    })
  }),
)

// DELETE /admin/:tenant/waitlist/:id — cancela manualmente uma entrada da fila de espera
router.delete(
  '/waitlist/:id',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const id = req.params['id'] ?? ''

    // Buscar a entrada ANTES de cancelar — cancelWaitlistEntry só devolve boolean, não os
    // dados da entrada, e depois de cancelada o registo já não está mais activo para reler.
    const entry = await getWaitlistEntryById(tenant, id)

    const cancelled = await cancelWaitlistEntry(tenant, id)
    if (!cancelled) {
      res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          message: `Entrada ${id} não encontrada ou já não está activa.`,
        },
      })
      return
    }

    const actor = resolveActor(res)

    await AuditLogModel.create({
      tenant,
      action: 'waitlist_entry_cancelled',
      source: `waitlist:${id}`,
      actor,
      details: entry
        ? {
            paciente: entry.paciente,
            telefone: entry.telefone,
            ...(entry.dataPref ? { dataPref: entry.dataPref } : {}),
          }
        : {},
    })

    res.json({ id, status: 'cancelled' })
  }),
)

// POST /admin/:tenant/waitlist/:id/notify  body: { data, hora } — reenvia manualmente o SMS de vaga disponível
router.post(
  '/waitlist/:id/notify',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const id = req.params['id'] ?? ''
    const body = NotifyWaitlistBodySchema.safeParse(req.body)
    if (!body.success) {
      res.status(400).json({
        error: {
          code: 'BAD_REQUEST',
          message: body.error.issues[0]?.message ?? 'Dados inválidos.',
        },
      })
      return
    }

    const entry = await getWaitlistEntryById(tenant, id)
    if (!entry || entry.status !== 'waiting' || !entry.offer) {
      res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          message: `Entrada ${id} não encontrada ou já não está activa.`,
        },
      })
      return
    }

    const sent = await offerSpecificWaitlistEntry({
      tenantSlug: tenant,
      entryId: id,
      offer: entry.offer,
      date: body.data.data,
      time: body.data.hora,
    })
    if (!sent) {
      res.status(409).json({
        error: {
          code: 'WAITLIST_OFFER_UNAVAILABLE',
          message:
            'A vaga não está disponível, a oferta já foi enviada ou o SMS não pôde ser entregue.',
        },
      })
      return
    }

    const actor = resolveActor(res)

    await AuditLogModel.create({
      tenant,
      action: 'waitlist_entry_notified',
      source: `waitlist:${id}`,
      actor,
      details: { data: body.data.data, hora: body.data.hora },
    })

    res.json({ id, status: 'notified' })
  }),
)

// GET /admin/:tenant/analytics
router.get(
  '/analytics',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const [sessions, appointments, waitlistCount] = await Promise.all([
      getSessionStats(tenant),
      getAppointmentStats(tenant),
      getWaitlistCount(tenant),
    ])
    res.json({ tenant, sessions, appointments, waitlistCount })
  }),
)

// GET /admin/:tenant/analytics/summary — AI-generated insight about the clinic's current state
router.get(
  '/analytics/summary',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const lang = (req.query['lang'] as string | undefined) ?? 'pt'

    const tenantResult = await getTenant(tenant)
    if (!tenantResult.ok) {
      res.status(404).json({ error: { code: 'NOT_FOUND' } })
      return
    }
    const config = tenantResult.value

    const [sessions, appointments, waitlistCount] = await Promise.all([
      getSessionStats(tenant),
      getAppointmentStats(tenant),
      getWaitlistCount(tenant),
    ])

    const apptTotal = Object.values(appointments).reduce((s, v) => s + v, 0)
    const attended = appointments['attended'] ?? 0
    const noShow = appointments['no_show'] ?? 0
    const active = appointments['active'] ?? 0
    const cancelled = appointments['cancelled'] ?? 0
    const attendanceRate = apptTotal > 0 ? Math.round((attended / apptTotal) * 100) : 0
    const trend7d = sessions.last7days.map((d) => `${d.date}: ${d.count}`).join(', ')

    const langInstruction =
      lang === 'en'
        ? 'Reply in English.'
        : lang === 'es'
          ? 'Responde en español.'
          : 'Responde em português europeu.'

    const prompt = `És um assistente de análise para o serviço "${config.ui.displayName}".

Dados actuais (período recente):
- Sessões de chat no total: ${sessions.total}
- Sessões últimos 7 dias: ${trend7d}
- Marcações totais: ${apptTotal} (activas: ${active}, atendidas: ${attended}, canceladas: ${cancelled}, faltas: ${noShow})
- Taxa de comparência: ${attendanceRate}%
- Lista de espera activa: ${waitlistCount} entradas

${langInstruction}
Elabora uma análise concisa (3-4 frases) com os pontos mais relevantes para a gestão da clínica.
Identifica tendências, alertas e uma recomendação prática. Sem formatação markdown — texto simples.`

    try {
      const openai = new OpenAI()
      const completion = await openai.chat.completions.create({
        model: config.llm.model,
        temperature: 0.4,
        max_tokens: 300,
        messages: [{ role: 'user', content: prompt }],
      })
      const summary = completion.choices[0]?.message.content ?? ''
      res.json({ tenant, summary, generatedAt: new Date().toISOString() })
    } catch (err) {
      logger.error(
        { err, event: 'analytics.summary.failed', tenant },
        'AI summary generation failed',
      )
      res
        .status(503)
        .json({ error: { code: 'LLM_FAILED', message: 'Não foi possível gerar a análise.' } })
    }
  }),
)

// GET /admin/:tenant/patients?page=&limit=
router.get(
  '/patients',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const query = PatientsQuerySchema.safeParse(req.query)
    if (!query.success) {
      res
        .status(400)
        .json({ error: { code: 'BAD_REQUEST', message: 'Parâmetros de paginação inválidos.' } })
      return
    }
    const pagination = resolvePagination(query.data)
    const { profiles, total } = await listPatientProfiles(tenant, pagination)
    res.json({ tenant, total, page: pagination.page, limit: pagination.limit, profiles })
  }),
)

// DELETE /admin/:tenant/gdpr/:telefone — GDPR Art. 17 Right to Erasure
router.delete(
  '/gdpr/:telefone',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const params = DeleteGdprParamsSchema.safeParse(req.params)
    if (!params.success) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Telefone inválido.' } })
      return
    }
    const { normalized } = params.data
    const phoneRegex = new RegExp(`(\\+?${normalized}|${normalized.slice(-9)})`)
    const tenantFilter = { tenantSlug: tenant }

    const [appts, profile, waitlist, feedback] = await Promise.all([
      AppointmentModel.deleteMany({ ...tenantFilter, telefone: { $regex: phoneRegex } }),
      deletePatientProfile(normalized, tenant),
      WaitlistModel.deleteMany({ ...tenantFilter, telefone: { $regex: phoneRegex } }),
      FeedbackModel.deleteMany({ ...tenantFilter, question: { $regex: phoneRegex } }),
      // GAP-16: PaymentModel records are intentionally NOT deleted here.
      // Legal basis: RGPD Art. 17(3)(b) — retention required for compliance with a legal obligation
      // (Código Comercial Art. 40 — 10-year fiscal retention obligation for financial records).
      // Sprint 2 mitigation: pseudonymise the telefone field in Payment records (replace with
      // a hashed token) so financial data is retained without linking back to the data subject.
    ])

    // Expurge phone from session messages (best-effort)
    await SessionModel.updateMany(
      { ...tenantFilter, 'messages.content': { $regex: phoneRegex } },
      { $pull: { messages: { content: { $regex: phoneRegex } } } },
    )

    const deleted = {
      appointments: appts.deletedCount,
      profile,
      waitlist: waitlist.deletedCount,
      feedback: feedback.deletedCount,
    }

    // Audit log
    await AuditLogModel.create({
      tenant,
      action: 'gdpr_delete',
      source: `telefone:${normalized.slice(-4).padStart(normalized.length, '*')}`,
      actor: resolveActor(res),
      details: deleted,
    })

    res.json({ tenant, deleted })
  }),
)

// ─── F1a — Users & Roles dinâmico por tenant ─────────────────────────────────
// Gestão restrita a super_admin: cria/edita/desactiva/remove utilizadores admin (login
// passwordless via email+OTP — ver services/user-auth.service.ts).

// GET /admin/:tenant/users?page=&limit=
router.get(
  '/users',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const query = UsersQuerySchema.safeParse(req.query)
    if (!query.success) {
      res
        .status(400)
        .json({ error: { code: 'BAD_REQUEST', message: 'Parâmetros de paginação inválidos.' } })
      return
    }
    const pagination = resolvePagination(query.data)
    const { users, total } = await listUsers(tenant, pagination)
    res.json({ tenant, total, page: pagination.page, limit: pagination.limit, users })
  }),
)

// POST /admin/:tenant/users  body: { email, role }
router.post(
  '/users',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const body = CreateUserBodySchema.safeParse(req.body)
    if (!body.success) {
      res.status(400).json({
        error: {
          code: 'BAD_REQUEST',
          message: `nome, email válido e role (${ADMIN_USER_ROLES.join('|')}) são obrigatórios`,
        },
      })
      return
    }

    const existing = await findUserByEmail(tenant, body.data.email)
    if (existing) {
      res.status(409).json({
        error: {
          code: 'CONFLICT',
          message: 'Já existe um utilizador com este email para este tenant.',
        },
      })
      return
    }

    const user = await createUser(tenant, body.data.email, body.data.role, body.data.name)
    await AuditLogModel.create({
      tenant,
      action: 'user_created',
      source: `user:${user.id}`,
      actor: resolveActor(res),
      details: { name: user.name, email: user.email, role: user.role },
    })
    res.status(201).json({ user })
  }),
)

// PATCH /admin/:tenant/users/:id  body: { role?, active? }
router.patch(
  '/users/:id',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const id = req.params['id'] ?? ''
    const body = UpdateUserBodySchema.safeParse(req.body)
    if (!body.success) {
      res.status(400).json({
        error: { code: 'BAD_REQUEST', message: 'role, active e/ou name devem ser fornecidos' },
      })
      return
    }

    const target = await findUserById(tenant, id)
    if (!target) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Utilizador não encontrado.' } })
      return
    }

    // Prevent a tenant from locking itself out of the Admin panel: block the change if it
    // would leave zero active super_admin users.
    const losesActiveSuperAdmin =
      target.role === 'super_admin' &&
      target.active &&
      ((body.data.role !== undefined && body.data.role !== 'super_admin') ||
        body.data.active === false)
    if (losesActiveSuperAdmin && (await countActiveSuperAdmins(tenant)) <= 1) {
      res.status(409).json({
        error: {
          code: 'CONFLICT',
          message: 'Não é possível remover o último super_admin activo do tenant.',
        },
      })
      return
    }

    const changes: Partial<Pick<IUser, 'role' | 'active' | 'name'>> = {}
    if (body.data.role !== undefined) changes.role = body.data.role
    if (body.data.active !== undefined) changes.active = body.data.active
    if (body.data.name !== undefined) changes.name = body.data.name
    const updated = await updateUser(tenant, id, changes)
    await AuditLogModel.create({
      tenant,
      action: 'user_updated',
      source: `user:${id}`,
      actor: resolveActor(res),
      details: body.data,
    })
    res.json({ user: updated })
  }),
)

// DELETE /admin/:tenant/users/:id
router.delete(
  '/users/:id',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const id = req.params['id'] ?? ''

    const target = await findUserById(tenant, id)
    if (!target) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Utilizador não encontrado.' } })
      return
    }

    if (
      target.role === 'super_admin' &&
      target.active &&
      (await countActiveSuperAdmins(tenant)) <= 1
    ) {
      res.status(409).json({
        error: {
          code: 'CONFLICT',
          message: 'Não é possível remover o último super_admin activo do tenant.',
        },
      })
      return
    }

    await deleteUser(tenant, id)
    await AuditLogModel.create({
      tenant,
      action: 'user_deleted',
      source: `user:${id}`,
      actor: resolveActor(res),
      details: { name: target.name ?? target.email, email: target.email, role: target.role },
    })
    res.status(204).send()
  }),
)

// ─── F1 — Audit log + filtros ────────────────────────────────────────────────
// Consulta apenas de leitura, restrita a super_admin, paginada e com filtros por
// acção/actor/intervalo de datas.

// GET /admin/:tenant/audit-log?action=&actor=&dateFrom=&dateTo=&page=&limit=
router.get(
  '/audit-log',
  requireRole('super_admin'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const query = AuditLogQuerySchema.safeParse(req.query)
    if (!query.success) {
      res.status(400).json({
        error: {
          code: 'BAD_REQUEST',
          message: `Parâmetros de consulta inválidos. action deve ser um de: ${AUDIT_ACTIONS.join(', ')}`,
        },
      })
      return
    }

    const { action, actor, dateFrom, dateTo } = query.data
    const page = query.data.page ?? 1
    const limit = query.data.limit ?? 20

    const { entries, total } = await listAuditLogs(
      tenant,
      {
        ...(action ? { action } : {}),
        ...(actor ? { actor } : {}),
        ...(dateFrom ? { dateFrom } : {}),
        ...(dateTo ? { dateTo } : {}),
      },
      { page, limit },
    )

    res.json({ tenant, total, page, limit, entries })
  }),
)

// ─── F2 — Ausência de profissional ───────────────────────────────────────────
// Gestão restrita a knowledge_manager (mesmo nível do Catálogo): cria/lista/remove
// intervalos de datas em que um profissional está ausente. Criar uma ausência cancela
// automaticamente (com notificação SMS) qualquer consulta activa desse profissional
// dentro do intervalo — ver server/src/services/professional-absence.service.ts.

// GET /admin/:tenant/absences?page=&limit=
router.get(
  '/absences',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const query = AbsencesQuerySchema.safeParse(req.query)
    if (!query.success) {
      res
        .status(400)
        .json({ error: { code: 'BAD_REQUEST', message: 'Parâmetros de paginação inválidos.' } })
      return
    }
    const pagination = resolvePagination(query.data)
    const [{ absences, total }, catalog] = await Promise.all([
      listProfessionalAbsences(tenant, pagination),
      getOperationalCatalog(tenant),
    ])
    const professionalNameById = new Map((catalog?.professionals ?? []).map((p) => [p.id, p.name]))
    const enriched = absences.map((a) => ({
      ...a,
      professionalName: professionalNameById.get(a.professionalId) ?? a.professionalId,
    }))
    res.json({ tenant, total, page: pagination.page, limit: pagination.limit, absences: enriched })
  }),
)

// POST /admin/:tenant/absences  body: { professionalId, dateFrom, dateTo, reason? }
router.post(
  '/absences',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const body = CreateAbsenceBodySchema.safeParse(req.body)
    if (!body.success) {
      res.status(400).json({
        error: {
          code: 'BAD_REQUEST',
          message: body.error.issues[0]?.message ?? 'Dados de ausência inválidos.',
        },
      })
      return
    }

    const catalog = await getOperationalCatalog(tenant)
    const professional = catalog?.professionals.find((p) => p.id === body.data.professionalId)
    if (!professional) {
      res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          message: `Profissional ${body.data.professionalId} não encontrado no catálogo.`,
        },
      })
      return
    }

    const actor = resolveActor(res)

    const tenantResult = await getTenant(tenant)
    const notificationTemplates = tenantResult.ok ? tenantResult.value.notifications : undefined

    const { absence, cancelledAppointments, waitlistNotified } = await createProfessionalAbsence(
      {
        tenantSlug: tenant,
        professionalId: body.data.professionalId,
        dateFrom: body.data.dateFrom,
        dateTo: body.data.dateTo,
        ...(body.data.reason ? { reason: body.data.reason } : {}),
        createdBy: actor,
      },
      notificationTemplates,
    )

    await AuditLogModel.create({
      tenant,
      action: 'professional_absence_created',
      source: `professional:${body.data.professionalId}`,
      actor,
      details: {
        dateFrom: body.data.dateFrom,
        dateTo: body.data.dateTo,
        cancelledAppointments,
        waitlistNotified,
      },
    })

    res.status(201).json({
      absence: { ...absence, professionalName: professional.name },
      cancelledAppointments,
      waitlistNotified,
    })
  }),
)

// DELETE /admin/:tenant/absences/:id
router.delete(
  '/absences/:id',
  requireRole('knowledge_manager'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const id = req.params['id'] ?? ''

    const removed = await removeProfessionalAbsence(tenant, id)
    if (!removed) {
      res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          message: `Ausência ${id} não encontrada para o tenant ${tenant}.`,
        },
      })
      return
    }

    await AuditLogModel.create({
      tenant,
      action: 'professional_absence_deleted',
      source: `absence:${id}`,
      actor: resolveActor(res),
      details: { id },
    })

    res.status(204).send()
  }),
)

// P1.6 — WhatsApp human handoff. Every lookup and mutation is scoped by both
// tenant and sessionId; the browser never supplies a destination phone number.
router.get(
  '/conversations',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store')
    const tenant = req.params['tenant'] ?? ''
    const query = ConversationsQuerySchema.safeParse(req.query)
    if (!query.success) {
      res
        .status(400)
        .json({ error: { code: 'BAD_REQUEST', message: 'Filtro de conversas inválido.' } })
      return
    }
    const page = query.data.page ?? 1
    const limit = query.data.limit ?? 20
    const data = await listWhatsAppConversations(tenant, query.data.status, page, limit)
    res.json({ tenant, ...data, page, limit })
  }),
)

router.get(
  '/conversations/:sessionId',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store')
    const tenant = req.params['tenant'] ?? ''
    const sessionId = req.params['sessionId'] ?? ''
    const conversation = await getWhatsAppConversation(sessionId, tenant)
    if (!conversation) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversa não encontrada.' } })
      return
    }
    res.json({ tenant, conversation })
  }),
)

router.post(
  '/conversations/:sessionId/claim',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const sessionId = req.params['sessionId'] ?? ''
    const actor = resolveActor(res)
    const conversation = await getWhatsAppConversation(sessionId, tenant)
    if (!conversation) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversa não encontrada.' } })
      return
    }
    const tenantResult = await getTenant(tenant)
    const slaMinutes = tenantResult.ok
      ? (tenantResult.value.agent?.humanHandoff?.slaMinutes ?? 8 * 60)
      : 8 * 60
    const updated = await setWhatsAppHandoff(
      sessionId,
      tenant,
      'human_active',
      actor,
      conversation.handoffSummary ?? {
        transferReason: 'Assumido pela recepção',
      },
      slaMinutes,
    )
    if (!updated) {
      res.status(409).json({
        error: {
          code: 'HANDOFF_ALREADY_CLAIMED',
          message: 'O atendimento foi assumido por outra pessoa ou expirou durante a operação.',
        },
      })
      return
    }
    await AuditLogModel.create({
      tenant,
      action: 'whatsapp_handoff_claimed',
      source: sessionId,
      actor,
      details: { ttlHours: 8 },
    })
    res.json({ conversation: updated })
  }),
)

router.post(
  '/conversations/:sessionId/resume-bot',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const sessionId = req.params['sessionId'] ?? ''
    const actor = resolveActor(res)
    const conversation = await setWhatsAppHandoff(sessionId, tenant, 'bot', actor)
    if (!conversation) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversa não encontrada.' } })
      return
    }
    await AuditLogModel.create({
      tenant,
      action: 'whatsapp_handoff_resumed',
      source: sessionId,
      actor,
      details: {},
    })
    const lastPatientMessage = [...conversation.messages]
      .reverse()
      .find((message) => message.senderType === 'patient')
    const lastPatientAt = lastPatientMessage?.createdAt
      ? new Date(lastPatientMessage.createdAt).getTime()
      : NaN
    if (Number.isFinite(lastPatientAt) && Date.now() - lastPatientAt <= 24 * 60 * 60 * 1000) {
      const tenantResult = await getTenant(tenant)
      const closure = tenantResult.ok
        ? (tenantResult.value.agent?.humanHandoff?.closedMessage ??
          'O atendimento humano foi encerrado. O assistente voltou a ficar disponível para ajudar.')
        : 'O atendimento humano foi encerrado. O assistente voltou a ficar disponível para ajudar.'
      try {
        const sent = await sendTenantWhatsAppMessage(
          tenant,
          conversation.actorKey.replace(/^whatsapp:/, ''),
          closure,
        )
        await appendMessage(sessionId, tenant, conversation.actorKey, {
          role: 'assistant',
          content: closure,
          senderType: 'bot',
          ...(sent.messageSids[0] ? { messageSid: sent.messageSids[0] } : {}),
        })
      } catch {
        await AuditLogModel.create({
          tenant,
          action: 'whatsapp_handoff_closure_failed',
          source: sessionId,
          actor,
          details: { reasonCode: 'closure_message_failed' },
        })
      }
    }
    res.json({ conversation })
  }),
)

router.post(
  '/conversations/:sessionId/messages',
  requireRole('tenant_editor'),
  asyncRoute(async (req: Request, res: Response): Promise<void> => {
    const tenant = req.params['tenant'] ?? ''
    const sessionId = req.params['sessionId'] ?? ''
    const body = HumanMessageSchema.safeParse(req.body)
    if (!body.success) {
      res
        .status(400)
        .json({
          error: {
            code: 'BAD_REQUEST',
            message: body.error.issues[0]?.message ?? 'Mensagem inválida.',
          },
        })
      return
    }
    const conversation = await getWhatsAppConversation(sessionId, tenant)
    if (!conversation) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversa não encontrada.' } })
      return
    }
    const handoff = await getWhatsAppHandoff(sessionId, tenant)
    if (!handoff || handoff.status !== 'human_active') {
      res.status(409).json({
        error: {
          code: 'HANDOFF_NOT_ACTIVE',
          message: 'Assuma o atendimento antes de enviar uma mensagem.',
        },
      })
      return
    }
    const lastPatientMessage = [...conversation.messages]
      .reverse()
      .find((message) => message.senderType === 'patient')
    const lastPatientAt =
      lastPatientMessage?.createdAt instanceof Date
        ? lastPatientMessage.createdAt.getTime()
        : lastPatientMessage?.createdAt
          ? new Date(lastPatientMessage.createdAt).getTime()
          : NaN
    if (!Number.isFinite(lastPatientAt) || Date.now() - lastPatientAt > 24 * 60 * 60 * 1000) {
      res
        .status(409)
        .json({
          error: {
            code: 'WHATSAPP_24H_WINDOW_CLOSED',
            message:
              'A janela de atendimento WhatsApp expirou; não é possível enviar mensagem livre.',
          },
        })
      return
    }
    const to = conversation.actorKey.replace(/^whatsapp:/, '')
    const actor = resolveActor(res)
    const clientMessageId =
      body.data.idempotencyKey ??
      `legacy-${sessionId}-${Buffer.from(body.data.body).toString('base64url').slice(0, 64)}`
    const reservation = await reserveWhatsAppHumanMessage({
      sessionId,
      tenantSlug: tenant,
      actorKey: conversation.actorKey,
      clientMessageId,
      body: body.data.body,
      actor,
    })
    if (!reservation.reserved) {
      if (reservation.existing?.deliveryStatus === 'sent') {
        res
          .status(200)
          .json({
            delivered: true,
            duplicate: true,
            messageSids: reservation.existing.messageSid ? [reservation.existing.messageSid] : [],
          })
      } else if (reservation.existing?.deliveryStatus === 'pending') {
        res
          .status(409)
          .json({
            error: { code: 'MESSAGE_IN_PROGRESS', message: 'Esta mensagem já está a ser enviada.' },
          })
      } else {
        res
          .status(502)
          .json({
            error: {
              code: 'WHATSAPP_SEND_FAILED',
              message:
                'Esta mensagem falhou anteriormente; reveja o painel antes de tentar novamente.',
            },
          })
      }
      return
    }
    let sent: { messageSids: string[] }
    try {
      sent = await sendTenantWhatsAppMessage(tenant, to, body.data.body)
    } catch (error) {
      await finishWhatsAppHumanMessage({
        sessionId,
        tenantSlug: tenant,
        clientMessageId,
        status: 'failed',
        errorCode: 'WHATSAPP_SEND_FAILED',
      })
      await AuditLogModel.create({
        tenant,
        action: 'whatsapp_human_message_failed',
        source: sessionId,
        actor,
        details: { code: 'WHATSAPP_SEND_FAILED' },
      })
      res
        .status(502)
        .json({
          error: {
            code: 'WHATSAPP_SEND_FAILED',
            message: error instanceof Error ? error.message : 'Falha ao enviar mensagem WhatsApp.',
          },
        })
      return
    }
    await finishWhatsAppHumanMessage({
      sessionId,
      tenantSlug: tenant,
      clientMessageId,
      status: 'sent',
      ...(sent.messageSids[0] ? { messageSid: sent.messageSids[0] } : {}),
    })
    await AuditLogModel.create({
      tenant,
      action: 'whatsapp_human_message_sent',
      source: sessionId,
      actor,
      details: { segments: sent.messageSids.length, length: body.data.body.length },
    })
    res.status(201).json({ delivered: true, messageSids: sent.messageSids })
  }),
)

export { router as adminRouter }
