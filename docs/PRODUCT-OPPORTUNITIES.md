# Oportunidades de Produto — Reaproveitamento do Engine

> **Última actualização:** 2026-07-26

## Visão Geral

Este documento cataloga produtos de agentes de IA que podem ser construídos a partir do
motor actual do demo-engine, distinguindo o que já existe e é directamente reaproveitável
(arquitectura genérica, engine-level) do que precisaria de ser criado de novo (integrações e
modelos de domínio específicos de cada vertical). É um documento vivo — cada produto avaliado
ganha a sua própria secção, sem duplicar as ADRs (`docs/adr/`) ou o roadmap técnico
(`/memories/repo/demo-engine-roadmap.md`), que continuam a ser a fonte de verdade para decisões
de arquitectura e histórico de implementação.

> **Nota de processo:** as secções abaixo são análises de viabilidade/esforço — nenhuma
> implementação foi feita a partir delas. Qualquer avanço exige triagem pelo
> `@engineering-manager` e autorização explícita do utilizador, seguindo o fluxo definido em
> `.github/copilot-instructions.md`.

---

## 1. Agentes de Atendimento ao Cliente 24/7

**Mercados-alvo:** E-commerce, Serviços Financeiros, Telecomunicações, e qualquer negócio com
grande volume de interacções com clientes.

**Proposta de valor:** atendimento autónomo 24/7 que resolve problemas comuns, gere casos e
executa tarefas (ex.: reembolsos, rastreio de pedidos) sem supervisão humana.

### Reaproveitável hoje (sem código novo)

| Capacidade necessária | O que já existe | Ficheiro |
|---|---|---|
| Atendimento 24/7, multi-canal | Chat multi-tenant (SPA + widget embutido em qualquer site), streaming SSE, sessões persistentes | `client/src/pages/ChatPage.tsx`, `client/widget/` |
| Gerir casos (classificar e rotear pedidos) | `agent-router.ts` + `triage.agent.ts` — classifica a intenção e roteia para agente especialista; intents e overlays configuráveis por tenant via `config.json`, sem código novo | `server/src/core/agent-router.ts`, `server/src/agents/triage.agent.ts` |
| Executar tarefas autónomas sem supervisão | Padrão de tool calling (`tools/registry.ts`) já prova o conceito: `agenda.tool.ts` reserva/cancela consultas reais no MongoDB, autonomamente, mediante decisão do LLM | `server/src/tools/registry.ts`, `server/src/tools/agenda.tool.ts` |
| Impedir o LLM de "inventar" que uma acção foi concluída | `BookingState` em `llm.service.ts` — valida o resultado real da tool antes de deixar o LLM confirmar algo ao utilizador; directamente reaproveitável para validar reembolsos/tarefas críticas do mesmo jeito | `server/src/services/llm.service.ts` |
| Escalar para humano quando necessário | `escalation.service.ts` — confiança baixa ou sentimento negativo dispara SMS a um humano automaticamente | `server/src/services/escalation.service.ts` |
| Verificação de identidade antes de acção sensível | `otp.service.ts` (Twilio Verify) — já usado para confirmar identidade antes de agendar; reaproveitável para autorizar reembolso/alteração de conta | `server/src/services/otp.service.ts` |
| Notificar o cliente do resultado | `notification.service.ts` (SMS via Twilio, templates por tenant) | `server/src/services/notification.service.ts` |
| Rastreabilidade/auditoria de acções autónomas | `AuditLogModel` + logs estruturados (pino) — relevante para financeiro/telecom com exigências regulatórias | `server/src/models/audit-log.model.ts` |
| Onboarding rápido de um novo cliente/vertical | Tudo por `configs/<slug>/config.json` — zero hardcode; o mesmo motor serve clínica, e-commerce, banco, telecom | `configs/*/config.json` |

### O que precisa de ser criado de novo

| Necessidade | Estado | Esforço |
|---|---|---|
| Modelo de "Caso/Ticket" genérico (hoje só existe `Appointment`, modelado para clínicas) | Não existe — precisa de um novo modelo tipo `Case` (status open/in_progress/resolved/escalated, tipo, entidade ligada) | M |
| Rastreio de pedidos (order tracking) | Não existe — precisa de tool nova + integração com o sistema de e-commerce do cliente (Shopify/WooCommerce/ERP próprio) | M–L (por integração externa) |
| Reembolsos reais | Desenho já aprovado, zero código escrito — `docs/adr/012-payment-provider-adapter.md` já modela isto (`refund()`, `RefundNotSupportedError`, fluxo de reembolso manual→automático). Precisa de implementação + adaptação para cartão/Stripe (e-commerce) além de MB WAY | M–L (implementar ADR-012 + adapter por PSP) |
| Guardrail anti-alucinação para reembolso | Padrão já existe para bookings (`BookingState`); precisa de réplica equivalente para reembolso antes de confiar em autonomia total | S (reaproveita o padrão) |
| Integrações por vertical (CRM, core bancário, BSS telecom, gateway de e-commerce) | Nenhuma existe — são sempre específicas do sistema do cliente final | Variável, por integração |
| Política de limites/aprovação humana acima de valor X | Não existe hoje nenhum mecanismo de "autonomia com tecto" — relevante para reembolsos financeiros de valor alto | S–M |
| Catálogo de "produtos" para e-commerce/telecom (hoje o catálogo operacional é modelado para unidades/especialidades/profissionais de clínica) | Estrutura genérica já existe (`catalogLabels` customizável por tenant), mas dados reais (SKUs, planos) exigem nova modelação | M |
| Volume alto de interacções (e-commerce/telecom > volume actual de clínica) | Vector search hoje é fallback in-memory — migrar para Atlas se volume crescer muito | M (quando necessário) |

### Conclusão

A espinha dorsal (triagem de intenção, execução autónoma de tarefas com validação
anti-alucinação, escalação a humano, verificação de identidade, notificações, auditoria,
multi-tenant) já está construída e comprovada em produção — reaproveitável quase 1:1. Falta
conteúdo de domínio: um modelo de "caso" mais genérico do que `Appointment`, integrações reais
com os sistemas de cada vertical, e a implementação do módulo de pagamento/reembolso já
desenhado no ADR-012.

**Estado:** análise apenas — nenhuma implementação, nenhum ficheiro de código alterado.

---

## Referências
- [docs/adr/012-payment-provider-adapter.md](adr/012-payment-provider-adapter.md) — desenho aprovado do módulo de pagamento/reembolso
- [docs/STRATEGY.md](STRATEGY.md) — posicionamento de produto e roadmap de moat
- `/memories/repo/demo-engine-roadmap.md` — histórico completo de features, incidentes e planos pendentes
