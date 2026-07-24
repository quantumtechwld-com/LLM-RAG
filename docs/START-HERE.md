# START HERE — demo-engine

> **Para novos engenheiros e agentes.** Leia este ficheiro primeiro.
> Tempo estimado: 10 minutos de leitura + 20 minutos de setup.
> **Última actualização:** 2026-07-21

---

## 0. Checklist diário (resumo rápido — humanos e agentes)

Sequência a seguir sempre que se trabalha neste projecto, do início ao fim de uma tarefa:

1. **Antes de codificar** — reler as [regras não negociáveis](#2-regras-não-negociáveis-leia-antes-de-escrever-qualquer-código) (secção 2) e as correcções críticas de contexto abaixo delas.
2. **Antes de implementar qualquer feature/bug/refactor** — passar sempre primeiro por `@engineering-manager` (secção 5). Nunca implementar directamente sem triagem.
3. **Durante o desenvolvimento** — correr a [stack de testes](#4-stack-de-testes-deve-passar-100) (secção 4) localmente com frequência, não só no fim.
4. **Antes de qualquer commit** — confirmar que a stack de testes está 100% verde (contagem canónica em [project-context.md](project-context.md)) e que `@code-reviewer` foi consultado para mudanças não triviais.
5. **Antes de qualquer deploy para produção** — ler o `AGENTS.md` na raiz (secção "INCIDENTES CONHECIDOS" primeiro) e seguir o checklist de deploy da [secção 7](#7-deploy-para-produção) sem saltar passos (compilar → SCP → permissões → `pm2 reload` → health check → validação com `curl`).
6. **Depois de qualquer feature/fix relevante** — actualizar a documentação afectada (`@knowledge-manager`) para que `project-context.md` continue a ser a fonte fiável para o próximo humano ou agente.

> Esta secção é um resumo de navegação — os detalhes de cada passo estão nas secções numeradas abaixo. Não duplicar conteúdo aqui; só apontar para a secção certa.

---

## 1. O que é este projecto?

Motor de chat multi-tenant com IA (RAG + LLM), agendamento de consultas, OTP via SMS e painel admin. Cada cliente (tenant) tem a sua própria configuração em `configs/<slug>/config.json`.

**Leia em 2 minutos:** [docs/project-context.md](project-context.md)

---

## 2. Regras não negociáveis (leia antes de escrever qualquer código)

```
1. tenantSlug NUNCA hardcoded no código — sempre como parâmetro
2. Sem console.log — usar pino logger
3. Sem any TypeScript sem justificação
4. Zod em todos os endpoints com input
5. requireRole() em todos os endpoints protegidos
6. Stack de testes deve estar verde antes de qualquer commit
7. JWT_ACCESS_SECRET e JWT_REFRESH_SECRET OBRIGATÓRIOS em produção — sem default no código
8. role:'system' NUNCA enviado pelo cliente no chat — bloqueado no schema
```

**Constituição completa:** [.github/copilot-instructions.md](../.github/copilot-instructions.md)

### Correcções críticas de contexto após 2026-07-14

- “Chat público” já não significa “tenant público com `super_admin` automático”. Esse comportamento só existe em dev/test como compatibilidade local.
- Em produção, um tenant sem `secretHash` é bloqueado por defeito com `503 NOT_CONFIGURED`.
- O acesso público controlado passa por `publicChat=true` + `POST /api/auth/public-token/:tenant`, que emite um JWT anónimo com `scope: public_chat` e não concede privilégios administrativos.
- Sessões de chat e feedback estão ligadas ao actor autenticado via `actorKey`; um `sessionId` não pode ser reutilizado por outro actor.

---

## 3. Setup do ambiente local

### Pré-requisitos
- Node.js 20 LTS
- Docker Desktop (para MongoDB local)
- VS Code com extensão GitHub Copilot

### Passos

```bash
# 1. Clonar e instalar
git clone <repo>
cd demo-engine
npm install          # root
cd server && npm install
cd ../client && npm install

# 2. Variáveis de ambiente
cp .env.example .env
# Editar .env com as variáveis necessárias (ver .env.example)

# 3. Iniciar ambiente de desenvolvimento
docker compose up    # MongoDB + server + client

# URLs locais:
# Chat:  http://localhost:5173/cmp
# Admin: http://localhost:5173/cmp/admin
# API:   http://localhost:3001/api/health
```

### Nota sobre ambiente local vs produção

- Em local, o servidor faz bind a `127.0.0.1:3001` por omissão.
- Em produção, o Node também fica bound a `127.0.0.1:3001`, sempre atrás de Nginx.
- Não assumir que um tenant “sem secretHash” estará acessível em produção só porque funciona localmente.

**Guia detalhado:** [docs/DEVELOPMENT.md](DEVELOPMENT.md)

---

## 4. Stack de testes (deve passar 100%)

```bash
cd server && npx vitest run          # contagem actual: ver docs/project-context.md (fonte canónica — confirmado 2026-07-22: 45 ficheiros, 772 testes)
cd server && npx tsc --noEmit        # TypeScript server
cd client && npx tsc --noEmit        # TypeScript client
npx tsc --project tsconfig.e2e.json --noEmit  # TypeScript E2E
cd client && npm run build           # build produção

npm run e2e          # testes E2E (structural, sem servidor)
npm run e2e:smoke    # testes E2E reais (requer docker compose up)
```

**Guia de testes:** [docs/TESTING.md](TESTING.md)

---

## 5. Como trabalhar com agentes

Este projecto usa uma equipa de agentes especializados. **Nunca comece a implementar directamente** — use sempre o Engineering Manager primeiro.

```
@engineering-manager  ← SEMPRE PRIMEIRO
```

O Engineering Manager analisa o pedido, identifica quais especialistas são necessários e cria o plano.

**Catálogo completo de agentes:** [docs/agents/agent-registry.md](agents/agent-registry.md)

| Agente | Quando usar |
|---|---|
| `@engineering-manager` | Sempre primeiro — triagem e coordenação |
| `@software-architect` | Decisões arquitecturais, ADRs |
| `@backend-engineer` | APIs, services, repositories |
| `@frontend-engineer` | React, Shadcn/UI, hooks |
| `@database-engineer` | MongoDB, índices, migrations |
| `@security-engineer` | OWASP, GDPR, JWT |
| `@qa-engineer` | Testes Vitest, Playwright |
| `@code-reviewer` | Revisão antes do merge |
| `@knowledge-manager` | Documentação, ADRs, context package |
| `@engineering-governance` | Auditar conformidade com padrões |

---

## 6. Estrutura do projecto

```
server/src/
  routes/       ← Express + Zod validation
  services/     ← business logic
  repositories/ ← MongoDB access
  models/       ← Mongoose schemas
  agents/       ← LLM agents (triage, FAQ, scheduling, complaint, proactive)
  tools/        ← LLM tool calling (agenda.tool)

client/src/
  pages/        ← ChatPage, AdminPage
  components/   ← UI (Shadcn/UI em components/ui/)
  api/          ← fetch functions (NUNCA fetch directo em componentes)
  hooks/        ← custom hooks

configs/<slug>/
  config.json   ← tenant configuration
  docs/*.md     ← RAG knowledge base
```

### Onde verificar auth real antes de documentar ou alterar comportamento

- Fluxo de autenticação por tenant: [server/src/middleware/authenticate.ts](../server/src/middleware/authenticate.ts)
- Emissão de token público: [server/src/routes/auth.route.ts](../server/src/routes/auth.route.ts)
- Binding por actor no chat: [server/src/routes/chat.route.ts](../server/src/routes/chat.route.ts)
- Binding por actor no feedback: [server/src/routes/feedback.route.ts](../server/src/routes/feedback.route.ts)

---

## 7. Deploy para produção

> ⚠️ Leia o `AGENTS.md` na raiz ANTES de qualquer operação em produção.

Resumo do fluxo:
1. Verificar testes (todos verdes)
2. Compilar TypeScript: `cd server && npx tsc && npx tsc-alias`
3. SCP de `server/dist/` e `client/dist/` para VPS
4. Corrigir permissões nginx após SCP do client
5. `pm2 reload demo-engine`
6. Verificar health check

Estado actual relevante:
- O edge Nginx está à frente do Node e termina o tráfego público.
- O processo Node não deve ficar exposto externamente; corre bound a `127.0.0.1:3001`.
- A vaga de segurança/deploy de 2026-07-14 normalizou os headers do edge sem duplicação aparente.

**Guia completo:** [docs/DEPLOYMENT.md](DEPLOYMENT.md) | [AGENTS.md](../AGENTS.md)

> ⚠️ **Antes de qualquer deploy do cliente (`client/dist`)**, ler a secção "INCIDENTES
> CONHECIDOS" no topo do `AGENTS.md` — o `scp -r dist` para um directório remoto já existente
> cria `dist/dist` aninhado e o deploy "corre sem erro" sem actualizar nada (já aconteceu 3
> vezes). Validar sempre com `curl` que o bundle mudou de facto.

---

## 8. Próximos passos

Depois de ler este ficheiro:

1. Leia [docs/project-context.md](project-context.md) — contexto completo do projecto
2. Leia [docs/ARCHITECTURE.md](ARCHITECTURE.md) — como o sistema funciona
3. Corra a stack de testes — confirme que tudo está verde
4. Faça um `docker compose up` e abra `http://localhost:5173/cmp`
5. Leia [docs/agents/agent-registry.md](agents/agent-registry.md) — conheça os agentes

---

> **Dúvidas?** Use `@engineering-manager` no Copilot Chat — ele coordenará os especialistas certos.
