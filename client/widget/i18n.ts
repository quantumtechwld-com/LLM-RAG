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
  paymentSuccess: string
  paymentCancelled: string
  consentText: string
  consentLink: string
  consentLinkLabel: string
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
    paymentSuccess: 'Your payment was received successfully! Your appointment is confirmed. You will receive an SMS confirmation shortly.',
    paymentCancelled: 'The payment was cancelled. The slot has been released. You can start a new booking if you wish.',
    consentText: 'By continuing you accept the processing of your personal data (name and phone) for appointment booking purposes, under GDPR/LGPD. ',
    consentLink: 'Privacy Policy',
    consentLinkLabel: 'Read Privacy Policy',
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
    paymentSuccess: 'O seu pagamento foi recebido com sucesso! A sua consulta está confirmada. Receberá um SMS de confirmação em breve.',
    paymentCancelled: 'O pagamento foi cancelado. O horário foi libertado. Se desejar, pode iniciar uma nova marcação.',
    consentText: 'Ao continuar aceita o tratamento dos seus dados pessoais (nome e telemoóvel) para fins de marcação, nos termos do RGPD/LGPD. ',
    consentLink: 'Política de Privacidade',
    consentLinkLabel: 'Ler Política de Privacidade',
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
    paymentSuccess: '¡Su pago se recibió correctamente! Su consulta está confirmada. Recibirá un SMS de confirmación en breve.',
    paymentCancelled: 'El pago fue cancelado. El horario ha sido liberado. Puede iniciar una nueva reserva si lo desea.',
    consentText: 'Al continuar acepta el tratamiento de sus datos personales (nombre y teléfono) con fines de reserva, conforme al RGPD/LGPD. ',
    consentLink: 'Política de Privacidad',
    consentLinkLabel: 'Leer Política de Privacidad',
  },
}

export function getStrings(lang: string | null): WidgetStrings {
  return STRINGS[lang === 'pt' || lang === 'es' ? lang : 'en']
}
