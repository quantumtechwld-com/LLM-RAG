import { Schema, model, type Document, Types } from 'mongoose'

export type ReturnGrantStatus = 'available' | 'consumed'

export interface IReturnGrant extends Document {
  tenantSlug: string
  originAppointmentId: Types.ObjectId
  normalizedPhone: string
  professionalId: string
  specialtyId: string
  attendedAt: Date
  status: ReturnGrantStatus
  returnAppointmentId?: Types.ObjectId
  consumedAt?: Date
  consumedByProposalId?: string
  createdAt: Date
  updatedAt: Date
}

const ReturnGrantSchema = new Schema<IReturnGrant>(
  {
    tenantSlug: { type: String, required: true, index: true },
    originAppointmentId: { type: Schema.Types.ObjectId, required: true },
    normalizedPhone: { type: String, required: true },
    professionalId: { type: String, required: true },
    specialtyId: { type: String, required: true },
    attendedAt: { type: Date, required: true },
    status: { type: String, enum: ['available', 'consumed'], required: true, default: 'available' },
    returnAppointmentId: { type: Schema.Types.ObjectId },
    consumedAt: { type: Date },
    consumedByProposalId: { type: String },
  },
  { timestamps: true },
)

ReturnGrantSchema.index({ tenantSlug: 1, originAppointmentId: 1 }, { unique: true })
ReturnGrantSchema.index({
  tenantSlug: 1,
  normalizedPhone: 1,
  professionalId: 1,
  specialtyId: 1,
  status: 1,
})

export const ReturnGrantModel = model<IReturnGrant>('ReturnGrant', ReturnGrantSchema)
