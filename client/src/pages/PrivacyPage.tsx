import { useTranslation, Trans } from 'react-i18next'
import { useParams, Link, Navigate } from 'react-router-dom'
import { useTenantLocale } from '@hooks/useTenantLocale'

export default function PrivacyPage(): JSX.Element {
  const { tenant } = useParams<{ tenant: string }>()
  if (!tenant) return <Navigate to="/" replace />
  return <Privacy tenant={tenant} />
}

function Privacy({ tenant }: Readonly<{ tenant: string }>): JSX.Element {
  const { t } = useTranslation()
  const { config } = useTenantLocale(tenant)

  const displayName = config?.ui.displayName ?? t('privacy.default_assistant')
  const color = config?.ui.primaryColor ?? '#1a1a2e'

  return (
    <div className="min-h-screen bg-gray-50 py-10 px-4">
      <div className="max-w-2xl mx-auto bg-white rounded-xl shadow-sm border border-gray-200 p-8">
        {/* Header */}
        <div className="mb-8">
          <div
            className="inline-block px-3 py-1 rounded-full text-xs font-medium text-white mb-4"
            style={{ backgroundColor: color }}
          >
            {t('privacy.badge')}
          </div>
          <h1 className="text-2xl font-bold text-gray-900">{t('privacy.title')}</h1>
          <p className="mt-1 text-sm text-gray-500">
            {t('privacy.subtitle', { displayName })}
          </p>
        </div>

        <div className="prose prose-sm text-gray-700 space-y-6">
          {/* 1. Responsável */}
          <section>
            <h2 className="text-base font-semibold text-gray-900 mb-2">{t('privacy.section1_title')}</h2>
            <p>{t('privacy.section1_body')}</p>
          </section>

          {/* 2. Finalidade */}
          <section>
            <h2 className="text-base font-semibold text-gray-900 mb-2">{t('privacy.section2_title')}</h2>
            <p>{t('privacy.section2_body')}</p>
          </section>

          {/* 3. Dados recolhidos */}
          <section>
            <h2 className="text-base font-semibold text-gray-900 mb-2">{t('privacy.section3_title')}</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li><Trans i18nKey="privacy.section3_item_name" components={{ strong: <strong /> }} /></li>
              <li><Trans i18nKey="privacy.section3_item_phone" components={{ strong: <strong /> }} /></li>
              <li><Trans i18nKey="privacy.section3_item_unit" components={{ strong: <strong /> }} /></li>
              <li><Trans i18nKey="privacy.section3_item_history" components={{ strong: <strong /> }} /></li>
            </ul>
            <p className="mt-2 text-xs text-gray-500">
              {t('privacy.section3_note')}
            </p>
          </section>

          {/* 4. Base legal */}
          <section>
            <h2 className="text-base font-semibold text-gray-900 mb-2">{t('privacy.section4_title')}</h2>
            <p><Trans i18nKey="privacy.section4_body" components={{ strong: <strong /> }} /></p>
          </section>

          {/* 5. Prazo de conservação */}
          <section>
            <h2 className="text-base font-semibold text-gray-900 mb-2">{t('privacy.section5_title')}</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li><Trans i18nKey="privacy.section5_item_sessions" components={{ strong: <strong /> }} /></li>
              <li><Trans i18nKey="privacy.section5_item_profile" components={{ strong: <strong /> }} /></li>
              <li><Trans i18nKey="privacy.section5_item_records" components={{ strong: <strong /> }} /></li>
            </ul>
          </section>

          {/* 6. Direitos */}
          <section>
            <h2 className="text-base font-semibold text-gray-900 mb-2">{t('privacy.section6_title')}</h2>
            <p>
              {t('privacy.section6_intro')}
            </p>
            <ul className="list-disc pl-5 space-y-1">
              <li><Trans i18nKey="privacy.section6_item_access" components={{ strong: <strong /> }} /></li>
              <li><Trans i18nKey="privacy.section6_item_rectification" components={{ strong: <strong /> }} /></li>
              <li><Trans i18nKey="privacy.section6_item_erasure" components={{ strong: <strong /> }} /></li>
              <li><Trans i18nKey="privacy.section6_item_portability" components={{ strong: <strong /> }} /></li>
              <li><Trans i18nKey="privacy.section6_item_withdraw" components={{ strong: <strong /> }} /></li>
            </ul>
            <p className="mt-2">
              {t('privacy.section6_footer')}
            </p>
          </section>

          {/* 7. Segurança */}
          <section>
            <h2 className="text-base font-semibold text-gray-900 mb-2">{t('privacy.section7_title')}</h2>
            <p>{t('privacy.section7_body')}</p>
          </section>

          {/* 8. Contacto */}
          <section>
            <h2 className="text-base font-semibold text-gray-900 mb-2">{t('privacy.section8_title')}</h2>
            <p>
              <Trans
                i18nKey="privacy.section8_body"
                components={{
                  strong: <strong />,
                  cnpdLink: (
                    <a
                      href="https://www.cnpd.pt"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline"
                      style={{ color }}
                      aria-label="www.cnpd.pt"
                    />
                  ),
                }}
              />
            </p>
          </section>
        </div>

        {/* Footer */}
        <div className="mt-8 pt-6 border-t border-gray-100 flex items-center justify-between">
          <p className="text-xs text-gray-400">
            {t('privacy.last_updated', { year: new Date().getFullYear() })}
          </p>
          <Link
            to={`/${tenant}`}
            className="text-sm underline"
            style={{ color }}
          >
            {t('common.back_to_chat')}
          </Link>
        </div>
      </div>
    </div>
  )
}
