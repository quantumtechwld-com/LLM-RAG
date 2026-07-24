# ADR-010 — Dashboard Admin Padrão (Sidebar + Recharts + TanStack Table)

**Date:** 2026-07-21
**Status:** Accepted

---

## Context

O utilizador pediu um dashboard admin "moderno, bonito e funcional", usando Shadcn/UI (já
adoptado no projecto) e tendo como referência visual o template **Apex Dashboard**
(`https://apex-dashboard.pages.dev/`), pedindo para que seja **o padrão engine-level para
qualquer tenant**, extensível para novas funcionalidades.

Investigação (Software Architect + Frontend Engineer) confirmou:

1. **Apex Dashboard é Next.js 16 + React 19 + Radix UI + Recharts** — não é uma biblioteca
   instalável, é um template de referência. O nosso stack é **Vite 6 + React 18 +
   `@base-ui/react`** (style `base-nova` do Shadcn) — arquitecturas de routing incompatíveis
   (App Router vs SPA), pelo que a adopção só pode ser de **padrões visuais e componentes
   individuais**, nunca do projecto inteiro.
2. `client/src/index.css` **já define os tokens `--chart-1` a `--chart-5` e `--sidebar-*`** em
   OKLCh, idênticos aos usados pelo Apex Dashboard — herdados do scaffold inicial do Shadcn mas
   nunca consumidos (não existem `sidebar.tsx` nem `chart.tsx` no projecto). Isto elimina o
   maior risco identificado inicialmente (sincronização de tema com a biblioteca de gráficos).
3. `AdminPage.tsx` é hoje um ficheiro monolítico de 1200+ linhas, viola a regra de ≤200 linhas
   por componente (`frontend-engineer.instructions.md`), mistura componentes Shadcn com HTML
   puro (`<table>`, `<input>`, `<button>` manuais) e não usa TanStack Query nem qualquer
   biblioteca de tabelas ou gráficos.
4. Orçamento de bundle do cliente é **< 150kB gzip** (`performance-engineer.instructions.md`),
   bundle actual ~115kB gzip. ApexCharts (a biblioteca, não o template) pesa ~130-180kB gzip;
   Recharts pesa ~90kB gzip e já é a escolha do próprio template Apex Dashboard.

---

## Decision

### Adoptar

| Peça | Escolha | Motivo |
|---|---|---|
| Biblioteca de gráficos | **Recharts** | Mais leve que ApexCharts, lê `var(--chart-1..5)` nativamente, é a mesma escolha do template de referência |
| Tabelas de dados | **TanStack Table** (headless, ~15kB) | Sorting/filtering/paginação sem reescrever lógica manual; compõe com `table.tsx` já existente |
| Layout | Novo componente Shadcn `sidebar.tsx` (fixo, collapsible) + `DashboardLayout` organism | Tokens `--sidebar-*` já existem; substitui a navegação por `Tabs` horizontais |
| Extensibilidade | **Registo de widgets** (`dashboardWidgetRegistry.ts`) com interface `DashboardWidget { id, title, size, component: LazyExoticComponent, requiredFeature? }` | Novas funcionalidades = registar um widget novo, nunca editar o layout central (OCP) |
| Activação por tenant | `configs/<slug>/config.json` → `dashboard.widgets: string[]` | Mantém o princípio "tudo é engine-level" — zero `if (tenant === 'x')` no código |
| Refactor de `AdminPage.tsx` | Dividir em `admin/tabs/*.tsx`, `admin/widgets/*.tsx`, `admin/DataTable.tsx` (Atomic Design), migração incremental tab-a-tab com `e2e/tests/admin-tabs.spec.ts` como rede de segurança | Resolve a violação da regra de 200 linhas sem big-bang |
| Carregamento | Todos os widgets/gráficos via `React.lazy` + `Suspense`, code-split por tab | Protege o orçamento de 150kB gzip |

### Fora de âmbito (por agora)

- **Migração para Next.js** — não há justificação de negócio para reescrever o routing/SPA existente.
- **Theme Customizer completo** (presets de cor, RTL, densidade) — já existe theming por tenant via `useTenantTheme()`; sem requisito de negócio para presets adicionais.
- **Framer Motion, Kanban, Mail, Chat, páginas de Auth/Billing do template** — são páginas de showcase do Apex Dashboard sem correspondência nas necessidades reais dos tenants (agendamentos, waitlist, analytics, feedback, conhecimento, pacientes).
- **TanStack Query** — gap real e pré-existente, mas tratado como iniciativa separada (não é bloqueador para o dashboard).
- **Command Palette (`cmdk`)** — candidato a fase futura opcional, não crítico para o MVP do dashboard.

---

## Rationale

**Por que Recharts em vez de ApexCharts (a biblioteca)?**
O próprio template "Apex Dashboard" usa Recharts internamente — seguir a mesma escolha entrega
o resultado visual pedido sem o custo de bundle da biblioteca ApexCharts. Recharts também lê
CSS custom properties (`var(--chart-1)`) directamente nos elementos SVG, o que combina
perfeitamente com os tokens que já existem em `index.css`, evitando qualquer camada de
sincronização de tema manual.

**Por que registo de widgets em vez de tabs hardcoded?**
O pedido explícito do utilizador foi "preparado para adicionar qualquer elemento de nova
funcionalidade" — um registo com interface comum + activação via config satisfaz isso
directamente e está alinhado com o princípio arquitectural inviolável do projecto ("tudo é
engine-level").

**Por que refactor incremental e não reescrita total de `AdminPage.tsx`?**
O ficheiro está em produção e funcional. Já existe cobertura E2E (`e2e/tests/admin-tabs.spec.ts`)
que serve de rede de segurança para migrar tab-a-tab sem regressão, reduzindo risco face a uma
reescrita completa.

---

## Consequences

**Positivas:**
- Bundle final estimado com Recharts + TanStack Table + lazy-loading: acréscimo de ~110kB gzip,
  carregado apenas quando o tab Analytics é visitado — bundle inicial mantém-se dentro do
  orçamento de 150kB.
- Zero trabalho de sincronização de tema (tokens já existem).
- Qualquer tenant futuro herda o mesmo dashboard sem código condicional.

**Negativas / trade-offs:**
- Duas novas dependências de produção (`recharts`, `@tanstack/react-table`) — devem ser
  auditadas (`npm audit`) antes do primeiro deploy.
- Refactor de `AdminPage.tsx` é esforço não-trivial (estimado no plano do Tech Lead) e requer
  actualização de snapshots E2E (`npm run e2e:update`) a cada fase.
- Aumenta a superfície de componentes Shadcn a manter (`sidebar.tsx`, `chart.tsx` novos).

---

## Alternatives Considered

| Alternativa | Razão de rejeição |
|---|---|
| ApexCharts (biblioteca) | ~2x o peso de Recharts, sem leitura nativa de CSS vars, sem ganho funcional relevante para os gráficos necessários (área, barra, pizza) |
| Migrar para Next.js para reutilizar o template directamente | Custo de reescrita de routing/build/deploy não justificado; projecto já tem infra Vite+PM2+Nginx estável |
| Reescrever `AdminPage.tsx` do zero | Risco de regressão maior sem ganho proporcional; migração incremental atinge o mesmo resultado final |
| Adoptar Theme Customizer completo (presets/RTL) | Sem requisito de negócio; theming por tenant já resolvido via `useTenantTheme()` |
