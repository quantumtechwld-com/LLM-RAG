# ADR-007 — Proactive Agent (Lembretes SMS) via PM2 `cron_restart`, não `node-cron` interno

**Date:** implementado antes de 2026-07-21, formalizado e corrigido em 2026-07-21 (Incidente 2)
**Status:** Accepted

---

## Context

O sistema precisa de enviar lembretes SMS de consulta agendada (24h antes) sem intervenção manual.
Duas abordagens comuns para agendamento periódico em Node.js: (1) um agendador interno ao processo
(ex.: biblioteca `node-cron`, residente enquanto o processo Node corre), ou (2) delegar o
agendamento ao supervisor de processos (PM2) via `cron_restart`, correndo o script uma vez por
invocação e terminando.

Um incidente em produção (**Incidente 2**, `AGENTS.md`, 2026-07-21) revelou que o processo
`demo-engine-reminders` nunca disparava correctamente: (a) o script não carregava `.env` porque o
PM2 não propaga automaticamente variáveis fora de `env_production`, e (b) o script tentava
detectar "invocação directa" via `process.argv[1]`, uma heurística que **não funciona sob PM2**
(o PM2 carrega o script via `require()` interno, não via `node script.js`), fazendo o script cair
sempre no ramo de auto-agendamento via `node-cron` em vez de correr uma vez e sair — criando uma
corrida entre dois agendadores (o `cron_restart` do PM2 e o `node-cron` interno) que raramente
disparava de forma fiável.

---

## Decision

Usar exclusivamente o **`cron_restart` do PM2** (`deploy/ecosystem.config.cjs`) como único
agendador do envio de lembretes, com o script standalone a correr a lógica uma única vez e a
terminar (`process.exit(0)`), sem qualquer `node-cron` residente:

```js
{
  name: 'demo-engine-reminders',
  script: './server/dist/server/src/scripts/cron-scheduler.js',
  cron_restart: '0 18 * * *',   // 18h UTC diariamente
  autorestart: false,           // não reiniciar ao terminar — só o cron_restart o volta a iniciar
  exec_mode: 'fork',
  instances: 1,
}
```

Regras associadas (aplicáveis a qualquer novo script standalone gerido pelo PM2):

1. `import { config } from 'dotenv'; config({ quiet: true })` **antes** de importar `env` — replica
   exactamente o padrão de `server.ts`, porque scripts em modo fork/cron não herdam o `.env` do
   projecto automaticamente (o PM2 só passa as chaves definidas em `env_production`).
2. **Nunca** usar `process.argv[1]` (ou heurística de path) para decidir se o script deve correr
   uma vez ou ficar residente — falha sob PM2. Se o script é entry-point directo do PM2, deve
   **sempre** correr a lógica principal uma vez e sair, sem branch condicional.
3. O agendamento diário é feito exclusivamente pelo `cron_restart` do `ecosystem.config.cjs`,
   nunca por `node-cron` interno em simultâneo.

---

## Rationale

**Por que PM2 `cron_restart` em vez de `node-cron` residente?**
O processo principal (`demo-engine`) já usa `cron_restart: '0 4 * * *'` para reinício diário —
manter a mesma primitiva para o job de lembretes evita duas fontes de agendamento distintas
(PM2 + biblioteca aplicativa) que podem entrar em corrida, como aconteceu no Incidente 2. Um
processo `cron_restart` com `autorestart: false` é semanticamente "corre uma vez por dia e some" —
mais simples de raciocinar e de observar via `pm2 describe` (`status: stopped` entre execuções é o
estado esperado, não um erro).

**Por que não confiar em `process.argv[1]` para dual-mode (standalone vs. importado)?**
Heurísticas baseadas em `process.argv` assumem que o processo foi lançado via `node script.js`.
O PM2, em modo fork, carrega o ficheiro internamente via `require()`, pelo que `process.argv[1]`
não reflecte o nome do script — a heurística falha silenciosamente e sem erro visível, tornando o
bug difícil de detectar sem inspeccionar logs de produção linha a linha.

---

## Consequences

- Qualquer novo job periódico (ex.: futura limpeza de dados, relatórios) deve seguir o mesmo
  padrão: entry-point único, sem dual-mode, agendado via `cron_restart` no
  `deploy/ecosystem.config.cjs`.
- Validação pós-fix exige verificação manual em produção antes de confiar no próximo disparo
  agendado (`pm2 restart demo-engine-reminders` + inspecção de log) — não assumir que corrigir o
  código é suficiente sem confirmar o comportamento real no VPS.
- Se o script disparar notificações reais (SMS), validar manualmente exige cuidado extra (confirmar
  primeiro, via leitura read-only, se há destinatários reais antes de forçar uma execução).

## Referências

- `deploy/ecosystem.config.cjs`
- `server/src/scripts/cron-scheduler.ts`
- `AGENTS.md` — Incidente 2 (2026-07-21)
- `/memories/repo/demo-engine-roadmap.md`
