import { Schema, model, type Document } from 'mongoose'

export type PaymentStatus =
  | 'pending'
  | 'paid'
  | 'failed'
  | 'expired'
  | 'cancelled' // patient cancelled before paying
  | 'refund_pending'
  | 'refunded'
  | 'refund_failed'

export interface IPayment extends Document {
  tenantSlug: string
  appointmentId: string
  proposalId?: string
  provider: string // string — never a closed enum so new adapters need no migration
  method?: string // 'mb_way' | 'multibanco' | 'card' | 'pix' | ...
  providerRef: string // Stripe PaymentIntent ID or session ID
  checkoutUrl?: string // Stripe Checkout Session URL
  instructions?: string // Multibanco entity/ref formatted for the agent
  amountCents: number // amount charged now (deposit or total)
  currency: string
  status: PaymentStatus
  expiresAt?: Date
  paidAt?: Date
  // deposit fields — only present when isDeposit === true
  isDeposit?: boolean // partial payment (deposit vs. total)
  totalAmountCents?: number // patientCopaymentCents — full consultation value
  balanceDueCents?: number // remaining balance to pay at clinic (0 when settled)
  balancePaidAt?: Date // when admin settled the balance
  balancePaidBy?: string // admin actor for audit
  refundedAmountCents?: number
  refundReason?: string
  refundedBy?: string // admin actor for audit
  refundedAt?: Date
  providerRefundRef?: string
  humanFollowUpRequired?: boolean
  humanFollowUpReason?: string
  confirmationNotificationStatus?: 'sending' | 'sent' | 'failed'
  webhookEventIds: string[]
  createdAt: Date
  updatedAt: Date
}

const PaymentSchema = new Schema<IPayment>(
  {
    tenantSlug: { type: String, required: true, index: true },
    appointmentId: { type: String, required: true, index: true },
    proposalId: { type: String },
    provider: { type: String, required: true },
    method: { type: String },
    providerRef: { type: String, required: true },
    checkoutUrl: { type: String },
    instructions: { type: String },
    amountCents: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true },
    status: {
      type: String,
      enum: [
        'pending',
        'paid',
        'failed',
        'expired',
        'cancelled',
        'refund_pending',
        'refunded',
        'refund_failed',
      ],
      default: 'pending',
    },
    expiresAt: { type: Date },
    paidAt: { type: Date },
    refundedAmountCents: { type: Number, min: 0 },
    refundReason: { type: String },
    refundedBy: { type: String },
    refundedAt: { type: Date },
    providerRefundRef: { type: String },
    humanFollowUpRequired: { type: Boolean, default: false },
    humanFollowUpReason: { type: String },
    confirmationNotificationStatus: { type: String, enum: ['sending', 'sent', 'failed'] },
    webhookEventIds: { type: [String], default: [] },
    // deposit fields
    isDeposit: { type: Boolean },
    totalAmountCents: {
      type: Number,
      min: 0,
      validate: {
        // required when isDeposit is true
        validator: function (v: number | undefined): boolean {
          return !(this as IPayment).isDeposit || v != null
        },
        message: 'totalAmountCents is required when isDeposit is true',
      },
    },
    balanceDueCents: {
      type: Number,
      min: 0,
      validate: {
        validator: function (v: number | undefined): boolean {
          return !(this as IPayment).isDeposit || v != null
        },
        message: 'balanceDueCents is required when isDeposit is true',
      },
    },
    balancePaidAt: { type: Date },
    balancePaidBy: { type: String },
  },
  { timestamps: true },
)

// idempotency guard — one providerRef per tenant
PaymentSchema.index({ tenantSlug: 1, providerRef: 1 }, { unique: true })
PaymentSchema.index(
  { tenantSlug: 1, proposalId: 1 },
  {
    unique: true,
    partialFilterExpression: { proposalId: { $exists: true } },
    name: 'uniq_payment_per_appointment_proposal',
  },
)
// ESR: cron scans globally (no tenantSlug in predicate)
PaymentSchema.index({ status: 1, expiresAt: 1 })
// ESR: listing by tenant (base query without status filter)
PaymentSchema.index({ tenantSlug: 1, createdAt: -1 })
// ESR: listing by tenant + status filter
PaymentSchema.index({ tenantSlug: 1, status: 1, createdAt: -1 })

export const PaymentModel = model<IPayment>('Payment', PaymentSchema)
