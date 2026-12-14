import { useCallback, useEffect, useState } from 'react'
import { Pencil, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  createCatalogOffer,
  fetchCatalogOffers,
  updateCatalogOffer,
  type CatalogOffer,
  type CatalogOfferAdminData,
  type CatalogOfferInput,
  type ReturnEligibilityRole,
} from '@api/admin'
import { Alert, AlertDescription } from '@components/ui/alert'
import { Badge } from '@components/ui/badge'
import { Button } from '@components/ui/button'
import { Input } from '@components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@components/ui/select'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@components/ui/alert-dialog'

interface OfferDraft {
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
  price: string
  eligibilityRequired: boolean
  returnEligibilityRole: ReturnEligibilityRole
}

const EMPTY_DRAFT: OfferDraft = {
  unitId: '',
  specialtyId: '',
  professionalId: '',
  serviceId: '',
  price: '',
  eligibilityRequired: false,
  returnEligibilityRole: 'none',
}

function getEntityName(
  entries: Array<{ id: string; name: string }>,
  id: string,
): string {
  return entries.find((entry) => entry.id === id)?.name ?? id
}

function formatPrice(cents: number, locale: string, currency: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(cents / 100)
}

export function CatalogOffersPanel({ tenant }: Readonly<{ tenant: string }>): JSX.Element {
  const { t } = useTranslation()
  const [data, setData] = useState<CatalogOfferAdminData | null>(null)
  const [draft, setDraft] = useState<OfferDraft>(EMPTY_DRAFT)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [busyOfferId, setBusyOfferId] = useState<string | null>(null)
  const [pendingDeactivation, setPendingDeactivation] = useState<CatalogOffer | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadOffers = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setData(await fetchCatalogOffers(tenant))
    } catch (loadError) {
      setError(String(loadError))
    } finally {
      setLoading(false)
    }
  }, [tenant])

  useEffect(() => {
    void loadOffers()
  }, [loadOffers])

  function resetForm(): void {
    setDraft(EMPTY_DRAFT)
    setEditingId(null)
    setFormOpen(false)
    setError(null)
  }

  function beginEdit(offer: CatalogOffer): void {
    setEditingId(offer.id)
    setDraft({
      unitId: offer.unitId,
      specialtyId: offer.specialtyId,
      professionalId: offer.professionalId,
      serviceId: offer.serviceId,
      price: (offer.priceCents / 100).toFixed(2),
      eligibilityRequired: offer.eligibilityRequired,
      returnEligibilityRole: offer.returnEligibilityRole,
    })
    setFormOpen(true)
    setError(null)
  }

  async function submitOffer(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!draft.unitId || !draft.specialtyId || !draft.professionalId || !draft.serviceId) {
      setError(t('admin.knowledge.offer_required_fields'))
      return
    }

    const amount = Number(draft.price)
    const priceCents = Math.round((amount + Number.EPSILON) * 100)
    if (!Number.isFinite(amount) || amount < 0 || !Number.isSafeInteger(priceCents)) {
      setError(t('admin.knowledge.offer_invalid_price'))
      return
    }

    const offer: CatalogOfferInput = {
      unitId: draft.unitId,
      specialtyId: draft.specialtyId,
      professionalId: draft.professionalId,
      serviceId: draft.serviceId,
      priceCents,
      eligibilityRequired: draft.eligibilityRequired,
      returnEligibilityRole: draft.returnEligibilityRole,
    }

    setSaving(true)
    setError(null)
    try {
      if (editingId) {
        await updateCatalogOffer(tenant, editingId, offer)
      } else {
        await createCatalogOffer(tenant, offer)
      }
      resetForm()
      await loadOffers()
    } catch (saveError) {
      setError(String(saveError))
    } finally {
      setSaving(false)
    }
  }

  async function setOfferActive(offer: CatalogOffer, active: boolean): Promise<void> {
    setBusyOfferId(offer.id)
    setError(null)
    try {
      await updateCatalogOffer(tenant, offer.id, { active })
      if (pendingDeactivation?.id === offer.id) setPendingDeactivation(null)
      await loadOffers()
    } catch (updateError) {
      setError(String(updateError))
    } finally {
      setBusyOfferId(null)
    }
  }

  const activeUnits = data?.units.filter((item) => item.active) ?? []
  const activeSpecialties = data?.specialties.filter((item) => item.active) ?? []
  const activeProfessionals = data?.professionals.filter(
    (item) =>
      item.active &&
      (!draft.specialtyId || item.specialtyId === draft.specialtyId) &&
      (!draft.unitId || item.unitIds.includes(draft.unitId)),
  ) ?? []
  const activeServices = data?.services.filter((item) => item.active) ?? []

  return (
    <section className="space-y-4 rounded-lg border border-gray-200 bg-gray-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-gray-800">{t('admin.knowledge.offers_title')}</h4>
          {data && (
            <p className="mt-1 text-xs text-gray-500">
              {t('admin.knowledge.offers_currency', { currency: data.currency })}
            </p>
          )}
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="gap-1.5"
          disabled={loading}
          onClick={() => {
            if (formOpen) resetForm()
            else {
              setDraft(EMPTY_DRAFT)
              setEditingId(null)
              setFormOpen(true)
            }
          }}
        >
          <Plus className="size-4" />
          {formOpen ? t('admin.knowledge.offer_cancel') : t('admin.knowledge.offer_new')}
        </Button>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {formOpen && data && (
        <form onSubmit={(event) => void submitOffer(event)} className="space-y-3 rounded-lg border bg-white p-4">
          <h5 className="text-sm font-medium text-gray-800">
            {editingId ? t('admin.knowledge.offer_edit') : t('admin.knowledge.offer_new')}
          </h5>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            <label className="space-y-1 text-xs font-medium text-gray-600">
              {t('admin.knowledge.offer_unit')}
              <Select value={draft.unitId} onValueChange={(value) => setDraft((current) => ({ ...current, unitId: value ?? '', professionalId: '' }))}>
                <SelectTrigger id="offer-unit"><SelectValue placeholder={t('admin.knowledge.offer_select')} /></SelectTrigger>
                <SelectContent>
                  {activeUnits.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
            <label className="space-y-1 text-xs font-medium text-gray-600">
              {t('admin.knowledge.offer_specialty')}
              <Select value={draft.specialtyId} onValueChange={(value) => setDraft((current) => ({ ...current, specialtyId: value ?? '', professionalId: '' }))}>
                <SelectTrigger id="offer-specialty"><SelectValue placeholder={t('admin.knowledge.offer_select')} /></SelectTrigger>
                <SelectContent>
                  {activeSpecialties.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
            <label className="space-y-1 text-xs font-medium text-gray-600">
              {t('admin.knowledge.offer_professional')}
              <Select value={draft.professionalId} onValueChange={(value) => setDraft((current) => ({ ...current, professionalId: value ?? '' }))}>
                <SelectTrigger id="offer-professional"><SelectValue placeholder={t('admin.knowledge.offer_select')} /></SelectTrigger>
                <SelectContent>
                  {activeProfessionals.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
            <label className="space-y-1 text-xs font-medium text-gray-600">
              {t('admin.knowledge.offer_service')}
              <Select value={draft.serviceId} onValueChange={(value) => setDraft((current) => ({ ...current, serviceId: value ?? '' }))}>
                <SelectTrigger id="offer-service"><SelectValue placeholder={t('admin.knowledge.offer_select')} /></SelectTrigger>
                <SelectContent>
                  {activeServices.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
            <label className="space-y-1 text-xs font-medium text-gray-600">
              {t('admin.knowledge.offer_price')}
              <Input
                type="number"
                id="offer-price"
                min="0"
                step="0.01"
                required
                value={draft.price}
                onChange={(event) => setDraft((current) => ({ ...current, price: event.target.value }))}
              />
            </label>
            <label className="space-y-1 text-xs font-medium text-gray-600">
              {t('admin.knowledge.offer_eligibility')}
              <Select
                value={draft.eligibilityRequired ? 'required' : 'not-required'}
                onValueChange={(value) => setDraft((current) => ({ ...current, eligibilityRequired: value === 'required' }))}
              >
                <SelectTrigger id="offer-eligibility"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="not-required">{t('admin.knowledge.offer_eligibility_optional')}</SelectItem>
                  <SelectItem value="required">{t('admin.knowledge.offer_eligibility_required')}</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label className="space-y-1 text-xs font-medium text-gray-600">
              {t('admin.knowledge.offer_return_role')}
              <Select
                value={draft.returnEligibilityRole}
                onValueChange={(value) => setDraft((current) => ({ ...current, returnEligibilityRole: value as ReturnEligibilityRole }))}
              >
                <SelectTrigger id="offer-return-role"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t('admin.knowledge.offer_return_none')}</SelectItem>
                  <SelectItem value="qualifying_origin">{t('admin.knowledge.offer_return_origin')}</SelectItem>
                  <SelectItem value="eligible_return">{t('admin.knowledge.offer_return_eligible')}</SelectItem>
                </SelectContent>
              </Select>
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={resetForm}>
              {t('admin.knowledge.offer_cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? t('admin.knowledge.offer_saving') : t('admin.knowledge.offer_save')}
            </Button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="py-5 text-center text-sm text-gray-500">{t('common.loading')}</p>
      ) : !data || data.offers.length === 0 ? (
        <p className="rounded-lg border border-dashed bg-white p-6 text-center text-sm text-gray-500">
          {t('admin.knowledge.offers_empty')}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-white">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="border-b bg-gray-50 text-left text-xs uppercase text-gray-500">
              <tr>
                <th className="px-3 py-2">{t('admin.knowledge.offer_unit')}</th>
                <th className="px-3 py-2">{t('admin.knowledge.offer_specialty')}</th>
                <th className="px-3 py-2">{t('admin.knowledge.offer_professional')}</th>
                <th className="px-3 py-2">{t('admin.knowledge.offer_service')}</th>
                <th className="px-3 py-2">{t('admin.knowledge.offer_price')}</th>
                <th className="px-3 py-2">{t('admin.knowledge.offer_status')}</th>
                <th className="px-3 py-2">{t('admin.knowledge.offer_actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.offers.map((offer) => (
                <tr key={offer.id}>
                  <td className="px-3 py-2">{getEntityName(data.units, offer.unitId)}</td>
                  <td className="px-3 py-2">{getEntityName(data.specialties, offer.specialtyId)}</td>
                  <td className="px-3 py-2">{getEntityName(data.professionals, offer.professionalId)}</td>
                  <td className="px-3 py-2">{getEntityName(data.services, offer.serviceId)}</td>
                  <td className="px-3 py-2 font-medium">{formatPrice(offer.priceCents, data.locale, data.currency)}</td>
                  <td className="px-3 py-2">
                    <Badge className={offer.active ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'}>
                      {offer.active ? t('admin.knowledge.offer_active') : t('admin.knowledge.offer_inactive')}
                    </Badge>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex gap-2">
                      <Button type="button" size="xs" variant="outline" onClick={() => beginEdit(offer)}>
                        <Pencil className="size-3.5" />
                        {t('admin.knowledge.offer_edit')}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant={offer.active ? 'outline' : 'default'}
                        disabled={busyOfferId === offer.id}
                        onClick={() => {
                          if (offer.active) setPendingDeactivation(offer)
                          else void setOfferActive(offer, true)
                        }}
                      >
                        {busyOfferId === offer.id
                          ? '…'
                          : offer.active
                            ? t('admin.knowledge.catalog_deactivate')
                            : t('admin.knowledge.catalog_activate')}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <AlertDialog
        open={pendingDeactivation !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDeactivation(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('admin.knowledge.offer_deactivate_title')}</AlertDialogTitle>
            <AlertDialogDescription>{t('admin.knowledge.offer_deactivate_description')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button type="button" variant="outline" onClick={() => setPendingDeactivation(null)}>
              {t('admin.knowledge.offer_cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={pendingDeactivation !== null && busyOfferId === pendingDeactivation.id}
              onClick={() => {
                if (pendingDeactivation) void setOfferActive(pendingDeactivation, false)
              }}
            >
              {t('admin.knowledge.catalog_deactivate')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
