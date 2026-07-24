import {
  OperationalCatalogModel,
  type ICatalogInsuranceCoverage,
  type ICatalogOffer,
  type ICatalogProfessional,
  type ICatalogService,
  type ICatalogSpecialty,
  type ICatalogUnit,
} from '@models/operational-catalog.model'

export interface OperationalCatalogData {
  units: ICatalogUnit[]
  specialties: ICatalogSpecialty[]
  professionals: ICatalogProfessional[]
  services: ICatalogService[]
  offers: ICatalogOffer[]
  insuranceCoverages: ICatalogInsuranceCoverage[]
}

export interface OperationalCatalog extends OperationalCatalogData {
  tenantSlug: string
}

export async function getOperationalCatalog(
  tenantSlug: string,
): Promise<OperationalCatalog | null> {
  return OperationalCatalogModel.findOne({ tenantSlug })
    .select('-_id tenantSlug units specialties professionals services offers insuranceCoverages')
    .lean()
    .exec()
}

export async function upsertOperationalCatalog(
  tenantSlug: string,
  catalog: OperationalCatalogData,
): Promise<void> {
  await OperationalCatalogModel.updateOne(
    { tenantSlug },
    { $set: catalog },
    { upsert: true },
  ).exec()
}

export async function setOperationalOfferActive(
  tenantSlug: string,
  offerId: string,
  active: boolean,
): Promise<boolean> {
  const result = await OperationalCatalogModel.updateOne(
    { tenantSlug, 'offers.id': offerId },
    { $set: { 'offers.$.active': active } },
  ).exec()
  return result.matchedCount > 0
}

/**
 * T1-02: activa/desactiva uma especialidade do catálogo operacional a partir do Admin.
 * Mirror de `setOperationalOfferActive` — mesmo padrão de update posicional `$`.
 */
export async function setCatalogSpecialtyActive(
  tenantSlug: string,
  specialtyId: string,
  active: boolean,
): Promise<boolean> {
  const result = await OperationalCatalogModel.updateOne(
    { tenantSlug, 'specialties.id': specialtyId },
    { $set: { 'specialties.$.active': active } },
  ).exec()
  return result.matchedCount > 0
}
