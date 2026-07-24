import { PriceTableModel, type IPriceRow } from '@models/price-table.model'

export async function getPriceTable(tenantSlug: string): Promise<IPriceRow[]> {
  const doc = await PriceTableModel.findOne({ tenantSlug }).lean().exec()
  return doc?.rows ?? []
}

export async function upsertPriceTable(tenantSlug: string, rows: IPriceRow[]): Promise<void> {
  await PriceTableModel.updateOne({ tenantSlug }, { $set: { rows } }, { upsert: true }).exec()
}
