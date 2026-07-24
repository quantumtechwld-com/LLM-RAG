import { useTranslation } from 'react-i18next'

/**
 * Rodapé de marca partilhado entre Chat e Admin.
 * Usa o logo oficial (variante "dark" — texto claro) dentro de um chip
 * escuro, garantindo contraste independentemente do fundo da página, e
 * liga para o portal público da Quantum Tech.
 */
export function AppFooter(): JSX.Element {
  const { t } = useTranslation()
  return (
    <a
      href="https://www.quantumtechwld.com"
      target="_blank"
      rel="noopener noreferrer"
      className="mt-1 flex items-center justify-center gap-1.5 text-center text-xs text-gray-500 hover:text-gray-700 transition-colors"
    >
      {t('common.footer_branding')}
      <img
        src="/logos/quantum-tech-logo-dark.svg"
        alt="Quantum Tech"
        className="h-5 rounded bg-[#0d0d14] px-1.5 py-0.5"
      />
    </a>
  )
}
