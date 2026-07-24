(function(){"use strict";function F(e){return`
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
  `}const j={en:{open:"Open chat",close:"Close chat",send:"Send",thinking:"Typing…",errorGeneric:"Something went wrong. Please try again.",errorStart:"Could not start the chat. Please try again later.",inputHint:"Enter to send · Shift+Enter for new line",footerBranding:"Developed by",feedbackUp:"Helpful",feedbackDown:"Not helpful",resizeHandle:"Resize chat window"},pt:{open:"Abrir chat",close:"Fechar chat",send:"Enviar",thinking:"A escrever…",errorGeneric:"Ocorreu um erro. Tente novamente.",errorStart:"Não foi possível iniciar o chat. Tente mais tarde.",inputHint:"Enter para enviar · Shift+Enter para nova linha",footerBranding:"Desenvolvido por",feedbackUp:"Útil",feedbackDown:"Não foi útil",resizeHandle:"Redimensionar janela do chat"},es:{open:"Abrir chat",close:"Cerrar chat",send:"Enviar",thinking:"Escribiendo…",errorGeneric:"Se produjo un error. Inténtelo de nuevo.",errorStart:"No se pudo iniciar el chat. Inténtelo más tarde.",inputHint:"Enter para enviar · Shift+Enter para nueva línea",footerBranding:"Desarrollado por",feedbackUp:"Útil",feedbackDown:"No fue útil",resizeHandle:"Redimensionar ventana del chat"}};function R(e){return j[e==="pt"||e==="es"?e:"en"]}const U="de_widget_jwt_";function L(e){return`${U}${e}`}function Y(e){sessionStorage.removeItem(L(e))}async function K(e,n,i){const l=await fetch(`${e}/api/auth/public-token/${n}`,{method:"POST"});if(!l.ok)throw new Error(i.errorStart);return(await l.json()).accessToken}async function T(e,n,i){const l=sessionStorage.getItem(L(n));if(l)return l;const a=await K(e,n,i);return sessionStorage.setItem(L(n),a),a}function W(e,n,i){T(e,n,i).catch(()=>{})}async function X(e,n){const i=await fetch(`${e}/api/tenant/${n}`);if(!i.ok)throw new Error(`Tenant '${n}' not found`);return(await i.json()).ui}async function V(e,n,i,l){const a=await T(e,n,i);await fetch(`${e}/api/feedback/${n}`,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${a}`},body:JSON.stringify(l)})}async function J(e,n,i,l,a){var z;let w=await T(e,n,a);const u={messages:[{role:"user",content:i}]};l&&(u.sessionId=l);const v=s=>fetch(`${e}/api/chat/${n}`,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${s}`},body:JSON.stringify(u)});let p=await v(w);p.status===401&&(Y(n),w=await T(e,n,a),p=await v(w)),p.status===403&&"sessionId"in u&&(delete u.sessionId,p=await v(w));const y=p.headers.get("x-session-id")??l??"";if(!p.ok||!p.body){let s=a.errorGeneric;try{const b=await p.json();(z=b.error)!=null&&z.message&&(s=b.error.message)}catch{}throw new Error(s)}const k=p.body.getReader();async function*C(){const s=new TextDecoder;let b="";try{for(;;){const{done:$,value:M}=await k.read();if($)break;b+=s.decode(M,{stream:!0});const f=b.split(`

`);b=f.pop()??"";for(const S of f){const E=S.replace(/^data: /,"").trim();E&&(yield JSON.parse(E))}}}finally{k.releaseLock()}}return{sessionId:y,stream:C()}}const Z='<svg width="76" height="18" viewBox="0 0 190 44" fill="none" aria-hidden="true" focusable="false"><g transform="translate(2,2)"><path d="M20,20 C20,20 5,8 5,20 C5,32 20,20 20,20" stroke="#9B59FF" stroke-width="1.8" stroke-linecap="round" fill="none"/><path d="M20,20 C20,20 35,8 35,20 C35,32 20,20 20,20" stroke="#C084FC" stroke-width="1.8" stroke-linecap="round" fill="none"/><path d="M5,20 L35,20" stroke="#22D4C2" stroke-width="0.6" stroke-linecap="round" opacity="0.55"/><circle cx="5" cy="20" r="1.8" fill="#9B59FF"/><circle cx="35" cy="20" r="1.8" fill="#C084FC"/><circle cx="20" cy="20" r="2.5" fill="#ffffff" opacity="0.92"/></g><text x="54" y="30" font-family="system-ui,-apple-system,sans-serif" font-size="20" font-weight="600" letter-spacing="-0.3"><tspan fill="#C4C4CC">Quantum</tspan><tspan fill="#9B59FF">Tech</tspan></text></svg>',Q='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2h0a3.13 3.13 0 0 1 3 3.88Z"/></svg>',ee='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22h0a3.13 3.13 0 0 1-3-3.88Z"/></svg>';function te(){const e=document.currentScript;if(!e)return null;const n=e.dataset.tenant;if(!n)return null;const i=e.dataset.position==="bottom-left"?"bottom-left":"bottom-right";return{tenant:n,apiBase:e.dataset.apiBase??"",lang:e.dataset.lang??null,position:i}}function g(e){const n=document.createElement("div");return n.textContent=e,n.innerHTML}function B(e,n,i){return Math.min(Math.max(e,n),i)}async function ne(){const e=te();if(!e){console.error('[demo-engine widget] a <script data-tenant="..."> attribute is required.');return}const{tenant:n,apiBase:i,position:l}=e,a=R(e.lang),w=`de_widget_session_${n}`;let u;try{u=sessionStorage.getItem(w)??void 0}catch{u=void 0}let v="#1a76d1",p="Chat",y="…";W(i,n,{errorStart:a.errorStart,errorGeneric:a.errorGeneric});try{const t=await X(i,n);v=t.primaryColor||v,p=t.displayName||p,y=t.placeholder||y}catch{}const k=document.createElement("div");k.id=`de-widget-host-${e.tenant}`,document.body.appendChild(k);const C=k.attachShadow({mode:"closed"}),z=document.createElement("style");z.textContent=F(v),C.appendChild(z);const s=document.createElement("div");s.className=`de-widget de-widget--${l}`,s.innerHTML=`
    <button class="de-fab" type="button" aria-label="${g(a.open)}" aria-expanded="false">💬</button>
    <div class="de-panel" hidden role="dialog" aria-label="${g(p)}">
      <div class="de-resize-top" aria-hidden="true"></div>
      <div class="de-resize-side" aria-hidden="true"></div>
      <div class="de-header">
        <span>${g(p)}</span>
        <button type="button" class="de-close" aria-label="${g(a.close)}">✕</button>
      </div>
      <div class="de-messages" aria-live="polite"></div>
      <div class="de-input-row">
        <textarea rows="1" placeholder="${g(y)}" aria-label="${g(y)}"></textarea>
        <button type="button" class="de-send">${g(a.send)}</button>
      </div>
      <div class="de-hint">${g(a.inputHint)}</div>
      <a class="de-footer" href="https://www.quantumtechwld.com" target="_blank" rel="noopener noreferrer">${g(a.footerBranding)}<span class="de-footer-badge">${Z}</span></a>
    </div>
  `,C.appendChild(s);const b=s.querySelector(".de-fab"),$=s.querySelector(".de-panel"),M=s.querySelector(".de-close"),f=s.querySelector(".de-messages"),S=s.querySelector("textarea"),E=s.querySelector(".de-send"),oe=s.querySelector(".de-resize-top"),ae=s.querySelector(".de-resize-side"),D=`de_widget_size_${n}`,re=320,ie=320;function G(t){s.style.setProperty("--de-panel-width",`${Math.round(t)}px`)}function P(t){s.style.setProperty("--de-panel-height",`${Math.round(t)}px`)}try{const t=sessionStorage.getItem(D);if(t){const[r,o]=t.split("x").map(Number);r>0&&o>0&&(G(r),P(o))}}catch{}function se(){const t=$.getBoundingClientRect();try{sessionStorage.setItem(D,`${Math.round(t.width)}x${Math.round(t.height)}`)}catch{}}function O(t,r){let o=!1,d={pointerX:0,pointerY:0,width:0,height:0};t.addEventListener("pointerdown",m=>{const x=m;o=!0;const h=$.getBoundingClientRect();d={pointerX:x.clientX,pointerY:x.clientY,width:h.width,height:h.height},t.setPointerCapture(x.pointerId),document.body.style.userSelect="none",m.preventDefault()}),t.addEventListener("pointermove",m=>{if(!o)return;const x=m;if(r==="width"){const h=x.clientX-d.pointerX,_=l==="bottom-left"?h:-h;G(B(d.width+_,re,window.innerWidth-40))}else{const h=x.clientY-d.pointerY;P(B(d.height-h,ie,window.innerHeight-120))}});function c(){o&&(o=!1,document.body.style.userSelect="",se())}t.addEventListener("pointerup",c),t.addEventListener("pointercancel",c)}O(oe,"height"),O(ae,"width");let A=!1,N=!1;function H(t){A=t,$.hidden=!t,b.setAttribute("aria-expanded",String(t)),t&&S.focus()}b.addEventListener("click",()=>H(!A)),M.addEventListener("click",()=>H(!1)),s.addEventListener("keydown",t=>{t.key==="Escape"&&H(!1)}),document.addEventListener("click",t=>{const r=t.target,o=r==null?void 0:r.closest("[data-de-widget-open]");if(!o)return;const d=o.dataset.deWidgetOpen;d&&d!==n||(t.preventDefault(),H(!0))});function I(t,r){const o=document.createElement("div");return o.className=`de-msg de-msg--${t}`,o.textContent=r,f.appendChild(o),f.scrollTop=f.scrollHeight,o}function de(t,r){if(!u)return;const o=document.createElement("div");o.className="de-feedback";const d=document.createElement("button");d.type="button",d.className="de-feedback-btn de-feedback-btn--up",d.setAttribute("aria-label",a.feedbackUp),d.innerHTML=Q;const c=document.createElement("button");c.type="button",c.className="de-feedback-btn de-feedback-btn--down",c.setAttribute("aria-label",a.feedbackDown),c.innerHTML=ee;let m=!1;function x(h,_){m||(m=!0,_.classList.add(`de-feedback-btn--active-${h}`),d.disabled=!0,c.disabled=!0,V(i,n,{errorStart:a.errorStart,errorGeneric:a.errorGeneric},{sessionId:u??"",rating:h,question:t,answer:r}).catch(()=>{}))}d.addEventListener("click",()=>x("up",d)),c.addEventListener("click",()=>x("down",c)),o.appendChild(d),o.appendChild(c),f.appendChild(o),f.scrollTop=f.scrollHeight}async function q(){const t=S.value.trim();if(!t||N)return;N=!0,E.disabled=!0,S.value="",I("user",t);const r=document.createElement("div");r.className="de-msg de-msg--assistant",r.setAttribute("aria-label",a.thinking),r.innerHTML='<span class="de-typing-dots"><span class="de-typing-dot"></span><span class="de-typing-dot"></span><span class="de-typing-dot"></span></span>',f.appendChild(r),f.scrollTop=f.scrollHeight;try{const o=await J(i,n,t,u,{errorStart:a.errorStart,errorGeneric:a.errorGeneric});if(u=o.sessionId,u)try{sessionStorage.setItem(w,u)}catch{}r.remove();const d=I("assistant","");let c="";for await(const m of o.stream)c+=m.delta,d.textContent=c,f.scrollTop=f.scrollHeight;c&&de(t,c)}catch(o){r.remove(),I("error",o instanceof Error?o.message:a.errorGeneric)}finally{N=!1,E.disabled=!1}}E.addEventListener("click",()=>void q()),S.addEventListener("keydown",t=>{const r=t;r.key==="Enter"&&!r.shiftKey&&(r.preventDefault(),q())})}ne()})();
