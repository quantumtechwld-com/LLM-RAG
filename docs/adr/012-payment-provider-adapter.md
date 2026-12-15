# ADR-012 — Módulo de Pagamento Engine-Level via Payment Provider Adapter

**Date:** 2026-07-23
**Last updated:** 2026-12-15
**Status:** Accepted (Sprint 1 implementado 2026-07-29 — Stripe adapter, MB WAY + Multibanco + Pix + Cartão)

**Sprint 1 entregue:** `PaymentProviderAdapter` + `StripeAdapter` + `payment.service.ts` + ciclo completo `pending_payment → webhook → active → refund/cancel`. 13 integration tests verdes. Security + Database + Code Review concluídos.

**Sprint 2 pendente (feature off):** Admin UI de pagamentos, `consultar_minhas_consultas` com `pending_payment`, activar tenant `cmp` (`TASK-10`).

---

## Context

Foi levantada a necessidade de suportar pagamento na marcação de consultas para o tenant `cmp` (Grupo Saúde Plus, Portugal), com pagamento obrigatório via SIBS (MB WAY/Multibanco) antes da consulta ser confirmada.

À data desta ADR, `reservar_consulta` (`server/src/tools/agenda.tool.ts`) criava a consulta directamente em `status: 'active'`, sem qualquer cobrança — o `commercialSnapshot` gravado em `IAppointment` (`server/src/models/appointment.model.ts`) era puramente informativo (preço, cobertura de seguro, copagamento), calculado por `operational-catalog.service.ts`. O fluxo actual apresenta primeiro uma proposta e só persiste a consulta após confirmação explícita; ver [FEATURES.md — F31](../FEATURES.md).

Ao desenhar a solução, ficou claro que resolver isto apenas para SIBS/Portugal violaria o princípio arquitectural central do projecto — **tudo é engine-level, nenhuma feature pode ser hardcoded para um tenant ou país específico** (ver `.github/copilot-instructions.md`). Diferentes tenants operam em países diferentes, com meios de pagamento diferentes (MB WAY/Multibanco em Portugal, Pix/Boleto no Brasil, cartão via Stripe noutros mercados), pelo que o desenho tem de acomodar múltiplos provedores e moedas desde o início, e já deixar o caminho pronto para reembolso — mesmo que a primeira implementação (SIBS) não suporte reembolso automático via API.

---

## Decision

Introduzir um módulo de pagamento como **adapter plugável por tenant**, seguindo exactamente o mesmo padrão já usado para ferramentas (`server/src/tools/registry.ts`): o motor nunca conhece detalhes de um PSP específico, apenas invoca um contrato comum (`PaymentProviderAdapter`) resolvido por nome a partir do `config.json` do tenant.

### 1. Novo estado no ciclo de vida da consulta

`IAppointment.status` ganha o valor `'pending_payment'`, inserido entre a criação e `'active'`. O índice único de slot é alargado para cobrir ambos os estados, garantindo que o slot fica reservado durante a janela de pagamento:

```ts
// server/src/models/appointment.model.ts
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
// server/src/services/payment/provider.interface.ts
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
// server/src/services/payment/registry.ts
// Sprint 1: Stripe implementado (MB WAY, Multibanco, Pix, Cartão)
// SIBS / Mercado Pago / outros — adicionados quando necessário (zero alterações ao motor)
const registry: Record<string, PaymentProviderAdapter> = {}
try { registry['stripe'] = new StripeAdapter() } catch { /* STRIPE_SECRET_KEY not set */ }

export function getPaymentProvider(name: string): PaymentProviderAdapter | undefined {
  return registry[name]
}
```

### 4. Configuração por tenant (`configs/<slug>/config.json`)

```jsonc
// Sprint 1 — Stripe (Portugal: MB WAY + Multibanco; Brasil: Pix; Global: Cartão)
"payment": {
  "enabled": true,
  "mandatory": true,
  "provider": "stripe",
  "currency": "EUR",
  "methods": ["mb_way", "multibanco"],
  "expiryMinutes": 30,
  "refund": { "autoSupported": true }
}
```

Exemplo Brasil (mesmo bloco, valores diferentes):
```jsonc
"payment": { "provider": "stripe", "currency": "BRL", "methods": ["pix"], "stripe": { "amountIncludesIof": "never" } }
```

### 5. Modelo de dados de pagamento — genérico, já preparado para reembolso

```ts
// server/src/models/payment.model.ts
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
    participant PSP as PaymentProviderAdapter
    participant Cron as payment-expiry cron

    Agent->>Tool: reservar_consulta(...)
    Tool->>Pay: createPaymentForAppointment()
    Pay->>PSP: adapter.createCheckout()
    PSP-->>Pay: providerRef + checkoutUrl/instructions
    Pay-->>Tool: appointment=pending_payment + link/instruções
    Tool-->>Agent: sucesso:true, status:pending_payment, paymentUrl
    Agent-->>Agent: comunica ao utente (nunca confirma consulta antes do webhook)

    PSP-->>Pay: webhook POST /payments/:tenant/webhook/:provider (assinado)
    Pay->>Pay: valida provider da URL == config.payment.provider do tenant
    Pay->>Pay: valida assinatura + idempotência (providerRef)
    Pay->>Tool: appointment.status = active, payment.status = paid
    Pay-->>Agent: SMS de confirmação final

    Cron->>Pay: scan pending_payment expirado (expiresAt < now)
    Cron->>Tool: cancela consulta, payment.status = expired
    Tool-->>Tool: liberta slot -> promove próximo da waitlist (fluxo já existente)
```

### 7. Fluxo de reembolso — manual hoje, automático amanhã, sem mudar o contrato

```mermaid
sequenceDiagram
    participant Admin
    participant Svc as payment.service.refundPayment()
    participant Adapter as PaymentProviderAdapter

    Admin->>Svc: POST /admin/:tenant/payments/:id/refund
    Svc->>Adapter: adapter.refund({providerRef, amountCents})
    alt provider suporta reembolso automático
        Adapter-->>Svc: RefundResult(status: refunded, providerRefundRef)
        Svc-->>Admin: payment.status = 'refunded' (imediato)
    else RefundNotSupportedError
        Svc-->>Admin: payment.status = 'refund_pending' + audit log
        Note over Admin: Suporte processa manualmente fora do sistema
        Admin->>Svc: PATCH /admin/:tenant/payments/:id/refund-confirm
        Svc-->>Svc: payment.status = 'refunded', refundedBy, refundedAt
    end
```

O adapter SIBS lança `RefundNotSupportedError` na primeira implementação. Rota, modelo e UI do Admin já ficam prontos para reembolso automático assim que um provider com essa capacidade (Stripe, Mercado Pago) for adicionado — nenhuma migração de schema necessária nesse momento.

### 8. Webhook com validação cruzada de provider

```
POST /payments/:tenant/webhook/:provider
```

`payment.route.ts` resolve `getPaymentProvider(provider)` e **rejeita** o pedido se `provider` (da URL) ≠ `config.payment.provider` do tenant — impede que um webhook de um PSP não configurado para aquele tenant seja aceite. Segredo de assinatura por provider lido de `env.ts` (ex: `SIBS_WEBHOOK_SECRET`, `STRIPE_WEBHOOK_SECRET`), nunca hardcoded. Endpoint não usa `requireRole` (é chamado pelo PSP), mas tem rate limiting dedicado e idempotência por `providerRef`.

---

## Rationale

**Por que um adapter em vez de integrar SIBS directamente no `payment.service.ts`?**
Sem a abstracção, o segundo tenant com pagamento (noutro país, com outro PSP) exigiria reescrever a lógica de negócio. Com o adapter, custa apenas implementar um novo ficheiro que satisfaz o contrato e registá-lo — mesmo padrão já validado em `tools/registry.ts` para ferramentas do agente.

**Por que modelar reembolso desde já, mesmo sem implementação automática?**
Alterar o schema de `Payment` e as rotas do Admin depois de já estar em produção teria custo de migração. Modelar os estados (`refund_pending`, `refunded`, `refund_failed`) e os campos de auditoria (`refundedBy`, `refundedAt`) agora custa pouco e evita retrabalho quando um provider com reembolso automático for adicionado.

**Por que `pending_payment` como estado separado em vez de uma flag `paid: boolean` sobre `status: 'active'`?**
Uma flag booleana não protegeria o slot durante a janela de pagamento — dois pacientes poderiam reservar o mesmo horário antes do primeiro pagar. O estado `pending_payment` no índice único resolve isto sem lógica adicional.

**Por que a rota do webhook inclui `:provider` explicitamente?**
Permite coexistência de múltiplos providers durante transições (ex: tenant a migrar de PSP) e adiciona uma camada de defesa em profundidade (A05 OWASP) — um webhook só é aceite se corresponder ao provider configurado para aquele tenant.

---

## Alternatives Considered

**Alternativa A — Integração directa e exclusiva com SIBS**
Mais rápida a implementar para o caso único do `cmp`. Rejeitada: viola o princípio engine-level do projecto e obrigaria a reescrever o módulo assim que um tenant de outro país precisasse de pagamento.

**Alternativa B — Cobrança de cartão directamente no chat (dados de cartão via tool call)**
Rejeitada: escopo pleno de PCI-DSS, UX pobre em texto, sem suporte nativo a MB WAY/Pix/Boleto.

**Alternativa C — Confirmar a consulta antes do pagamento, cobrar depois**
Rejeitada: não cumpre o requisito de negócio de pagamento obrigatório antes da confirmação — não reduz no-show financeiro.

**Alternativa D — Reembolso automático obrigatório desde a v1**
Rejeitada para o MVP: aumentaria significativamente o escopo sem benefício imediato, já que o primeiro provider (SIBS) não expõe reembolso self-service via API. O contrato já fica pronto; a implementação automática fica para quando um provider com essa capacidade for adicionado.

---

## Consequences

- **Positivo:** nenhum código do motor precisa de saber o que é "SIBS", "MB WAY" ou "Multibanco" — tudo vive no adapter e no `config.json` do tenant.
- **Positivo:** adicionar um novo tenant com pagamento noutro país custa apenas um novo adapter + configuração, sem alterar rotas, modelos ou fluxo do agente.
- **Positivo:** reembolso automático futuro não exige migração de schema — só a implementação de `refund()` no adapter.
- **Positivo:** o slot fica protegido durante a janela de pagamento (índice único cobre `pending_payment` + `active`).
- **Negativo:** introduz complexidade adicional (interface + registry) antes de existir um segundo provider real — mitigado por ser o mesmo padrão já comprovado em `tools/registry.ts`, sem PSPs especulativos implementados.
- **Negativo:** todos os pontos que hoje fazem `find({status:'active'})` (`getBookedSlotIds`, `getAppointmentStats`, listagens do Admin) precisam de revisão explícita para decidir se `pending_payment` conta como "ocupado" (sim) ou "confirmado" (não).
- **Negativo:** depende de um serviço externo (PSP) no caminho crítico de marcação — precisa de fallback claro se o PSP estiver indisponível (nunca confirmar consulta sem `paid` real).
- **Reversível:** sim — `payment.enabled`/`payment.mandatory` por tenant permite desligar sem alterar código.

---

## Related

- `server/src/models/appointment.model.ts` — estado `pending_payment` e índice único de slot
- `server/src/tools/agenda.tool.ts` — `reservar_consulta` e integração com o novo passo de pagamento
- `server/src/services/appointment-admin.service.ts` — `currency` hardcoded a corrigir para `config.payment.currency`
- `server/src/tools/registry.ts` — padrão de registry replicado para providers de pagamento
- `configs/cmp/config.json` — primeiro tenant a activar `payment` (provider `sibs`)
- `AGENTS.md` — Incidente 2 (cron/PM2), relevante para o job de expiração de `pending_payment`
