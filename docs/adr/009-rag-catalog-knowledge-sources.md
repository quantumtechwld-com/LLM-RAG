# ADR-009 — Fontes de Conhecimento RAG/Catálogo e Regra de Fronteira

**Date:** 2026-07-20
**Status:** Accepted

---

## Context

Uma auditoria de consistência (`server/src/core/catalog-consistency.ts`, engine-genérica,
cf. testes com vocabulário fora do domínio médico) foi corrida localmente e em produção contra
o tenant `cmp`. Em produção encontrou 1 "fuga crítica": o chunk RAG `especialidades-servicos.md`
ainda continha o texto narrativo de "Cirurgia Plástica", uma especialidade entretanto
desactivada no catálogo operacional.

Investigação confirmou que **não é uma regressão** — é o comportamento esperado de um design
com múltiplas fontes de conhecimento, cada uma com um papel distinto. Faltava documentar essas
fontes e a regra que as torna seguras em conjunto. Este ADR fecha essa lacuna e regista também
uma correcção de um risco real encontrado durante a investigação (`seed-operational-catalog.ts`
podia sobrescrever silenciosamente o estado ao vivo do catálogo).

---

## Decision

### As 6 fontes de conhecimento (nenhuma é redundante — cada uma tem um papel único)

| # | Fonte | Tipo | Sincronizada automaticamente ao alterar o catálogo? | Papel |
|---|---|---|---|---|
| 1 | `operationalcatalogs` (MongoDB) | Dados estruturados | — (é a própria fonte de verdade) | Estado ao vivo: `active`/`inactive`, preços, ofertas, coberturas |
| 2 | Chunk RAG gerado `catalogo-especialidades` (`CATALOG_SPECIALTIES_SOURCE`) | Gerado | ✅ Sim — regenerado a cada `PATCH .../catalog/specialty/:id` (`knowledge.route.ts`) | Lista curta oficial, com negação explícita de entidades inactivas; garante presença no contexto do LLM independentemente de vencer a pesquisa vectorial |
| 3 | Chunk RAG gerado da tabela de preços | Gerado | ✅ Sim — regenerado a cada `PATCH .../price-table` | Preços oficiais em prosa/tabela |
| 4 | Docs narrativos `configs/<slug>/docs/*.md` | Manual | ❌ Não — só via `ingest-docs.ts` corrido manualmente | Conteúdo descritivo/educativo que enriquece as respostas do LLM |
| 5 | Seed estático `server/src/catalogs/<slug>.catalog.ts` | Seed write-once | ❌ Não — só lido no seed inicial (`seed-operational-catalog.ts`) | Defaults ao criar o catálogo operacional de um tenant pela primeira vez |
| 6 | `docs/<TENANT>-CATALOGO-DADOS.md` | Doc humano (onboarding) | N/A — nunca ingerido, não é RAG runtime | Template para o cliente fornecer dados reais antes da implementação |
| 🛡️ | `catalog-guard.ts` (runtime) | Código | ✅ Sim — consulta a BD em cada pedido de chat | Filtra em memória, antes do prompt, qualquer chunk das fontes 2–4 que mencione (pelo nome) uma entidade actualmente inactiva |

### Regra de fronteira (obrigatória)

**As fontes 1–3 são as únicas autoritativas para factos operacionais** (preço, disponibilidade,
activo/inactivo, cobertura de seguro). **A fonte 4 (docs narrativos) nunca deve conter esses
factos** — apenas descrição/educação. Isto já é a prática actual; este ADR torna-a explícita
para que uma futura edição de doc narrativo não introduza um preço ou uma afirmação de
disponibilidade que possa divergir do catálogo.

A fonte 4 não precisa de sincronização manual com o catálogo porque a Camada 🛡️
(`catalog-guard.ts`) neutraliza, em cada pedido, qualquer menção a uma entidade inactiva — a
existência de texto obsoleto em repouso na BD é uma questão de higiene de dados, não de
segurança funcional, desde que a fronteira acima seja respeitada.

### Correcção de risco real (seed script)

`upsertOperationalCatalog()` faz `updateOne({tenantSlug}, {$set: catalog}, {upsert: true})` —
substitui o documento inteiro. Reexecutar `seed-operational-catalog.ts` contra um tenant que já
tem catálogo em produção reverteria silenciosamente qualquer toggle feito ao vivo pelo Admin.
Corrigido: o script agora recusa correr contra um tenant com catálogo existente, a menos que
`--force` seja passado explicitamente (`npm run seed:catalog -- <slug> --force`).

---

## Rationale

**Por que não colapsar tudo numa única fonte?**
A fonte 1 (BD) não é directamente pesquisável por similaridade vectorial da mesma forma que os
documentos RAG, e um documento curto (lista de nomes) tende a perder na pesquisa por
similaridade contra um documento narrativo mais rico em texto — foi exactamente essa a causa
raiz do bug original (RAG starvation, especialidade desactivada continuava a ser confirmada
pelo chat). A fonte 2 resolve isto ao ser sempre injectada no contexto (`findPublishedChunksBySource`),
não dependendo de vencer a pesquisa.

**Por que manter docs narrativos manuais em vez de gerar tudo?**
Descrição rica (indicações clínicas, o que é o procedimento, etc.) não é um dado estruturado do
catálogo — é conteúdo editorial. Gerar isto automaticamente a partir de campos estruturados
produziria texto pobre. Manter como conteúdo manual, protegido em runtime pela Camada 🛡️, é mais
simples e não exige sincronização perfeita.

**Por que não reescrever/apagar o chunk obsoleto em vez de confiar só na Camada 🛡️?**
`splitIntoChunks` (`server/src/core/chunker.ts`) divide por tamanho (1500 caracteres, overlap
150), não por cabeçalho — um único chunk normalmente contém texto de várias entidades vizinhas
no documento fonte (ex.: "Cirurgia Geral", "Cirurgia Plástica" e "Cirurgia Vascular" na mesma
zona de texto). Não há uma fronteira 1:1 fiável entre "uma entidade" e "um chunk armazenado" que
permita apagar/reescrever cirurgicamente sem risco de também remover conteúdo de entidades ainda
activas. Por isso a redacção acontece no texto já recuperado, em memória, por pedido — nunca por
mutação do documento armazenado.

---

## Alternatives Considered

**Alternativa A — Editar manualmente o doc narrativo sempre que uma entidade for
(des)activada**
Rejeitada: introduz uma dependência de acção manual exactamente do tipo que o motor pretende
evitar (falha silenciosa se o admin reactivar a entidade e ninguém repuser o texto; ver
histórico desta investigação, onde esta abordagem foi tentada e revertida no mesmo dia).

**Alternativa B — Apagar/reescrever cirurgicamente o chunk em repouso ao desactivar uma
entidade**
Rejeitada por agora: exigiria alinhar o chunking a fronteiras de entidade (ex.: por
cabeçalho `###`), uma mudança maior ao `chunker.ts` com impacto em todos os tenants. Pode ser
reconsiderada no futuro se a Camada 🛡️ se mostrar insuficiente.

**Alternativa C — Fazer o audit script simular a redacção da Camada 🛡️ antes de reportar
crítico**
Parcialmente aceite, implementada de forma mais simples do que uma simulação completa: o match
de substring usado por `findInactiveEntityLeaks()` já é idêntico ao usado pela Camada 🛡️
(`redactInactiveSpecialtyChunks`), pelo que simular a redacção seria redundante — qualquer
finding reportado já está, por construção, coberto pela Camada 🛡️ para os 3 tipos de entidade.
O que faltava era comunicação, não lógica: a mensagem e o relatório CLI foram reescritos para
deixar explícito que o finding é dívida de dados em repouso já mitigada em runtime (🔴→🟠),
não uma fuga activa ao LLM.

---

## Consequences

- **Positivo:** limites claros entre as 6 fontes reduzem o risco de dois lugares divergirem
  sobre o mesmo facto operacional.
- **Positivo:** a Camada 🛡️ já garante 0 fugas ao LLM independentemente de higiene de dados em
  repouso — não é necessário sincronizar manualmente docs narrativos.
- **Positivo:** `seed-operational-catalog.ts` deixou de poder sobrescrever silenciosamente
  toggles ao vivo.
- **Negativo:** chunks obsoletos podem persistir indefinidamente em repouso na BD (higiene de
  dados), o que faz um audit script ingénuo (baseado só em texto armazenado) reportar
  falsos-positivos "críticos" — ver Alternativa C.
- **Negativo:** a regra de fronteira (fonte 4 nunca contém factos operacionais) não é
  hoje verificada automaticamente — depende de revisão humana ao aprovar novos documentos RAG.

---

## Deployment

**Deployado e validado em produção em 2026-07-20**, mesmo dia da decisão:
- Build do servidor (`tsc` + `tsc-alias`) com 0 erros; suite completa (45 ficheiros / 758 testes)
  verde antes do build.
- Backup do `dist/` anterior no VPS (`dist.backup`) antes de sobrescrever.
- `catalog-guard.ts`, `catalog-consistency.ts`, `cmp.catalog.ts`, `catalog-seed.service.ts` e o
  `audit-catalog-consistency.ts` actualizado enviados via `scp` + `pm2 reload demo-engine`.
- Health check (`GET /api/health`) e `pm2 list` confirmaram processo online e estável.
- **Validação funcional ao vivo**: `POST /api/chat/cmp` (com token público `scope: public_chat`)
  perguntando directamente sobre Cirurgia Plástica devolveu: *"A cirurgia plástica não está
  disponível no Grupo Saúde Plus de momento..."* — confirma a Camada 🛡️ generalizada
  (`getInactiveCatalogEntityNames`, cobrindo unidades+especialidades+serviços) activa em
  produção, fechando a incerteza anterior sobre qual versão do guard estava no `dist/` ao vivo.

## Related

- `server/src/core/catalog-guard.ts` — Camada 🛡️ (redacção em runtime)
- `server/src/core/catalog-consistency.ts` — auditoria read-only de consistência
- `server/src/routes/knowledge.route.ts` — regeneração automática do chunk oficial ao (des)activar
- `server/scripts/seed-operational-catalog.ts` — seed write-once, agora protegido por `--force`
- `docs/adr/008-operational-catalog-guardrail.md` — guardrail operacional (factos, não RAG)
- `docs/ENGINE.md` — tabela de separação de responsabilidades e fontes de verdade
- `/memories/repo/demo-engine-roadmap.md` — histórico da investigação (2026-07-20)
