import { Schema, model, type Document } from 'mongoose'

export interface IPriceRow {
  especialidade: string
  particular: string
  adse?: string
  seguro?: string
  notas?: string
}

export interface IPriceTable extends Document {
  tenantSlug: string
  rows: IPriceRow[]
  updatedAt: Date
}

const PriceRowSchema = new Schema<IPriceRow>(
  {
    especialidade: { type: String, required: true },
    particular: { type: String, required: true },
    adse: { type: String },
    seguro: { type: String },
    notas: { type: String },
  },
  { _id: false },
)

const PriceTableSchema = new Schema<IPriceTable>(
  {
    tenantSlug: { type: String, required: true, unique: true, index: true },
    rows: { type: [PriceRowSchema], default: [] },
  },
  { timestamps: true },
)

export const PriceTableModel = model<IPriceTable>('PriceTable', PriceTableSchema)
