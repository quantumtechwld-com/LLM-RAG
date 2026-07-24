# Dashboard Admin — Guia de Arquitectura Modular

> **Princípio inviolável:** o Dashboard é **sempre** composto por widgets registados, nunca por
> código condicional por tenant. Este documento é a referência viva para qualquer agente ou
> engenheiro que precise de adicionar, alterar ou remover uma funcionalidade do Dashboard.
> Para o histórico da decisão original, ver [ADR-010](adr/010-dashboard-architecture.md).

## Porquê este documento existe

O Dashboard (tab "Dashboard" do Admin) foi desenhado para ser **reutilizado por todos os
tenants actuais e futuros**, cada um com necessidades diferentes mas complementares (ex.: uma
clínica pode querer um widget de "Faltas por especialidade", outra pode querer "Ocupação por
unidade" — ambos KPIs operacionais sobre os mesmos dados de marcações). Sem uma regra explícita
e um processo documentado, a tentação natural ao adicionar uma necessidade de um tenant
específico é fazer um `if (tenant === 'x')` dentro do layout — isso **quebra o princípio
arquitectural central do projecto** ("tudo é engine-level", ver `copilot-instructions.md`) e
tornaria o Dashboard cada vez mais frágil e impossível de reutilizar.

Este documento existe para que essa regra nunca dependa de memória humana ou de um agente
"lembrar-se" do ADR — é o ponto de checagem obrigatório sempre que alguém for tocar em
`client/src/pages/admin/dashboard/**`.

---

## Regra fundamental

**Nenhuma funcionalidade nova do Dashboard deve ser implementada editando directamente o
layout (`DashboardTab.tsx`) ou inserindo lógica condicional de tenant em qualquer ficheiro do
Dashboard.** Toda funcionalidade nova é um **widget novo**, registado no
`dashboardWidgetRegistry.ts`, seguindo o contrato `DashboardWidget`.

```typescript
export interface DashboardWidget {
  id: string
  title: string
  size: DashboardWidgetSize        // 'full' | 'half'
  component: LazyExoticComponent<(props: DashboardWidgetProps) => JSX.Element>
  requiredFeature?: string          // feature-flag opcional por tenant (ver secção abaixo)
}

export interface DashboardWidgetProps {
  tenant: string
  locale: string
  analytics: AnalyticsData
}
```

`DashboardTab.tsx` **nunca** deve crescer com novo JSX específico de uma funcionalidade — a sua
única responsabilidade é iterar `DASHBOARD_WIDGETS` e renderizar a grid com lazy-loading. Se
sentires necessidade de editar este ficheiro para "só adicionar uma coisinha", é sinal de que
deves criar um widget novo em vez disso.

---

## Estrutura de pastas

```
client/src/pages/admin/dashboard/
├── dashboardWidgetRegistry.ts   ← único ponto de registo — fonte de verdade
├── DashboardTab.tsx              ← renderiza a grid a partir do registry (não editar por feature)
├── KpiCard.tsx                   ← componente base reutilizável (atom)
├── KpiRow.tsx                    ← widget "Indicadores"
├── SessionsChart.tsx             ← widget "Sessões (7 dias)"
├── AppointmentsStatusChart.tsx   ← widget "Marcações por estado"
└── AppointmentsCalendar.tsx      ← widget "Calendário de marcações"
```

Cada widget é um ficheiro próprio, `export default`, componente puro que recebe apenas
`DashboardWidgetProps`. Componentes auxiliares específicos de um widget (ex.: um sub-componente
de linha de tabela usado só por um widget) vivem no mesmo ficheiro ou, se crescerem, numa
sub-pasta `dashboard/<widget-id>/`.

---

## Checklist obrigatória para adicionar um widget novo

1. **Definir os dados necessários.** Se o widget precisa de dados que já estão em
   `AnalyticsData` (ver `client/src/api/admin.ts`), usa-os directamente via props. Se precisa de
   um endpoint novo, cria o endpoint no backend (`GET /admin/:tenant/...`) — nunca calcules
   agregações client-side que deveriam ser responsabilidade do backend (ver
   `performance-engineer.instructions.md` — evitar N+1 / cálculo pesado no cliente).
2. **Criar o ficheiro do widget** em `client/src/pages/admin/dashboard/<NomeDoWidget>.tsx`,
   `export default function NomeDoWidget(props: Readonly<DashboardWidgetProps>): JSX.Element`.
3. **Usar apenas Shadcn/UI + Recharts** para consistência visual (`Card`, `ChartContainer`, os
   tokens `var(--chart-1..5)` já definidos em `index.css`) — nunca introduzir uma biblioteca de
   gráficos ou tabelas alternativa sem passar pelo Software Architect (ver ADR-010,
   "Alternatives Considered").
4. **Registar em `dashboardWidgetRegistry.ts`**:
   ```typescript
   {
     id: 'novo-widget',
     title: 'Título Legível',
     size: 'half', // ou 'full' se ocupar a largura toda
     component: lazy(() => import('./NovoWidget')),
   }
   ```
5. **Nunca editar `DashboardTab.tsx`** para acomodar o widget — o registo é suficiente.
6. **Se o widget só faz sentido para alguns tenants**, usar `requiredFeature` (ver secção
   seguinte) — nunca `if (tenant === 'slug')` no componente ou no registry.
7. **Manter o limite de ≤ 200 linhas por componente** (`frontend-engineer.instructions.md`). Se
   o widget crescer além disso, extrair sub-componentes para uma sub-pasta dedicada.
8. **Actualizar `e2e/tests/admin-tabs.spec.ts` / snapshots** (`npm run e2e:update`) se o novo
   widget alterar a estrutura visual da tab Dashboard.
9. **Lazy-load sempre** (`React.lazy` + já coberto pelo `Suspense` do `DashboardTab.tsx`) —
   nunca importar directamente no topo do registry, para proteger o orçamento de bundle
   (< 150kB gzip, ver `performance-engineer.instructions.md`).

---

## Activação por tenant — como fazer correctamente

**Situação actual:** todos os widgets registados em `DASHBOARD_WIDGETS` são mostrados para
todos os tenants. O campo `requiredFeature` já existe na interface `DashboardWidget` mas **não
está ainda ligado** a nenhum schema do servidor.

**Quando um tenant precisar de um widget que não faz sentido para outros** (ex.: um widget de
"Ocupação por unidade" só relevante para tenants com múltiplas unidades físicas), o caminho
correcto é:

1. Adicionar o campo `dashboard.widgets: string[]` (lista de `id`s de widgets activos) ao schema
   Zod de `configs/<slug>/config.json` no backend — nunca no frontend.
2. Expor esse campo via `GET /config/:tenant` (já existe endpoint de config pública/privada —
   ver `TENANTS.md`).
3. Em `DashboardTab.tsx`, filtrar `DASHBOARD_WIDGETS` por
   `!widget.requiredFeature || tenantConfig.dashboard?.widgets?.includes(widget.requiredFeature)`.
4. **Nunca** fazer esse filtro com o `tenantSlug` directamente — é sempre através de um campo de
   config, mantendo o princípio "tudo é engine-level".

Isto ainda não foi implementado (ver ADR-010, secção "Fora de âmbito") — quando for necessário,
esta é a única forma aceite de o fazer.

---

## Anti-padrões — nunca fazer

| Anti-padrão | Porquê é proibido | Alternativa correcta |
|---|---|---|
| `if (tenant === 'cmp') return <WidgetX />` em qualquer ficheiro do Dashboard | Viola "tudo é engine-level" — regra não-negociável do projecto | `requiredFeature` + `dashboard.widgets` no config do tenant |
| Adicionar JSX de uma funcionalidade nova directamente em `DashboardTab.tsx` | Volta a tornar o layout um monólito, perdendo o benefício do registry | Criar um widget novo e registá-lo |
| Widget a fazer fetch directo de endpoints sem usar `client/src/api/admin.ts` | Quebra a camada de API centralizada, dificulta mocking em testes E2E | Adicionar a função de fetch em `api/admin.ts` e importar no widget |
| Widget sem `React.lazy` | Aumenta o bundle inicial, ultrapassando o orçamento de 150kB gzip | Sempre `lazy(() => import('./Widget'))` no registry |
| Introduzir nova biblioteca de gráficos/tabelas por widget | Duplica dependências, quebra consistência visual, aumenta bundle sem necessidade | Recharts (gráficos) + TanStack Table (tabelas), já adoptados (ADR-010) |
| Widget que calcula agregações pesadas client-side a partir de dados brutos | Risco de performance conforme o tenant cresce (`performance-engineer.instructions.md`) | Endpoint de backend já agregado (aggregation pipeline MongoDB) |

---

## Checklist de revisão (Code Reviewer / Engineering Governance)

Sempre que uma PR tocar em `client/src/pages/admin/dashboard/**`, verificar:

- [ ] Nenhuma nova lógica condicional de `tenantSlug` foi introduzida
- [ ] `DashboardTab.tsx` não foi editado para acomodar uma funcionalidade específica (só para
      mudanças estruturais da grid em si, ex.: novo breakpoint)
- [ ] Todo widget novo está registado em `dashboardWidgetRegistry.ts` com `lazy()`
- [ ] Todo widget novo usa apenas Shadcn/UI + Recharts/TanStack Table
- [ ] Nenhum widget ultrapassa 200 linhas sem justificação
- [ ] Snapshots E2E do Dashboard actualizados se a UI mudou intencionalmente

---

## Relação com outros documentos

- [ADR-010](adr/010-dashboard-architecture.md) — decisão arquitectural original (Recharts,
  TanStack Table, sidebar, registo de widgets) — histórico, não editar retroactivamente.
- [dashboard-wireframe.html](dashboard-wireframe.html) — wireframe visual de referência.
- `frontend-engineer.instructions.md` — regras gerais de componentes React do projecto.
- `performance-engineer.instructions.md` — orçamento de bundle e regras de agregação de dados.
- `copilot-instructions.md` — princípio "tudo é engine-level" (regra-mãe deste documento).
