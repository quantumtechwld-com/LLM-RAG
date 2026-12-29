import { Schema, model, type Document } from 'mongoose'

export const AUDIT_ACTIONS = [
  'upload',
  'approve',
  'reject',
  'appointment_attended',
  'return_grant_created',
  'return_grant_consumed',
  'catalog_update',
  'user_created',
  'user_updated',
  'user_deleted',
  'gdpr_delete',
  'professional_absence_created',
  'professional_absence_deleted',
  'appointment_created_manual',
  'appointment_rescheduled_manual',
  'waitlist_entry_cancelled',
  'waitlist_entry_notified',
  // payment audit actions (GAP-18)
  'payment_balance_settled',
  'payment_refunded',
  'payment_created',
  'payment_webhook_processed',
  'payment_reconciliation_required',
  'whatsapp_handoff_claimed',
  'whatsapp_handoff_resumed',
  'whatsapp_human_message_sent',
  'whatsapp_handoff_requested',
  'whatsapp_handoff_email_sent',
  'whatsapp_handoff_email_failed',
  'whatsapp_handoff_expired',
  'whatsapp_human_message_failed',
  'whatsapp_handoff_drained',
  'whatsapp_handoff_closure_failed',
  'whatsapp_emergency_detected',
] as const

export type AuditAction = (typeof AUDIT_ACTIONS)[number]

export interface IAuditLog extends Document {
  tenant: string
  action: AuditAction
  source: string
  actor: string
  details: Record<string, unknown>
  createdAt: Date
}

const AuditLogSchema = new Schema<IAuditLog>(
  {
    tenant: { type: String, required: true, index: true },
    action: {
      type: String,
      enum: AUDIT_ACTIONS,
      required: true,
    },
    source: { type: String, required: true },
    actor: { type: String, required: true },
    details: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
)

AuditLogSchema.index({ tenant: 1, createdAt: -1 })
AuditLogSchema.index(
  { tenant: 1, action: 1, source: 1 },
  { unique: true, partialFilterExpression: { action: 'payment_webhook_processed' } },
)

export const AuditLogModel = model<IAuditLog>('AuditLog', AuditLogSchema)
