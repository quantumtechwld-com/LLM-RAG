import {
  OperationalCatalogModel,
  type ICatalogInsuranceCoverage,
  type ICatalogOffer,
  type ICatalogProfessional,
  type ICatalogService,
  type ICatalogSpecialty,
  type ICatalogUnit,
} from '@models/operational-catalog.model'
import { isValidIanaTimezone } from '@utils/iana-timezone'

export class InvalidOperationalCatalogTimezoneError extends Error {
  constructor() {
    super('Operational catalog contains an invalid unit timezone')
    this.name = 'InvalidOperationalCatalogTimezoneError'
  }
}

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
  const catalog = await OperationalCatalogModel.findOne({ tenantSlug })
    .select('-_id tenantSlug units specialties professionals services offers insuranceCoverages')
    .lean()
    .exec()
  if (
    catalog?.units.some((unit) => unit.timezone !== undefined && !isValidIanaTimezone(unit.timezone))
  ) {
    throw new InvalidOperationalCatalogTimezoneError()
  }
  return catalog
}

export async function upsertOperationalCatalog(
  tenantSlug: string,
  catalog: OperationalCatalogData,
): Promise<void> {
  if (
    catalog.units.some((unit) => unit.timezone !== undefined && !isValidIanaTimezone(unit.timezone))
  ) {
    throw new InvalidOperationalCatalogTimezoneError()
  }
  await OperationalCatalogModel.updateOne(
    { tenantSlug },
    { $set: catalog },
    { upsert: true, runValidators: true },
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

export async function insertOperationalOffer(
  tenantSlug: string,
  offer: ICatalogOffer,
): Promise<boolean> {
  const result = await OperationalCatalogModel.updateOne(
    {
      tenantSlug,
      offers: {
        $not: {
          $elemMatch: {
            unitId: offer.unitId,
            specialtyId: offer.specialtyId,
            professionalId: offer.professionalId,
            serviceId: offer.serviceId,
          },
        },
      },
    },
    { $push: { offers: offer } },
  ).exec()
  return result.matchedCount > 0
}

type EditableOfferField =
  | 'unitId'
  | 'specialtyId'
  | 'professionalId'
  | 'serviceId'
  | 'priceCents'
  | 'eligibilityRequired'
  | 'returnEligibilityRole'
  | 'active'

export type OperationalOfferUpdate = {
  [Field in EditableOfferField]?: ICatalogOffer[Field] | undefined
}

export async function updateOperationalOffer(
  tenantSlug: string,
  offerId: string,
  changes: OperationalOfferUpdate,
  selection: Pick<ICatalogOffer, 'unitId' | 'specialtyId' | 'professionalId' | 'serviceId'>,
  requireUniqueSelection = true,
): Promise<ICatalogOffer | null> {
  const update = Object.fromEntries(
    Object.entries(changes)
      .filter((entry): entry is [string, Exclude<(typeof entry)[1], undefined>] => entry[1] !== undefined)
      .map(([field, value]) => [`offers.$.${field}`, value]),
  )
  const uniqueSelectionFilter = requireUniqueSelection
    ? {
        offers: {
          $not: {
            $elemMatch: {
              id: { $ne: offerId },
              unitId: selection.unitId,
              specialtyId: selection.specialtyId,
              professionalId: selection.professionalId,
              serviceId: selection.serviceId,
            },
          },
        },
      }
    : {}
  const catalog = await OperationalCatalogModel.findOneAndUpdate(
    {
      tenantSlug,
      'offers.id': offerId,
      ...uniqueSelectionFilter,
    },
    { $set: update },
    { new: true, projection: { offers: 1 } },
  )
    .lean()
    .exec()
  return catalog?.offers.find((offer) => offer.id === offerId) ?? null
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
