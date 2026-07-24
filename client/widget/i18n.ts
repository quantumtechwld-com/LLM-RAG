/**
 * Minimal i18n dictionary for the embeddable chat widget's chrome strings
 * (button labels, placeholders, status text). Deliberately separate from
 * the main app's i18next setup — the widget is a standalone bundle with no
 * dependency on the SPA's build, so it ships its own tiny, engine-level
 * (never tenant-specific) string table.
 */
export type WidgetLang = 'en' | 'pt' | 'es'

export interface WidgetStrings {
  open: string
  close: string
  send: string
  thinking: string
  errorGeneric: string
  errorStart: string
  inputHint: string
  footerBranding: string
  feedbackUp: string
  feedbackDown: string
  resizeHandle: string
}

const STRINGS: Record<WidgetLang, WidgetStrings> = {
  en: {
    open: 'Open chat',
    close: 'Close chat',
    send: 'Send',
    thinking: 'Typing…',
    errorGeneric: 'Something went wrong. Please try again.',
    errorStart: 'Could not start the chat. Please try again later.',
    inputHint: 'Enter to send · Shift+Enter for new line',
    footerBranding: 'Developed by',
    feedbackUp: 'Helpful',
    feedbackDown: 'Not helpful',
    resizeHandle: 'Resize chat window',
  },
  pt: {
    open: 'Abrir chat',
    close: 'Fechar chat',
    send: 'Enviar',
    thinking: 'A escrever…',
    errorGeneric: 'Ocorreu um erro. Tente novamente.',
    errorStart: 'Não foi possível iniciar o chat. Tente mais tarde.',
    inputHint: 'Enter para enviar · Shift+Enter para nova linha',
    footerBranding: 'Desenvolvido por',
    feedbackUp: 'Útil',
    feedbackDown: 'Não foi útil',
    resizeHandle: 'Redimensionar janela do chat',
  },
  es: {
    open: 'Abrir chat',
    close: 'Cerrar chat',
    send: 'Enviar',
    thinking: 'Escribiendo…',
    errorGeneric: 'Se produjo un error. Inténtelo de nuevo.',
    errorStart: 'No se pudo iniciar el chat. Inténtelo más tarde.',
    inputHint: 'Enter para enviar · Shift+Enter para nueva línea',
    footerBranding: 'Desarrollado por',
    feedbackUp: 'Útil',
    feedbackDown: 'No fue útil',
    resizeHandle: 'Redimensionar ventana del chat',
  },
}

export function getStrings(lang: string | null): WidgetStrings {
  return STRINGS[lang === 'pt' || lang === 'es' ? lang : 'en']
}
