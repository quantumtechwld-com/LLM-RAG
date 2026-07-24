# demo-engine — Instruções do Projecto

## O que é este projecto
Motor de chat multi-tenant com RAG (Retrieval-Augmented Generation), agendamento de consultas via LLM, OTP, lembretes SMS e painel admin. Stack: **Node.js + TypeScript + MongoDB + React + Vite**. Deploy: **VPS HostGator + PM2 + Nginx**.

## Fluxo Obrigatório de Trabalho

**Toda solicitação deve passar pelo Engineering Manager.** Nunca implementar directamente sem análise prévia.

```
Requisito → @engineering-manager → Plano → Especialistas → Implementação → Revisão → Merge
```

1. Entender requisito e impacto
2. Identificar áreas afectadas (Backend / Frontend / DB / Security / etc.)
3. Delegar aos agentes especialistas correctos
4. Implementar conforme plano aprovado
5. Testar (QA Engineer)
6. Rever código (Code Reviewer)
7. Documentar se API ou feature pública

## Regra de Deploy para Produção

**Quando for solicitado deploy para produção**, o agente responsável deve:

1. Compilar e verificar TODOS os componentes com alterações (servidor, cliente)
2. Executar os comandos de deploy completos numa sequência sem interrupção
3. Incluir verificação de health check no final
4. **O utilizador NÃO deve precisar de executar comandos adicionais**

O script de deploy completo está documentado em `AGENTS.md` → secção `## 🚀 DEPLOY COMPLETO`.

## Princípio Arquitectural CRÍTICO

**Tudo é engine-level.** Nunca hardcodar `tenantSlug`. Cada feature funciona para qualquer tenant via `configs/<slug>/config.json`.

## Stack e Versões

| Camada | Tecnologia |
|---|---|
| Runtime | Node.js 20 + TypeScript strict |
| Framework API | Express 4 |
| Base de dados | MongoDB + Mongoose |
| Frontend | React 18 + Vite + Tailwind CSS v4 |
| UI Components | Shadcn/UI (base-nova, Radix UI) |
| Testes server | Vitest + supertest + mongodb-memory-server |
| Testes E2E | Playwright |
| Logs | Pino (nunca `console.log` em produção) |
| Validação | Zod em todos os endpoints |
| Auth | JWT por tenant com roles hierárquicos |

## Regras Não Negociáveis

- **Sem `any` TypeScript** sem justificação explícita
- **Sem `console.log`** — usar logger pino
- **Sem secrets hardcoded** — sempre via `env.ts` + variáveis de ambiente
- **Sem lógica de negócio em routes** — usar services/repositories
- **Sem N+1 queries** — usar aggregation pipelines ou Map
- **Sem `window.confirm()`** — usar Shadcn AlertDialog
- **`requireRole()` obrigatório** em todos os endpoints protegidos
- **Zod obrigatório** em todos os endpoints com input do utilizador

## Stack de Testes (sempre verde antes de commit)

```bash
cd server && npx vitest run          # contagem actual: ver docs/project-context.md (fonte canónica)
cd server && npx tsc --noEmit        # 0 erros
cd client && npx tsc --noEmit        # 0 erros
npx tsc --project tsconfig.e2e.json --noEmit  # 0 erros E2E
cd client && npm run build           # build produção EXIT:0
```

## Agentes Disponíveis

| Agente | Quando usar |
|---|---|
| `@engineering-manager` | **Sempre primeiro** — triagem e coordenação |
| `@product-analyst` | Análise de requisitos, User Stories |
| `@software-architect` | Decisões arquitecturais, ADRs, diagramas |
| `@tech-lead` | Backlog, roadmap, estimativas, DoD |
| `@backend-engineer` | APIs, services, repositories, middlewares |
| `@frontend-engineer` | Componentes React, hooks, UX, Shadcn/UI |
| `@database-engineer` | Modelos, índices, queries, migrations |
| `@devops-engineer` | Docker, deploy, Nginx, PM2, infra |
| `@security-engineer` | OWASP, JWT, GDPR, threat modeling |
| `@qa-engineer` | Testes unitários, integração, E2E |
| `@code-reviewer` | Revisão de código (nunca implementa) |
| `@performance-engineer` | Big O, profiling, caching, queries |
| `@documentation-engineer` | README, ADRs, runbooks, changelogs |
| `@knowledge-manager` | Memória técnica, Context Package, agent registry, ADRs |
| `@engineering-governance` | Auditar conformidade com padrões e processos |

## Documentação de Referência

- Arquitectura: `docs/ARCHITECTURE.md`
- Deploy: `docs/DEPLOYMENT.md`
- Desenvolvimento: `docs/DEVELOPMENT.md`
- Testes: `docs/TESTING.md`
- Segurança: `docs/SECURITY.md`
- ADRs: `docs/adr/`
- Operações VPS: `AGENTS.md` (na raiz)
- Context Package: `docs/project-context.md`
- Catálogo de Agentes: `docs/agents/agent-registry.md`
- Onboarding: `docs/START-HERE.md`
- Roadmap: `/memories/repo/demo-engine-roadmap.md`
