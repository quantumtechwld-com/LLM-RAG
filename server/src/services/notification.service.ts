import twilio from 'twilio'
import { env } from '../env'
import { logger } from '../logger'
import type { TenantNotificationTemplates } from '@shared/types'

function maskPhone(telefone?: string): string {
  if (!telefone) return 'redacted'
  const digits = telefone.replace(/\D/g, '')
  if (!digits) return 'redacted'
  if (digits.length <= 4) return `***${digits}`
  return `${digits.slice(0, 3)}***${digits.slice(-2)}`
}

function redactPersonName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return 'redacted'
  return `${trimmed.slice(0, 1)}***`
}

export interface AppointmentDetails {
  consultaId: string
  paciente: string
  date: string
  time: string
  tenantSlug: string
  telefone?: string
}

export interface WaitlistNotification {
  paciente: string
  telefone: string
  date: string
  time: string
  tenantSlug: string
}

export interface WaitlistOfferSms {
  paciente: string
  telefone: string
  date: string
  time: string
  tenantSlug: string
  code: string
  expiresInMinutes: number
}

const DEFAULT_APPOINTMENT_TEMPLATE =
  'Olá, {name}! A sua consulta foi confirmada para {date} às {time}. ID: {id}. Para cancelar, informe este ID ao assistente.'

const DEFAULT_REMINDER_TEMPLATE =
  'Olá, {name}! Lembrete: tem consulta amanhã, {date} às {time}. ID: {id}. Para cancelar, informe este ID ao assistente.'

const DEFAULT_SLOT_TEMPLATE =
  'Olá, {name}! Uma vaga abriu na agenda para {date} às {time}. Aceda ao assistente para garantir o seu horário.'

const DEFAULT_CANCELLATION_TEMPLATE =
  'Olá, {name}! A sua consulta de {date} às {time} foi cancelada devido a uma alteração na agenda do profissional. Contacte-nos para reagendar. ID: {id}.'

const DEFAULT_CANCELLATION_WAITLISTED_TEMPLATE =
  'Olá, {name}! A sua consulta de {date} às {time} foi cancelada devido a uma alteração na agenda do profissional. Já o(a) colocámos na lista de espera e entraremos em contacto assim que houver uma vaga disponível. ID: {id}.'

// F3 — CRUD manual de consultas: usado quando o Admin cria/reagenda uma consulta directamente
// (sem passar pelo chat/LLM). Não reutiliza DEFAULT_APPOINTMENT_TEMPLATE porque essa mensagem
// menciona "informe este ID ao assistente" para cancelar — uma instrução válida para consultas
// marcadas via chat, mas confusa para pacientes marcados directamente por um humano na clínica.
const DEFAULT_MANUAL_APPOINTMENT_TEMPLATE =
  'Olá, {name}! A sua consulta foi confirmada para {date} às {time}. ID: {id}. Para alterações ou cancelamento, contacte-nos.'

// F3 — usado especificamente quando o Admin reagenda (muda data/hora/profissional) uma
// consulta já existente. Distinto de DEFAULT_MANUAL_APPOINTMENT_TEMPLATE (criação) para
// evitar que o paciente receba uma mensagem de "consulta confirmada" ambígua quando, na
// verdade, uma consulta já marcada apenas mudou de horário.
const DEFAULT_MANUAL_RESCHEDULE_TEMPLATE =
  'Olá, {name}! A sua consulta foi reagendada para {date} às {time}. ID: {id}. Para alterações ou cancelamento, contacte-nos.'

const DEFAULT_PAYMENT_LINK_TEMPLATE =
  'Olá, {name}! Para confirmar a sua consulta de {date} às {time}, complete o pagamento: {url} O horário fica reservado por {minutes} min.'

function interpolate(template: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce((t, [k, v]) => t.replaceAll(`{${k}}`, v), template)
}

function buildMessage(
  details: AppointmentDetails,
  templates?: TenantNotificationTemplates,
): string {
  return interpolate(templates?.appointmentConfirmed ?? DEFAULT_APPOINTMENT_TEMPLATE, {
    name: details.paciente,
    date: details.date,
    time: details.time,
    id: details.consultaId,
  })
}

function buildReminderMessage(
  details: AppointmentDetails,
  templates?: TenantNotificationTemplates,
): string {
  return interpolate(templates?.appointmentReminder ?? DEFAULT_REMINDER_TEMPLATE, {
    name: details.paciente,
    date: details.date,
    time: details.time,
    id: details.consultaId,
  })
}

function buildWaitlistMessage(
  details: WaitlistNotification,
  templates?: TenantNotificationTemplates,
): string {
  return interpolate(templates?.slotAvailable ?? DEFAULT_SLOT_TEMPLATE, {
    name: details.paciente,
    date: details.date,
    time: details.time,
  })
}

function buildCancellationMessage(
  details: AppointmentDetails,
  templates?: TenantNotificationTemplates,
): string {
  return interpolate(templates?.appointmentCancelled ?? DEFAULT_CANCELLATION_TEMPLATE, {
    name: details.paciente,
    date: details.date,
    time: details.time,
    id: details.consultaId,
  })
}

function buildCancellationWaitlistedMessage(
  details: AppointmentDetails,
  templates?: TenantNotificationTemplates,
): string {
  return interpolate(
    templates?.appointmentCancelledWaitlisted ?? DEFAULT_CANCELLATION_WAITLISTED_TEMPLATE,
    {
      name: details.paciente,
      date: details.date,
      time: details.time,
      id: details.consultaId,
    },
  )
}

function buildManualAppointmentMessage(details: AppointmentDetails): string {
  return interpolate(DEFAULT_MANUAL_APPOINTMENT_TEMPLATE, {
    name: details.paciente,
    date: details.date,
    time: details.time,
    id: details.consultaId,
  })
}

function buildManualRescheduleMessage(details: AppointmentDetails): string {
  return interpolate(DEFAULT_MANUAL_RESCHEDULE_TEMPLATE, {
    name: details.paciente,
    date: details.date,
    time: details.time,
    id: details.consultaId,
  })
}

async function sendSms(to: string, body: string): Promise<void> {
  const client = twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN)
  // Strip any whatsapp: prefix that might exist in stored numbers
  const toFormatted = to.replace(/^whatsapp:/i, '')
  await client.messages.create({ from: env.TWILIO_SMS_FROM, to: toFormatted, body })
}

export async function sendReminder(
  details: AppointmentDetails,
  templates?: TenantNotificationTemplates,
): Promise<void> {
  const message = buildMessage(details, templates)

  if (env.NOTIFICATIONS_ENABLED && env.TWILIO_ACCOUNT_SID && details.telefone) {
    try {
      await sendSms(details.telefone, message)
      logger.info(
        {
          event: 'notification.sent',
          channel: 'sms',
          consultaId: details.consultaId,
          paciente: redactPersonName(details.paciente),
          telefone: maskPhone(details.telefone),
        },
        'SMS enviado',
      )
    } catch (err) {
      logger.error(
        {
          event: 'notification.failed',
          consultaId: details.consultaId,
          errorName: err instanceof Error ? err.name : 'UnknownError',
        },
        'Falha ao enviar SMS via Twilio',
      )
    }
    return
  }

  logger.info(
    {
      event: 'notification.dev',
      consultaId: details.consultaId,
      paciente: redactPersonName(details.paciente),
      telefone: maskPhone(details.telefone),
      tenantSlug: details.tenantSlug,
      message: '[redacted]',
    },
    `[DEV] Notificação não enviada — NOTIFICATIONS_ENABLED=false ou telefone ausente`,
  )
}

/**
 * F3 — CRUD manual de consultas: envia a confirmação de uma consulta criada/reagendada
 * directamente pelo Admin. Usa DEFAULT_MANUAL_APPOINTMENT_TEMPLATE (sem referência ao
 * assistente de chat) em vez de sendReminder, que é partilhado com o fluxo de marcação
 * via chat/LLM.
 */
export async function sendManualAppointmentConfirmation(
  details: AppointmentDetails,
): Promise<void> {
  const message = buildManualAppointmentMessage(details)

  if (env.NOTIFICATIONS_ENABLED && env.TWILIO_ACCOUNT_SID && details.telefone) {
    try {
      await sendSms(details.telefone, message)
      logger.info(
        {
          event: 'notification.manual.sent',
          channel: 'sms',
          consultaId: details.consultaId,
          paciente: redactPersonName(details.paciente),
          telefone: maskPhone(details.telefone),
        },
        'SMS de consulta manual enviado',
      )
    } catch (err) {
      logger.error(
        { event: 'notification.manual.failed', consultaId: details.consultaId, err },
        'Falha ao enviar SMS de consulta manual via Twilio',
      )
    }
    return
  }

  logger.info(
    {
      event: 'notification.manual.dev',
      consultaId: details.consultaId,
      paciente: redactPersonName(details.paciente),
      telefone: maskPhone(details.telefone),
      tenantSlug: details.tenantSlug,
      message: '[redacted]',
    },
    `[DEV] Notificação não enviada — NOTIFICATIONS_ENABLED=false ou telefone ausente`,
  )
}

/**
 * F3 — CRUD manual de consultas: envia a notificação de reagendamento de uma consulta já
 * existente, alterada directamente pelo Admin (data/hora/profissional). Usa
 * DEFAULT_MANUAL_RESCHEDULE_TEMPLATE em vez de sendManualAppointmentConfirmation para nunca
 * duplicar a linguagem de "consulta confirmada" numa consulta que já estava confirmada.
 */
export async function sendManualRescheduleNotification(details: AppointmentDetails): Promise<void> {
  const message = buildManualRescheduleMessage(details)

  if (env.NOTIFICATIONS_ENABLED && env.TWILIO_ACCOUNT_SID && details.telefone) {
    try {
      await sendSms(details.telefone, message)
      logger.info(
        {
          event: 'notification.manual_reschedule.sent',
          channel: 'sms',
          consultaId: details.consultaId,
          paciente: redactPersonName(details.paciente),
          telefone: maskPhone(details.telefone),
        },
        'SMS de reagendamento manual enviado',
      )
    } catch (err) {
      logger.error(
        { event: 'notification.manual_reschedule.failed', consultaId: details.consultaId, err },
        'Falha ao enviar SMS de reagendamento manual via Twilio',
      )
    }
    return
  }

  logger.info(
    {
      event: 'notification.manual_reschedule.dev',
      consultaId: details.consultaId,
      paciente: redactPersonName(details.paciente),
      telefone: maskPhone(details.telefone),
      tenantSlug: details.tenantSlug,
      message: '[redacted]',
    },
    `[DEV] Notificação de reagendamento manual não enviada — NOTIFICATIONS_ENABLED=false ou telefone ausente`,
  )
}

/**
 * Sends a day-before reminder SMS using the `appointmentReminder` template.
 * Distinct from sendReminder (confirmation) — uses different wording.
 */
export async function sendReminderNotification(
  details: AppointmentDetails,
  templates?: TenantNotificationTemplates,
): Promise<void> {
  const message = buildReminderMessage(details, templates)

  if (env.NOTIFICATIONS_ENABLED && env.TWILIO_ACCOUNT_SID && details.telefone) {
    try {
      await sendSms(details.telefone, message)
      logger.info(
        {
          event: 'notification.reminder.sent',
          channel: 'sms',
          consultaId: details.consultaId,
          paciente: redactPersonName(details.paciente),
          telefone: maskPhone(details.telefone),
        },
        'SMS lembrete enviado',
      )
    } catch (err) {
      logger.error(
        { event: 'notification.reminder.failed', consultaId: details.consultaId, err },
        'Falha ao enviar SMS lembrete via Twilio',
      )
    }
    return
  }

  logger.info(
    {
      event: 'notification.reminder.dev',
      consultaId: details.consultaId,
      paciente: redactPersonName(details.paciente),
      telefone: maskPhone(details.telefone),
      message: '[redacted]',
    },
    '[DEV] Lembrete não enviado — NOTIFICATIONS_ENABLED=false ou telefone ausente',
  )
}

export async function sendAlert(to: string, body: string): Promise<void> {
  if (env.NOTIFICATIONS_ENABLED && env.TWILIO_ACCOUNT_SID) {
    try {
      await sendSms(to, body)
      logger.info({ event: 'alert.sent', to: maskPhone(to) }, 'Alert sent via SMS')
    } catch (err) {
      logger.error({ event: 'alert.failed', err }, 'Failed to send alert via SMS')
    }
    return
  }
  logger.info(
    { event: 'alert.dev', to: maskPhone(to), body: '[redacted]' },
    '[DEV] Alert not sent — NOTIFICATIONS_ENABLED=false',
  )
}

export async function sendWaitlistNotification(
  details: WaitlistNotification,
  templates?: TenantNotificationTemplates,
): Promise<void> {
  const message = buildWaitlistMessage(details, templates)

  if (env.NOTIFICATIONS_ENABLED && env.TWILIO_ACCOUNT_SID) {
    try {
      await sendSms(details.telefone, message)
      logger.info(
        {
          event: 'notification.waitlist.sent',
          paciente: redactPersonName(details.paciente),
          telefone: maskPhone(details.telefone),
        },
        'SMS de vaga enviado',
      )
    } catch (err) {
      logger.error({ event: 'notification.waitlist.failed', err }, 'Falha ao notificar waitlist')
    }

    return
  }

  logger.info(
    {
      event: 'notification.waitlist.dev',
      tenantSlug: details.tenantSlug,
      paciente: redactPersonName(details.paciente),
      telefone: maskPhone(details.telefone),
      date: details.date,
      time: details.time,
      message: '[redacted]',
    },
    `[DEV] Notificação de vaga não enviada — NOTIFICATIONS_ENABLED=false`,
  )
}

/**
 * Sends a time-limited acceptance code. Delivery status is returned so an undelivered
 * offer can be rotated safely. The code itself is never written to logs.
 */
export async function sendWaitlistOfferSms(details: WaitlistOfferSms): Promise<boolean> {
  const body =
    `Olá, ${details.paciente}! Abriu uma vaga para ${details.date} às ${details.time}. ` +
    `Para aceitar, escreva no chat: ACEITAR ${details.code}. Para recusar, escreva: RECUSAR ${details.code}. ` +
    `O código expira em ${details.expiresInMinutes} minutos.`

  if (!env.NOTIFICATIONS_ENABLED || !env.TWILIO_ACCOUNT_SID || !details.telefone) {
    logger.warn(
      {
        event: 'notification.waitlist_offer.unavailable',
        tenantSlug: details.tenantSlug,
        telefone: maskPhone(details.telefone),
      },
      'SMS de oferta de lista de espera não enviado',
    )
    return false
  }

  try {
    await sendSms(details.telefone, body)
    logger.info(
      {
        event: 'notification.waitlist_offer.sent',
        tenantSlug: details.tenantSlug,
        paciente: redactPersonName(details.paciente),
        telefone: maskPhone(details.telefone),
      },
      'SMS de oferta da lista de espera enviado',
    )
    return true
  } catch (err) {
    logger.error(
      {
        event: 'notification.waitlist_offer.failed',
        tenantSlug: details.tenantSlug,
        errorName: err instanceof Error ? err.name : 'UnknownError',
      },
      'Falha ao enviar SMS de oferta da lista de espera',
    )
    return false
  }
}

/**
 * F2 — Ausência de profissional: notifica o paciente cujo agendamento foi cancelado
 * automaticamente porque o profissional passou a estar ausente nesse período.
 */
export async function sendCancellationNotification(
  details: AppointmentDetails,
  templates?: TenantNotificationTemplates,
): Promise<void> {
  const message = buildCancellationMessage(details, templates)

  if (env.NOTIFICATIONS_ENABLED && env.TWILIO_ACCOUNT_SID && details.telefone) {
    try {
      await sendSms(details.telefone, message)
      logger.info(
        {
          event: 'notification.cancellation.sent',
          channel: 'sms',
          consultaId: details.consultaId,
          paciente: redactPersonName(details.paciente),
          telefone: maskPhone(details.telefone),
        },
        'SMS de cancelamento enviado',
      )
    } catch (err) {
      logger.error(
        { event: 'notification.cancellation.failed', consultaId: details.consultaId, err },
        'Falha ao enviar SMS de cancelamento via Twilio',
      )
    }
    return
  }

  logger.info(
    {
      event: 'notification.cancellation.dev',
      consultaId: details.consultaId,
      paciente: redactPersonName(details.paciente),
      telefone: maskPhone(details.telefone),
      tenantSlug: details.tenantSlug,
      message: '[redacted]',
    },
    `[DEV] Notificação de cancelamento não enviada — NOTIFICATIONS_ENABLED=false ou telefone ausente`,
  )
}

/**
 * F2 — Ausência de profissional: variante de `sendCancellationNotification` usada quando o
 * paciente afectado foi automaticamente colocado na lista de espera (ver
 * `professional-absence.service.ts`). Mensagem única que informa cancelamento + fila de espera
 * — evita enviar dois SMS separados para o mesmo evento.
 */
export async function sendCancellationWaitlistedNotification(
  details: AppointmentDetails,
  templates?: TenantNotificationTemplates,
): Promise<void> {
  const message = buildCancellationWaitlistedMessage(details, templates)

  if (env.NOTIFICATIONS_ENABLED && env.TWILIO_ACCOUNT_SID && details.telefone) {
    try {
      await sendSms(details.telefone, message)
      logger.info(
        {
          event: 'notification.cancellation_waitlisted.sent',
          channel: 'sms',
          consultaId: details.consultaId,
          paciente: redactPersonName(details.paciente),
          telefone: maskPhone(details.telefone),
        },
        'SMS de cancelamento + lista de espera enviado',
      )
    } catch (err) {
      logger.error(
        {
          event: 'notification.cancellation_waitlisted.failed',
          consultaId: details.consultaId,
          err,
        },
        'Falha ao enviar SMS de cancelamento + lista de espera via Twilio',
      )
    }
    return
  }

  logger.info(
    {
      event: 'notification.cancellation_waitlisted.dev',
      consultaId: details.consultaId,
      paciente: redactPersonName(details.paciente),
      telefone: maskPhone(details.telefone),
      tenantSlug: details.tenantSlug,
      message: '[redacted]',
    },
    `[DEV] Notificação de cancelamento + lista de espera não enviada — NOTIFICATIONS_ENABLED=false ou telefone ausente`,
  )
}

// F3 — CRUD manual de consultas: usado quando o Admin cancela uma consulta directamente pela
// tabela de agenda. Não reutiliza sendCancellationNotification porque essa mensagem menciona
// "devido a uma alteração na agenda do profissional" — motivo específico da ausência
// automática (F2) que não se aplica a um cancelamento manual feito pelo Admin.
const DEFAULT_MANUAL_CANCELLATION_TEMPLATE =
  'Olá, {name}! A sua consulta de {date} às {time} foi cancelada. Para mais informações ou para reagendar, contacte-nos. ID: {id}.'

function buildManualCancellationMessage(details: AppointmentDetails): string {
  return interpolate(DEFAULT_MANUAL_CANCELLATION_TEMPLATE, {
    name: details.paciente,
    date: details.date,
    time: details.time,
    id: details.consultaId,
  })
}

export async function sendManualCancellationNotification(
  details: AppointmentDetails,
): Promise<void> {
  const message = buildManualCancellationMessage(details)

  if (env.NOTIFICATIONS_ENABLED && env.TWILIO_ACCOUNT_SID && details.telefone) {
    try {
      await sendSms(details.telefone, message)
      logger.info(
        {
          event: 'notification.manual_cancellation.sent',
          channel: 'sms',
          consultaId: details.consultaId,
          paciente: redactPersonName(details.paciente),
          telefone: maskPhone(details.telefone),
        },
        'SMS de cancelamento manual enviado',
      )
    } catch (err) {
      logger.error(
        { event: 'notification.manual_cancellation.failed', consultaId: details.consultaId, err },
        'Falha ao enviar SMS de cancelamento manual via Twilio',
      )
    }
    return
  }

  logger.info(
    {
      event: 'notification.manual_cancellation.dev',
      consultaId: details.consultaId,
      paciente: redactPersonName(details.paciente),
      telefone: maskPhone(details.telefone),
      tenantSlug: details.tenantSlug,
      message: '[redacted]',
    },
    `[DEV] Notificação de cancelamento manual não enviada — NOTIFICATIONS_ENABLED=false ou telefone ausente`,
  )
}

export interface PaymentLinkDetails {
  paciente: string
  telefone: string
  checkoutUrl: string
  expiresInMinutes: number
  date: string
  time: string
  tenantSlug: string
}

export async function sendPaymentLinkSms(details: PaymentLinkDetails): Promise<void> {
  const message = interpolate(DEFAULT_PAYMENT_LINK_TEMPLATE, {
    name: details.paciente,
    date: details.date,
    time: details.time,
    url: details.checkoutUrl,
    minutes: String(details.expiresInMinutes),
  })

  if (env.NOTIFICATIONS_ENABLED && env.TWILIO_ACCOUNT_SID && details.telefone) {
    try {
      await sendSms(details.telefone, message)
      logger.info(
        {
          event: 'notification.payment_link.sent',
          channel: 'sms',
          paciente: redactPersonName(details.paciente),
          telefone: maskPhone(details.telefone),
          tenantSlug: details.tenantSlug,
        },
        'SMS com link de pagamento enviado',
      )
    } catch (err) {
      logger.error(
        {
          event: 'notification.payment_link.failed',
          tenantSlug: details.tenantSlug,
          errorName: err instanceof Error ? err.name : 'UnknownError',
        },
        'Falha ao enviar SMS de link de pagamento via Twilio',
      )
    }
    return
  }

  logger.info(
    {
      event: 'notification.payment_link.dev',
      paciente: redactPersonName(details.paciente),
      telefone: maskPhone(details.telefone),
      tenantSlug: details.tenantSlug,
      message: '[redacted]',
    },
    '[DEV] SMS de link de pagamento não enviado — NOTIFICATIONS_ENABLED=false ou telefone ausente',
  )
}
