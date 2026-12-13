(function(){"use strict";function b(e){return`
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
      background: ${e}; color: #fff; font-size: 24px;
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
      background: ${e}; color: #fff; padding: 14px 16px;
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
      align-self: flex-end; background: ${e}; color: #fff;
      border-bottom-right-radius: 2px;
    }
    .de-msg--assistant {
      align-self: flex-start; background: #f0f2f5; color: #1a1a1a;
      border-left: 3px solid ${e}; border-bottom-left-radius: 2px;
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
    .de-feedback-btn:focus-visible { outline: 2px solid ${e}; outline-offset: 1px; }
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
    .de-input-row textarea:focus { outline: 2px solid ${e}; outline-offset: -1px; }
    .de-input-row button {
      background: ${e}; color: #fff; border: none; border-radius: 8px;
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
      accent-color: ${e};
    }
    .de-consent-text {
      font-size: 11px; color: #6b7280; line-height: 1.5;
    }
    .de-consent-link {
      color: ${e}; text-decoration: underline;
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
  `}const g={en:{open:"Open chat",close:"Close chat",send:"Send",thinking:"Typing…",errorGeneric:"Something went wrong. Please try again.",errorStart:"Could not start the chat. Please try again later.",inputHint:"Enter to send · Shift+Enter for new line",footerBranding:"Developed by",feedbackUp:"Helpful",feedbackDown:"Not helpful",resizeHandle:"Resize chat window",paymentSuccess:"Your payment was received successfully! Your appointment is confirmed. You will receive an SMS confirmation shortly.",paymentCancelled:"The payment was cancelled. The slot has been released. You can start a new booking if you wish.",consentText:"By continuing you accept the processing of your personal data (name and phone) for appointment booking purposes, under GDPR/LGPD. ",consentLink:"Privacy Policy",consentLinkLabel:"Read Privacy Policy"},pt:{open:"Abrir chat",close:"Fechar chat",send:"Enviar",thinking:"A escrever…",errorGeneric:"Ocorreu um erro. Tente novamente.",errorStart:"Não foi possível iniciar o chat. Tente mais tarde.",inputHint:"Enter para enviar · Shift+Enter para nova linha",footerBranding:"Desenvolvido por",feedbackUp:"Útil",feedbackDown:"Não foi útil",resizeHandle:"Redimensionar janela do chat",paymentSuccess:"O seu pagamento foi recebido com sucesso! A sua consulta está confirmada. Receberá um SMS de confirmação em breve.",paymentCancelled:"O pagamento foi cancelado. O horário foi libertado. Se desejar, pode iniciar uma nova marcação.",consentText:"Ao continuar aceita o tratamento dos seus dados pessoais (nome e telemoóvel) para fins de marcação, nos termos do RGPD/LGPD. ",consentLink:"Política de Privacidade",consentLinkLabel:"Ler Política de Privacidade"},es:{open:"Abrir chat",close:"Cerrar chat",send:"Enviar",thinking:"Escribiendo…",errorGeneric:"Se produjo un error. Inténtelo de nuevo.",errorStart:"No se pudo iniciar el chat. Inténtelo más tarde.",inputHint:"Enter para enviar · Shift+Enter para nueva línea",footerBranding:"Desarrollado por",feedbackUp:"Útil",feedbackDown:"No fue útil",resizeHandle:"Redimensionar ventana del chat",paymentSuccess:"¡Su pago se recibió correctamente! Su consulta está confirmada. Recibirá un SMS de confirmación en breve.",paymentCancelled:"El pago fue cancelado. El horario ha sido liberado. Puede iniciar una nueva reserva si lo desea.",consentText:"Al continuar acepta el tratamiento de sus datos personales (nombre y teléfono) con fines de reserva, conforme al RGPD/LGPD. ",consentLink:"Política de Privacidad",consentLinkLabel:"Leer Política de Privacidad"}};function m(e){return g[e==="pt"||e==="es"?e:"en"]}const w="de_widget_jwt_";function l(e){return`${w}${e}`}async function v(e,t,n){const o=await fetch(`${e}/api/auth/public-token/${t}`,{method:"POST"});if(!o.ok)throw new Error(n.errorStart);return(await o.json()).accessToken}async function k(e,t,n){const o=sessionStorage.getItem(l(t));if(o)return o;const a=await v(e,t,n);return sessionStorage.setItem(l(t),a),a}function y(e,t,n){k(e,t,n).catch(()=>{})}async function S(e,t){const n=await fetch(`${e}/api/tenant/${t}`);if(!n.ok)throw new Error(`Tenant '${t}' not found`);return(await n.json()).ui}function E(){const e=document.currentScript;if(!e)return null;const t=e.dataset.tenant;if(!t)return null;const n=e.dataset.position==="bottom-left"?"bottom-left":"bottom-right";return{tenant:t,apiBase:e.dataset.apiBase??new URL(e.src).origin,lang:e.dataset.lang??null,position:n}}function z(e){const t=document.createElement("div");return t.textContent=e,t.innerHTML}const L='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="24" height="24" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',T='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="20" height="20" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';function p(e,t,n){if(document.getElementById("de-fullscreen-overlay"))return;const o=document.createElement("div");o.id="de-fullscreen-overlay",o.style.cssText=["position:fixed","inset:0","z-index:2147483646","background:#fff","display:flex","flex-direction:column"].join(";");const a=document.createElement("button");a.setAttribute("aria-label",n),a.innerHTML=T,a.style.cssText=["position:absolute","top:12px","right:14px","z-index:1","width:36px","height:36px","border:1px solid #e5e7eb","border-radius:8px","background:#fff","cursor:pointer","display:flex","align-items:center","justify-content:center","color:#6b7280"].join(";"),a.addEventListener("click",()=>o.remove());const i=document.createElement("iframe");i.src=t?`${t}/${e}`:`/${e}`,i.title="Chat",i.style.cssText="width:100%;height:100%;border:none;flex:1",i.setAttribute("allow","microphone"),o.appendChild(a),o.appendChild(i),document.body.appendChild(o),i.focus();function r(d){d.key==="Escape"&&(o.remove(),document.removeEventListener("keydown",r))}document.addEventListener("keydown",r),o.addEventListener("remove",()=>document.removeEventListener("keydown",r))}async function P(){const e=E();if(!e){console.error('[demo-engine widget] a <script data-tenant="..."> attribute is required.');return}const{tenant:t,apiBase:n,position:o}=e,a=m(e.lang);y(n,t,{errorStart:a.errorStart,errorGeneric:a.errorGeneric});let i="#005b99";try{i=(await S(n,t)).primaryColor||i}catch{}const r=document.createElement("div");r.id=`de-widget-host-${t}`,document.body.appendChild(r);const d=r.attachShadow({mode:"closed"}),f=document.createElement("style");f.textContent=b(i),d.appendChild(f);const s=document.createElement("div");s.className=`de-widget de-widget--${o}`,s.innerHTML=`<button class="de-fab" type="button" aria-label="${z(a.open)}">${L}</button>`,d.appendChild(s),s.querySelector(".de-fab").addEventListener("click",()=>p(t,n,a.close)),document.addEventListener("click",u=>{const c=u.target,x=c==null?void 0:c.closest("[data-de-widget-open]");if(!x)return;const h=x.dataset.deWidgetOpen;(!h||h===t)&&p(t,n,a.close)})}P()})();
