import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Sparkles, RefreshCw, AlertCircle } from 'lucide-react'
import { Button } from '@components/ui/button'
import { fetchAnalyticsSummary } from '@api/admin'
import type { DashboardWidgetProps } from './dashboardWidgetRegistry'

export default function AiInsights({ tenant }: Readonly<DashboardWidgetProps>): JSX.Element {
  const { t, i18n } = useTranslation()
  const [summary, setSummary] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function generate(): Promise<void> {
    setLoading(true)
    setError(null)
    try {
      const l = i18n.language
      let lang = 'en'
      if (l.startsWith('pt')) lang = 'pt'
      else if (l.startsWith('es')) lang = 'es'
      const text = await fetchAnalyticsSummary(tenant, lang)
      setSummary(text)
    } catch {
      setError(t('admin.ai_insights.error'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="rounded-lg border bg-white p-5 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-gray-700 flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-indigo-500" />
          {t('admin.ai_insights.title')}
        </h3>
        <Button
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => void generate()}
          className="gap-1.5"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          {summary ? t('admin.ai_insights.refresh') : t('admin.ai_insights.generate')}
        </Button>
      </div>

      {loading && (
        <p className="text-sm text-gray-400 italic">{t('admin.ai_insights.loading')}</p>
      )}

      {error && !loading && (
        <p className="text-sm text-red-500 flex items-center gap-1.5">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </p>
      )}

      {summary && !loading && (
        <>
          <p className="text-sm text-gray-700 leading-relaxed whitespace-pre-wrap">{summary}</p>
          <p className="text-xs text-gray-400 italic">{t('admin.ai_insights.disclaimer')}</p>
        </>
      )}

      {!summary && !loading && !error && (
        <p className="text-sm text-gray-400 text-center py-4">
          {t('admin.ai_insights.generate')} →
        </p>
      )}
    </div>
  )
}
