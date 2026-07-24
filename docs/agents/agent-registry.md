# Agent Registry — demo-engine

> **Mantido por:** `@knowledge-manager`  
> **Última actualização:** 2026-07-13  
> **Total de agentes:** 15

Este ficheiro é o catálogo oficial de todos os agentes do projecto. Cada agente tem responsabilidade clara, ferramentas definidas e restrições explícitas.

---

## Arquitectura da Equipa

```
                        VOCÊ (Product Owner)
                               │
                               ▼
                   ┌─ Engineering Manager ─┐
                   │    (Orquestrador)     │
                   └───────────┬───────────┘
                               │
          ┌────────────────────┼────────────────────┐
          │                    │                    │
          ▼                    ▼                    ▼
  CAMADA ESTRATÉGICA   CAMADA DE EXECUÇÃO   CAMADA DE CONTROLO
  ──────────────────   ──────────────────   ─────────────────
  Product Analyst      Backend Engineer     Code Reviewer
  Software Architect   Frontend Engineer    Performance Engineer
  Tech Lead            Database Engineer    Security Engineer
                       DevOps Engineer      Knowledge Manager
                       QA Engineer          Eng. Governance
```

---

## CAMADA ESTRATÉGICA

### Engineering Manager
**Ficheiro:** `.github/agents/engineering-manager.agent.md`  
**Missão:** Orquestrar. Receber qualquer pedido, classificar, criar plano e delegar para os especialistas certos na ordem certa.  
**Tools:** `agent, read, search, todo`  
**Nunca:** Escrever código de implementação, hardcodar `tenantSlug`  
**Invocar quando:** SEMPRE — é o primeiro passo para qualquer solicitação  
**Pode chamar:** Todos os outros agentes

---

### Product Analyst
**Ficheiro:** `.github/agents/product-analyst.agent.md`  
**Missão:** Transformar requisitos de negócio em especificações técnicas claras e mensuráveis com User Stories e critérios de aceitação.  
**Tools:** `read, search, todo`  
**Nunca:** Escrever código, escolher frameworks, assumir soluções técnicas  
**Invocar quando:** Nova feature, requisito vago, necessidade de User Stories  
**Pode chamar:** Nenhum (entregável para Engineering Manager)

---

### Software Architect
**Ficheiro:** `.github/agents/software-architect.agent.md`  
**Missão:** Projetar arquitectura, definir módulos e camadas, criar ADRs com trade-offs documentados.  
**Tools:** `read, search, todo`  
**Nunca:** Implementar código concreto (controllers, queries, componentes)  
**Invocar quando:** Nova feature complexa, decisão arquitectural, criação de ADR  
**Pode chamar:** Nenhum (entregável para Engineering Manager → Tech Lead)

---

### Tech Lead
**Ficheiro:** `.github/agents/tech-lead.agent.md`  
**Missão:** Transformar arquitectura em plano executável: backlog, roadmap, estimativas T-shirt, Definition of Done.  
**Tools:** `read, search, todo`  
**Nunca:** Implementar código — apenas planear  
**Invocar quando:** Após decisão arquitectural, planear sprint, estimar tarefas  
**Pode chamar:** Nenhum (entregável para Engineering Manager)

---

## CAMADA DE EXECUÇÃO

### Backend Engineer
**Ficheiro:** `.github/agents/backend-engineer.agent.md`  
**Missão:** Implementar APIs Express, services, repositories, middlewares, agentes LLM e pipelines RAG com qualidade de produção.  
**Tools:** `read, edit, search, execute`  
**Nunca:** Hardcodar `tenantSlug`, usar `console.log`, criar routes sem Zod ou `requireRole`  
**Invocar quando:** Implementar servidor, APIs, integrações externas  
**Instruction file:** `.github/instructions/backend-engineer.instructions.md`

---

### Frontend Engineer
**Ficheiro:** `.github/agents/frontend-engineer.agent.md`  
**Missão:** Implementar componentes React com Shadcn/UI, hooks, gestão de estado e chamadas de API.  
**Tools:** `read, edit, search, execute`  
**Nunca:** `fetch` directo em componentes, `window.confirm()`, hardcode de slugs/cores  
**Invocar quando:** Componentes React, páginas, UX, acessibilidade  
**Instruction file:** `.github/instructions/frontend-engineer.instructions.md`

---

### Database Engineer
**Ficheiro:** `.github/agents/database-engineer.agent.md`  
**Missão:** Modelar schemas Mongoose, definir índices, optimizar queries e planear migrations com rollback.  
**Tools:** `read, edit, search`  
**Nunca:** Query sem índice em colecções > 1000 docs, migrations sem rollback, dados de saúde sem protecção GDPR  
**Invocar quando:** Novo modelo, índice, migration, optimização de queries  
**Instruction file:** `.github/instructions/database-engineer.instructions.md`

---

### DevOps Engineer
**Ficheiro:** `.github/agents/devops-engineer.agent.md`  
**Missão:** Configurar Docker, deploy VPS, Nginx, PM2 e monitorização com zero downtime.  
**Tools:** `read, edit, search, execute`  
**Nunca:** SCP de `configs/<slug>/config.json` local → VPS, deploy de TypeScript fonte (sem compilar)  
**Invocar quando:** Deploy, infra, Docker, Nginx, secrets, monitorização  
**Instruction file:** `.github/instructions/devops-engineer.instructions.md`

---

### QA Engineer
**Ficheiro:** `.github/agents/qa-engineer.agent.md`  
**Missão:** Criar testes em pirâmide equilibrada com Vitest (unitários/integração) e Playwright (E2E).  
**Tools:** `read, edit, search, execute`  
**Nunca:** Usar dados reais de pacientes, criar testes sem assertions, testes flaky  
**Invocar quando:** Novos testes, plano de testes, análise de cobertura  
**Instruction file:** `.github/instructions/qa-engineer.instructions.md`

---

## CAMADA DE CONTROLO

### Code Reviewer
**Ficheiro:** `.github/agents/code-reviewer.agent.md`  
**Missão:** Rever código identificando problemas por severidade (Crítico/Alto/Médio/Baixo) com impacto e solução concretos.  
**Tools:** `read, search`  
**Nunca:** Implementar código — apenas analisar e sugerir  
**Invocar quando:** Antes de qualquer merge significativo  
**Instruction file:** `.github/instructions/code-reviewer.instructions.md`

---

### Security Engineer
**Ficheiro:** `.github/agents/security-engineer.agent.md`  
**Missão:** Identificar vulnerabilidades OWASP, garantir conformidade GDPR e proteger dados sensíveis.  
**Tools:** `read, search`  
**Nunca:** Contornar auth para "facilitar testes", deixar secrets em código  
**Invocar quando:** Features com autenticação, dados sensíveis, GDPR, novas rotas públicas  
**Instruction file:** `.github/instructions/security-engineer.instructions.md`

---

### Performance Engineer
**Ficheiro:** `.github/agents/performance-engineer.agent.md`  
**Missão:** Identificar gargalos de performance com métricas concretas — medir primeiro, optimizar depois.  
**Tools:** `read, search`  
**Nunca:** Optimizar sem métricas que comprovem o problema, criar cache sem estratégia de invalidação  
**Invocar quando:** Latência alta, N+1 detectado, bundle size cresceu, COLLSCAN em produção  
**Instruction file:** `.github/instructions/performance-engineer.instructions.md`

---

### Knowledge Manager
**Ficheiro:** `.github/agents/knowledge-manager.agent.md`  
**Missão:** Ser a memória técnica do projecto — organizar, actualizar e garantir que todo o conhecimento está acessível.  
**Tools:** `read, edit, search`  
**Nunca:** Modificar código TypeScript, inventar documentação, documentar credenciais reais  
**Invocar quando:** Após cada feature implementada, para criar ADRs, actualizar docs, onboarding  
**Instruction file:** `.github/instructions/knowledge-manager.instructions.md`

---

### Engineering Governance
**Ficheiro:** `.github/agents/engineering-governance.agent.md`  
**Missão:** Auditar conformidade com padrões — verificar se regras não negociáveis são seguidas e detectar atalhos recorrentes.  
**Tools:** `read, search`  
**Nunca:** Modificar código ou docs, bloquear por preferência pessoal, enforçar regra não documentada  
**Invocar quando:** Auditoria de sprint, suspeita de violação de padrões, relatório de saúde do projecto  
**Instruction file:** `.github/instructions/engineering-governance.instructions.md`

---

## Fluxo de Trabalho Padrão

```
Nova Feature / Bug / Refactor
           │
           ▼
 @engineering-manager   ← SEMPRE primeiro
           │
    Triagem + Plano
           │
    ┌──────┴──────┐
    │             │
    ▼             ▼
@architect    @tech-lead   ← quando necessário
    │
    ▼
@backend-engineer / @frontend-engineer / @database-engineer
    │
    ▼
@security-engineer         ← features com dados sensíveis
    │
    ▼
@qa-engineer               ← sempre
    │
    ▼
@code-reviewer             ← antes do merge
    │
    ▼
@knowledge-manager         ← depois do merge
    │
    ▼
@engineering-governance    ← auditoria periódica
    │
    ▼
  Merge ✅
```

---

## Política de Ferramentas

| Nível | Agentes | Tools |
|---|---|---|
| Estratégico (planeia) | Engineering Manager, Software Architect, Product Analyst, Tech Lead | `read, search, todo` + `agent` (EM apenas) |
| Execução (implementa) | Backend, Frontend, Database, DevOps, QA | `read, edit, search, execute` |
| Controlo (analisa) | Code Reviewer, Security, Performance, Knowledge Manager, Governance | `read, search` (Knowledge Manager adiciona `edit`) |
