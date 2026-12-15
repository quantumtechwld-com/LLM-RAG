# ADR-012 — Módulo de Pagamento Engine-Level via Payment Provider Adapter

**Date:** 2026-07-23<br>
**Last updated:** 2026-12-15<br>
**Status:** Accepted — desenho P1.5 aprovado; implementação local concluída e validada, ainda sem commit ou activação em produção.

> Esta ADR regista decisões de arquitectura e estado da implementação. A configuração de credenciais e a activação por tenant permanecem pendentes.

**Implementação:** o adapter Stripe e os fluxos P1.5 estão implementados na worktree e validados por testes; os trechos de código abaixo continuam a servir como referência de desenho.

**Sprint 2 pendente (feature off):** Admin UI de pagamentos, `consultar_minhas_consultas` com `pending_payment`, activar tenant `cmp` (`TASK-10`), sujeitos à implementação e validação dos fluxos aqui definidos.

---

## Context

Foi levantada a necessidade de suportar pagamento na marcação de consultas para o tenant `cmp` (Grupo Saúde Plus, Portugal), com pagamento obrigatório via SIBS (MB WAY/Multibanco) antes da consulta ser confirmada.

À data desta ADR, `reservar_consulta` (`server/src/tools/agenda.tool.ts`) criava a consulta directamente em `status: 'active'`, sem qualquer cobrança — o `commercialSnapshot` gravado em `IAppointment` (`server/src/models/appointment.model.ts`) era puramente informativo (preço, cobertura de seguro, copagamento), calculado por `operational-catalog.service.ts`. O fluxo actual apresenta primeiro uma proposta e só persiste a consulta após confirmação explícita; ver [FEATURES.md — F31](../FEATURES.md).

Ao desenhar a solução, ficou claro que resolver isto apenas para SIBS/Portugal violaria o princípio arquitectural central do projecto — **tudo é engine-level, nenhuma feature pode ser hardcoded para um tenant ou país específico** (ver `.github/copilot-instructions.md`). Diferentes tenants operam em países diferentes, com meios de pagamento diferentes (MB WAY/Multibanco em Portugal, Pix/Boleto no Brasil, cartão via Stripe noutros mercados), pelo que o desenho tem de acomodar múltiplos provedores e moedas desde o início, e já deixar o caminho pronto para reembolso — mesmo que um provider não suporte reembolso automático via API.

---

## Decision

Introduzir um módulo de pagamento como **adapter plugável por tenant**, seguindo exactamente o mesmo padrão já usado para ferramentas (`server/src/tools/registry.ts`): o motor nunca conhece detalhes de um PSP específico, apenas invoca um contrato comum (`PaymentProviderAdapter`) resolvido por nome a partir do `config.json` do tenant.

### Decisões P1.5 aprovadas

Estas decisões têm precedência sobre exemplos genéricos ou pressupostos anteriores desta ADR:

1. **Conta e cobrança:** cada clínica cobra directamente na própria conta Stripe. Não existe fallback para uma conta Stripe global do motor.
2. **Referências a segredos:** `config.json` contém apenas referências com estes nomes exactos; nunca contém os valores:
   - `STRIPE_<SLUG_UPPERCASE_COM_HÍFENS_POR_UNDERSCORE>_SECRET_KEY`
   - `STRIPE_<SLUG_UPPERCASE_COM_HÍFENS_POR_UNDERSCORE>_WEBHOOK_SECRET`

   O slug é convertido para maiúsculas e os hífens são substituídos por underscores. Não há aliases ou fallback para nomes genéricos. Os valores são injectados no ambiente de execução pelo mecanismo de gestão de segredos do ambiente.
3. **Isolamento do webhook:** a rota canónica é `POST /webhook/stripe/:tenant`. A resolução do tenant selecciona exclusivamente as referências e os valores desse tenant; a validação da assinatura usa o segredo de webhook correspondente. É proibido procurar credenciais noutro tenant ou usar segredo global.
4. **PIX:** está suportado no adapter, é opt-in por clínica e apenas em BRL. Nenhum tenant é activado automaticamente.
5. **Checkout e confirmação:** checkout hosted; o retorno do browser não confirma PIX nem activa consulta. O estado só avança com evento assíncrono validado de sucesso ou expiração.
6. **Pagamento tardio:** pagamento recebido após a expiração não reactiva a consulta. Reembolso automático só é permitido se `refund.autoSupported` tiver opt-in explícito; sem esse opt-in, é necessário follow-up humano auditado.

### 1. Novo estado no ciclo de vida da consulta

`IAppointment.status` ganha o valor `'pending_payment'`, inserido entre a criação e `'active'`. O índice único de slot é alargado para cobrir ambos os estados, garantindo que o slot fica reservado durante a janela de pagamento:

```ts
// Desenho pretendido para server/src/models/appointment.model.ts
export type AppointmentStatus = 'pending_payment' | 'active' | 'attended' | 'no_show' | 'cancelled'

AppointmentSchema.index(
  { tenantSlug: 1, slotId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['active', 'pending_payment'] } },
    // GAP-26: renamed from uniq_active_appointment_slot_per_tenant to avoid IndexKeySpecsConflict
    name: 'uniq_bookable_appointment_slot_per_tenant',
  },
)
```

### 2. Contrato do adapter (independente de PSP e de país)

```ts
// Desenho pretendido para server/src/services/payment/provider.interface.ts
export interface PaymentCheckoutRequest {
  tenantSlug: string
  appointmentId: string
  amountCents: number
  currency: string                    // ISO 4217 — vem de config.payment.currency, nunca hardcoded
  preferredMethod?: string            // hint opcional: "mbway" | "card" | "pix" | "boleto" — o adapter decide o default
  customerPhone?: string
  metadata?: Record<string, string>
}

export interface PaymentCheckoutResult {
  providerRef: string
  checkoutUrl?: string                // fluxo de checkout hospedado (Stripe, PayPal)
  instructions?: string                // fluxo por referência sem URL (ex: entidade/referência Multibanco)
  expiresAt: Date
}

export interface PaymentWebhookEvent {
  providerRef: string
  status: 'paid' | 'failed' | 'expired'
  rawPayload: unknown
}

export interface RefundRequest {
  providerRef: string
  amountCents: number                 // reembolso parcial suportado desde o contrato inicial
  reason?: string
}

export interface RefundResult {
  providerRefundRef: string
  status: 'refunded' | 'pending' | 'failed'
}

export class RefundNotSupportedError extends Error {}

export interface PaymentProviderAdapter {
  readonly name: string
  createCheckout(req: PaymentCheckoutRequest): Promise<PaymentCheckoutResult>
  verifyWebhookSignature(rawBody: Buffer, headers: Record<string, string>, secret: string): boolean
  parseWebhookEvent(rawBody: Buffer): PaymentWebhookEvent
  /** Deve lançar RefundNotSupportedError se o provider ainda não expõe reembolso automático — nunca falha silenciosamente. */
  refund(req: RefundRequest): Promise<RefundResult>
}
```

### 3. Registry — mesmo padrão de `tools/registry.ts`

```ts
// Desenho pretendido; a implementação Stripe continua em andamento.
// Outros providers — adicionados quando necessários, sem alterações ao motor.
const registry: Record<string, PaymentProviderAdapter> = {}
try { registry['stripe'] = new StripeAdapter() } catch { /* configuração do provider indisponível */ }

export function getPaymentProvider(name: string): PaymentProviderAdapter | undefined {
  return registry[name]
}
```

### 4. Configuração por tenant (`configs/<slug>/config.json`)

O exemplo abaixo representa apenas opções de negócio; não contém credenciais nem substitui as decisões P1.5 de referências exactas de env names. PIX só pode ser opt-in em BRL. `refund.autoSupported` não deve ser activado implicitamente:

```jsonc
"payment": {
  "enabled": true,
  "mandatory": true,
  "provider": "stripe",
  "currency": "EUR",
  "methods": ["mb_way", "multibanco"],
  "expiryMinutes": 30
}
```

Exemplo de opções para uma clínica que opta por PIX (BRL):

```jsonc
"payment": {
  "provider": "stripe",
  "currency": "BRL",
  "methods": ["pix"]
}
```

Quando houver opt-in explícito de reembolso automático na configuração da clínica, a decisão é representada por `refund.autoSupported`; sem essa opção habilitada, pagamento tardio requer follow-up humano auditado. Os nomes de propriedade para referências de env devem seguir o schema efectivamente implementado, sem alterar os nomes exactos das variáveis aprovadas nesta ADR.

### 5. Modelo de dados de pagamento — genérico, já preparado para reembolso

```ts
// Desenho pretendido para server/src/models/payment.model.ts
export type PaymentStatus =
  | 'pending' | 'paid' | 'failed' | 'expired'
  | 'refund_pending' | 'refunded' | 'refund_failed'

interface IPayment {
  tenantSlug: string
  appointmentId: string
  provider: string          // string livre — "sibs" | "stripe" | "mercadopago" | ... nunca enum fechado
  method?: string            // string livre — "mbway" | "card" | "pix" | ...
  providerRef: string
  checkoutUrl?: string
  amountCents: number
  currency: string
  status: PaymentStatus
  expiresAt?: Date
  paidAt?: Date
  refundedAmountCents?: number
  refundReason?: string
  refundedBy?: string        // actor do Admin (audit)
  refundedAt?: Date
  providerRefundRef?: string
}
```

### 6. Fluxo de reserva + pagamento

```mermaid
sequenceDiagram
    participant Agent as scheduling.agent
    participant Tool as agenda.tool (reservar_consulta)
    participant Pay as payment.service
    participant PSP as Stripe da clínica
    participant Cron as payment-expiry cron

    Agent->>Tool: reservar_consulta(...)
    Tool->>Pay: createPaymentForAppointment()
    Pay->>PSP: criar checkout hosted com credencial do tenant
    PSP-->>Pay: providerRef + checkoutUrl
    Pay-->>Tool: appointment=pending_payment + checkoutUrl
    Tool-->>Agent: status pendente + URL de checkout
    Agent-->>Agent: comunica que a consulta aguarda confirmação assíncrona

    PSP-->>Pay: POST /webhook/stripe/:tenant (evento assinado)
    Pay->>Pay: resolve tenant e valida assinatura com segredo exclusivo desse tenant
    Pay->>Pay: valida idempotência (providerRef)
    alt Sucesso validado dentro do prazo
        Pay->>Tool: regista pagamento e avança estado da consulta
    else Expiração
        Cron->>Pay: processa pagamento pendente expirado
        Pay->>Tool: expira/cancela consulta conforme política de slots
    else Sucesso após expiração
        Pay->>Pay: não reactiva consulta; aplica política de pagamento tardio
    end
    Note over Agent,PSP: O retorno do browser não confirma pagamento PIX
```

### 7. Fluxo de reembolso — sujeito a opt-in explícito

O tratamento de pagamento tardio nunca reactiva a consulta. O reembolso automático não é presumido: só pode ser tentado quando `refund.autoSupported` estiver explicitamente opt-in para a clínica e a capacidade estiver implementada e disponível. Sem esse opt-in — ou sem suporte automático — o caso fica para follow-up humano auditado.

O fluxo administrativo abaixo é uma proposta de operação, não afirma que as rotas estejam implementadas:

```mermaid
sequenceDiagram
    participant Admin
    participant Svc as payment.service
    participant Adapter as PaymentProviderAdapter

    Admin->>Svc: POST /admin/:tenant/payments/:id/refund
    alt refund.autoSupported com opt-in explícito e suporte disponível
        Svc->>Adapter: adapter.refund({providerRef, amountCents})
        Adapter-->>Svc: RefundResult
        Svc-->>Admin: registar resultado e auditoria
    else Sem opt-in ou RefundNotSupportedError
        Svc-->>Admin: refund_pending + audit log
        Note over Admin: Suporte reconcilia e processa manualmente
        Admin->>Svc: PATCH /admin/:tenant/payments/:id/refund-confirm
        Svc-->>Svc: registar confirmação, actor e data
    end
```

O adapter deve expor claramente a falta de suporte automático; não pode falhar silenciosamente. As rotas, estados de reembolso e UI administrativa dependem da implementação e não são declarados disponíveis por esta ADR. No caso de pagamento tardio, qualquer confirmação manual de reembolso deve manter a consulta expirada e deixar registo auditável.

### 8. Webhook com validação cruzada de tenant/provider

```
POST /webhook/stripe/:tenant
```

A rota canónica resolve o tenant da URL e usa exclusivamente as referências exactas desse tenant:

```
STRIPE_<SLUG_UPPERCASE_COM_HÍFENS_POR_UNDERSCORE>_SECRET_KEY
STRIPE_<SLUG_UPPERCASE_COM_HÍFENS_POR_UNDERSCORE>_WEBHOOK_SECRET
```

`config.json` contém as referências dos nomes de env, não os valores dos segredos. A assinatura é validada com o segredo do tenant indicado na rota. Se o tenant, a referência ou o segredo não puderem ser resolvidos, a operação falha fechada: nunca usa credencial de outro tenant ou fallback global. O endpoint é chamado pelo PSP, pelo que a autenticação de utilizador não o substitui; validação de assinatura, rate limiting, idempotência e tratamento de payload devem ser implementados e verificados antes da activação.

---

## Rationale

**Por que um adapter em vez de integrar SIBS directamente no `payment.service.ts`?**<br>
Sem a abstracção, o segundo tenant com pagamento (noutro país, com outro PSP) exigiria reescrever a lógica de negócio. Com o adapter, custa apenas implementar um novo ficheiro que satisfaz o contrato e registá-lo — mesmo padrão já validado em `tools/registry.ts` para ferramentas do agente.

**Por que modelar reembolso desde já, mesmo sem implementação automática?**<br>
Alterar o schema de `Payment` e as rotas do Admin depois de já estar em produção teria custo de migração. Modelar estados e campos de auditoria agora pode evitar retrabalho quando um provider com essa capacidade for adicionado. Para pagamentos tardios, a decisão P1.5 exige opt-in explícito antes de qualquer reembolso automático; sem ele, o tratamento é humano e auditado.

**Por que `pending_payment` como estado separado em vez de uma flag `paid: boolean` sobre `status: 'active'`?**<br>
Uma flag booleana não protegeria o slot durante a janela de pagamento — dois pacientes poderiam reservar o mesmo horário antes do primeiro pagar. O estado `pending_payment` no índice único resolve isto sem lógica adicional.

**Por que a rota do webhook inclui o tenant?**<br>
Permite resolver as credenciais e o contexto de pagamento da clínica correcta e adiciona uma camada de isolamento. A rota canónica aprovada é `/webhook/stripe/:tenant`; não se aceita fallback para configuração global.

**Por que o retorno do browser não confirma pagamento?**<br>
O browser não é uma fonte de verdade de liquidação, e o PIX é assíncrono. A confirmação depende do evento validado do Stripe; até então o pagamento permanece pendente.

---

## Alternatives Considered

**Alternativa A — Integração directa e exclusiva com SIBS**<br>
Mais rápida a implementar para o caso único do `cmp`. Rejeitada: viola o princípio engine-level do projecto e obrigaria a reescrever o módulo assim que um tenant de outro país precisasse de pagamento.

**Alternativa B — Cobrança de cartão directamente no chat (dados de cartão via tool call)**<br>
Rejeitada: escopo pleno de PCI-DSS, UX pobre em texto, sem suporte nativo a MB WAY/Pix/Boleto.

**Alternativa C — Confirmar a consulta antes do pagamento, cobrar depois**<br>
Rejeitada: não cumpre o requisito de negócio de pagamento obrigatório antes da confirmação — não reduz no-show financeiro.

**Alternativa D — Reembolso automático obrigatório desde a v1**<br>
Rejeitada: reembolso automático não deve ser obrigatório nem presumido. Para pagamentos tardios, depende de opt-in explícito em `refund.autoSupported` e de suporte implementado; sem isso, há follow-up humano auditado.

**Alternativa E — Conta Stripe global e credenciais partilhadas entre clínicas**<br>
Rejeitada: mistura o destino da cobrança e os segredos entre tenants. Cada clínica cobra na própria conta Stripe e usa referências de ambiente isoladas.

**Alternativa F — Activar PIX por omissão ou confirmar pelo retorno hosted**<br>
Rejeitada: PIX requer opt-in e BRL; o retorno do browser não comprova liquidação. A confirmação depende de evento assíncrono validado.

---

## Consequences

- **Positivo:** nenhum código do motor precisa de conhecer detalhes de um PSP — tudo vive no adapter e na configuração do tenant.
- **Positivo:** o desenho suporta configuração por tenant e meios de pagamento distintos, sem partilhar credenciais.
- **Positivo:** reembolso automático pode ser tratado sem presumir que todo provider ou clínica o suporta; pagamentos tardios ficam sujeitos à regra explícita de opt-in e auditoria.
- **Positivo:** o slot fica protegido durante a janela de pagamento se o índice único cobrir `pending_payment` + `active`.
- **Negativo:** introduz complexidade adicional (interface + registry) antes de existir um segundo provider real — mitigado por ser o mesmo padrão já comprovado em `tools/registry.ts`, sem PSPs especulativos implementados.
- **Negativo:** todos os pontos que hoje fazem `find({status:'active'})` (`getBookedSlotIds`, `getAppointmentStats`, listagens do Admin) precisam de revisão explícita para decidir se `pending_payment` conta como "ocupado" (sim) ou "confirmado" (não).
- **Negativo:** cada clínica exige provisionamento e rotação de credenciais próprias; falha de configuração deve falhar fechada, sem fallback global.
- **Negativo:** depende de eventos externos no caminho crítico de marcação — precisa de tratamento claro se o PSP estiver indisponível (nunca confirmar consulta sem evento de sucesso validado).
- **Reversível:** sim — a activação por tenant pode ser suspensa sem alterar o desenho; pendências e eventos tardios exigem reconciliação auditada conforme a implementação.

---

## Related

- `server/src/models/appointment.model.ts` — estado `pending_payment` e índice único de slot (desenho a implementar/verificar)
- `server/src/tools/agenda.tool.ts` — `reservar_consulta` e integração com o passo de pagamento
- `server/src/services/appointment-admin.service.ts` — moeda deve vir da configuração de pagamento do tenant
- `server/src/tools/registry.ts` — padrão de registry replicado para providers de pagamento
- `configs/<slug>/config.json` — opções de pagamento e referências a env names; nunca valores de segredos
- `AGENTS.md` — procedimentos operacionais relevantes para expiração de pagamentos pendentes
