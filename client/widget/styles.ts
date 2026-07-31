/**
 * CSS for the widget's shadow-root UI. Kept as a plain template string (no
 * separate .css asset) so the whole widget ships as a single <script> file —
 * `:host { all: initial }` resets inherited styles from the host page (e.g. a
 * Bootstrap site), isolating the widget's look from the embedding site's CSS.
 */
export function buildStyles(primaryColor: string): string {
  return `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .de-widget {
      position: fixed;
      z-index: 2147483000;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .de-widget--bottom-right { right: 20px; bottom: 20px; }
    .de-widget--bottom-left { left: 20px; bottom: 20px; }

    .de-fab {
      width: 56px; height: 56px; border-radius: 50%; border: none; cursor: pointer;
      background: ${primaryColor}; color: #fff; font-size: 24px;
      box-shadow: 0 4px 14px rgba(0,0,0,.25);
      display: flex; align-items: center; justify-content: center;
      transition: transform .15s ease;
    }
    .de-fab:hover { transform: scale(1.05); }
    .de-fab:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }

    .de-panel {
      position: absolute; bottom: 72px; right: 0;
      width: var(--de-panel-width, 640px); max-width: calc(100vw - 40px);
      height: var(--de-panel-height, 400px); max-height: calc(100vh - 120px);
      background: #fff; border-radius: 12px; box-shadow: 0 10px 40px rgba(0,0,0,.2);
      display: flex; flex-direction: column; overflow: hidden;
    }
    .de-widget--bottom-left .de-panel { right: auto; left: 0; }
    .de-panel[hidden] { display: none; }

    /* Duas alças finas e independentes: topo redimensiona altura (puxar para
       cima), lateral (oposta ao canto ancorado do FAB) redimensiona largura
       (puxar para o lado) — evita sobrepor o botão de fechar no canto. */
    .de-resize-top {
      position: absolute; top: 0; left: 0; right: 0; height: 6px;
      cursor: ns-resize; z-index: 3; touch-action: none;
    }
    .de-resize-side {
      position: absolute; top: 0; bottom: 0; left: 0; width: 6px;
      cursor: ew-resize; z-index: 3; touch-action: none;
    }
    .de-widget--bottom-left .de-resize-side { left: auto; right: 0; }
    .de-resize-top:hover, .de-resize-side:hover { background: rgba(0,0,0,.08); }

    .de-header {
      background: ${primaryColor}; color: #fff; padding: 14px 16px;
      font-weight: 600; font-size: 15px;
      display: flex; align-items: center; justify-content: space-between;
    }
    .de-header button {
      background: transparent; border: none; color: #fff; cursor: pointer;
      font-size: 18px; line-height: 1; padding: 4px;
    }

    .de-messages {
      flex: 1; overflow-y: auto; padding: 12px;
      display: flex; flex-direction: column; gap: 8px; background: #f7f8fa;
    }
    .de-msg {
      max-width: 85%; padding: 10px 16px; border-radius: 16px;
      font-size: 14px; line-height: 1.625; white-space: pre-wrap; word-break: break-word;
    }
    .de-msg--user {
      align-self: flex-end; background: ${primaryColor}; color: #fff;
      border-bottom-right-radius: 2px;
    }
    .de-msg--assistant {
      align-self: flex-start; background: #f0f2f5; color: #1a1a1a;
      border-left: 3px solid ${primaryColor}; border-bottom-left-radius: 2px;
      box-shadow: 0 1px 2px rgba(0,0,0,.05);
    }
    .de-msg--error {
      align-self: center; background: #fdecea; color: #b3261e; border: 1px solid #f5c6cb;
    }
    .de-typing-dots { display: inline-flex; gap: 4px; padding: 2px 0; }
    .de-typing-dot {
      width: 6px; height: 6px; border-radius: 50%; background: #9ca3af;
      animation: de-bounce 1s infinite;
    }
    .de-typing-dot:nth-child(2) { animation-delay: .15s; }
    .de-typing-dot:nth-child(3) { animation-delay: .3s; }
    @keyframes de-bounce {
      0%, 80%, 100% { transform: translateY(0); }
      40% { transform: translateY(-4px); }
    }

    .de-feedback {
      align-self: flex-start; display: flex; gap: 4px; margin-top: -4px; padding: 0 2px;
    }
    .de-feedback-btn {
      background: transparent; border: none; border-radius: 4px; color: #9ca3af;
      cursor: pointer; line-height: 1; padding: 4px; display: inline-flex;
      transition: color .15s ease, background .15s ease;
    }
    .de-feedback-btn svg { width: 14px; height: 14px; display: block; }
    .de-feedback-btn--up:hover:not(:disabled) { color: #16a34a; }
    .de-feedback-btn--down:hover:not(:disabled) { color: #dc2626; }
    .de-feedback-btn:focus-visible { outline: 2px solid ${primaryColor}; outline-offset: 1px; }
    .de-feedback-btn:disabled { cursor: default; }
    .de-feedback-btn--active-up { background: #dcfce7; color: #15803d; }
    .de-feedback-btn--active-down { background: #fee2e2; color: #b91c1c; }

    .de-input-row {
      display: flex; gap: 8px; padding: 10px; border-top: 1px solid #e2e4e8; background: #fff;
    }
    .de-input-row textarea {
      flex: 1; resize: none; border: 1px solid #d0d3d8; border-radius: 8px;
      padding: 8px 10px; font-size: 14px; font-family: inherit;
      max-height: 80px; min-height: 36px;
    }
    .de-input-row textarea:focus { outline: 2px solid ${primaryColor}; outline-offset: -1px; }
    .de-input-row button {
      background: ${primaryColor}; color: #fff; border: none; border-radius: 8px;
      padding: 0 16px; font-size: 14px; cursor: pointer; font-weight: 600;
    }
    .de-input-row button:disabled { opacity: .5; cursor: not-allowed; }

    .de-consent {
      border-top: 1px solid #fde68a; background: #fffbeb; padding: 10px 12px;
    }
    .de-consent-label {
      display: flex; align-items: flex-start; gap: 8px; cursor: pointer;
    }
    .de-consent-check {
      margin-top: 2px; width: 15px; height: 15px; flex-shrink: 0; cursor: pointer;
      accent-color: ${primaryColor};
    }
    .de-consent-text {
      font-size: 11px; color: #6b7280; line-height: 1.5;
    }
    .de-consent-link {
      color: ${primaryColor}; text-decoration: underline;
    }

    .de-hint {
      text-align: center; font-size: 11px; color: #9aa0a6; padding: 0 10px 4px;
      background: #fff;
    }
    .de-footer {
      display: flex; align-items: center; justify-content: center; gap: 6px;
      text-align: center; font-size: 11px; color: #6b7280; padding: 0 10px 8px;
      background: #fff; text-decoration: none;
    }
    .de-footer:hover { color: #374151; }
    .de-footer-badge {
      display: inline-flex; align-items: center; background: #0d0d14;
      border-radius: 4px; padding: 2px 6px; line-height: 0;
    }

    /* Mobile: painel fixo, preenchendo a área útil do viewport com margens
       iguais em todos os lados — evita depender de vh/vw (que variam com a
       barra de endereço dinâmica de Safari/Chrome mobile) e usa
       env(safe-area-inset-*) para respeitar notch/home-indicator quando o
       site anfitrião declara viewport-fit=cover. Resultado: centralizado na
       área útil em qualquer navegador móvel, sem cálculo manual de altura. */
    @media (max-width: 420px), (max-height: 560px) {
      .de-panel {
        position: fixed !important;
        top: max(12px, env(safe-area-inset-top)) !important;
        right: max(12px, env(safe-area-inset-right)) !important;
        bottom: max(12px, env(safe-area-inset-bottom)) !important;
        left: max(12px, env(safe-area-inset-left)) !important;
        width: auto !important; height: auto !important;
        max-width: none; max-height: none;
      }
      .de-resize-top, .de-resize-side { display: none; }
    }
  `
}
