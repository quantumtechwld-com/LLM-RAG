import type { OperationalCatalog } from '@repositories/operational-catalog.repository'

type JourneyLike = {
  pendingProfessionalId?: string | null
  resolvedProfessionalId?: string | null
  pendingUnitId?: string | null
  resolvedUnitId?: string | null
  pendingServiceId?: string | null
  resolvedServiceId?: string | null
}

/** Shared WhatsApp/Web guard: availability is not queried while a professional has multiple services. */
export function missingServiceForProfessional(
  catalog: OperationalCatalog,
  journey: JourneyLike | null | undefined,
): string | null {
  const professionalId = journey?.pendingProfessionalId ?? journey?.resolvedProfessionalId
  if (!professionalId) return null
  const professional = catalog.professionals.find(
    (item) => item.active && item.id === professionalId,
  )
  if (!professional) return null
  const unitId = journey?.pendingUnitId ?? journey?.resolvedUnitId
  const offers = catalog.offers.filter(
    (offer) =>
      offer.active &&
      !offer.eligibilityRequired &&
      offer.professionalId === professional.id &&
      (!unitId || offer.unitId === unitId),
  )
  const serviceIds = [...new Set(offers.map((offer) => offer.serviceId))]
  const selectedService = journey?.pendingServiceId ?? journey?.resolvedServiceId
  if (selectedService || serviceIds.length <= 1) return null
  const names = serviceIds
    .map((id) => catalog.services.find((service) => service.active && service.id === id)?.name)
    .filter((name): name is string => Boolean(name))
  return names.length > 1
    ? `Qual serviço pretende marcar com ${professional.name}: ${names.join(' ou ')}?`
    : `Qual serviço pretende marcar com ${professional.name}?`
}
