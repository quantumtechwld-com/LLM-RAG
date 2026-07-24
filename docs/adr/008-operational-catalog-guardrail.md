# ADR-008 — Catálogo Operacional Multi-Profissional e Guardrail Contextual

**Date:** 2026-07-17  
**Status:** Accepted

---

## Context

O tenant `cmp` (Grupo Saúde Plus) opera com um catálogo real de 41 especialidades médicas, cada uma com múltiplos profissionais e múltiplas unidades clínicas. A cobertura original do catálogo era incompleta (12 profissionais, 57 ofertas), o que gerava respostas inconsistentes para especialidades não mapeadas.

Simultaneamente, o guardrail operacional (`operational-catalog.service.ts`) tinha um comportamento binário: ou resolvia os 4 campos (unidade + especialidade + profissional + serviço) e retornava `confirmed`, ou devolvia um fallback genérico para o utilizador sem qualquer contexto útil. Isso prejudicava a UX para perguntas legítimas como "que médicos têm em Cardiologia?".

O serviço também não normalizava sinónimos coloquiais ("cardiologista", "pediatra"), ignorando mensagens que não usavam a terminologia exacta do catálogo.

---

## Decision

### 1. Expansão do catálogo `cmp`

Expandir `server/src/catalogs/cmp.catalog.ts` para cobrir a totalidade das 41 especialidades, resultando em:

- **41 profissionais** (um representativo por especialidade, com nome e título)
- **171 ofertas activas** (cobertura completa de todas as combinações unidade × especialidade × profissional activas)

O MongoDB foi re-seedado com estes dados. A cobertura é agora 41/41 especialidades.

### 2. Guardrail com contexto parcial

Quando uma especialidade é encontrada no catálogo e tem profissionais activos, mas a combinação unidade + serviço não está completamente especificada, o guardrail retorna `confirmed` com contexto parcial em vez de `not-operational`. Este contexto inclui: preço de referência, lista de profissionais activos, e unidades disponíveis.

Isto permite ao LLM responder "Temos consultas de Cardiologia nas unidades X e Y com o Dr. Z, a partir de €65" em vez de um fallback vazio.

### 3. Classificação actualizada do guardrail

| Situação | Comportamento anterior | Comportamento novo |
|---|---|---|
| 4 campos resolvidos | `confirmed` (contexto completo) | `confirmed` (contexto completo) — sem alteração |
| Especialidade com profissionais, sem unit/service | fallback genérico | `confirmed` (contexto parcial) |
| Especialidade sem profissionais activos | fallback genérico | `not-operational` (passa ao RAG) |
| Nenhum critério resolve | fallback genérico directo | `not-operational` (passa ao RAG) |

### 4. `isReferencedWithAliases` activado

O resolver passou a normalizar sinónimos coloquiais antes de pesquisar no catálogo:
- "cardiologista" → "Cardiologia"
- "pediatra" → "Pediatria"
- "oftalmologista" → "Oftalmologia"
- (e outros mapeamentos configurados no catálogo)

### 5. `normalizeCatalogText` corrigido

A função de normalização passou a substituir en dash (–) e em dash (—) por espaço, corrigindo falhas de resolução em nomes de unidades que continham travessão tipográfico (ex: "Unidade A — Lisboa").

---

## Rationale

**Por que contexto parcial em vez de fallback?**  
O guardrail foi desenhado para evitar que o LLM invente fatos operacionais. Mas quando a especialidade existe no catálogo com profissionais reais, o guardrail tem dados verdadeiros para partilhar — preços, nomes, unidades. Retornar `not-operational` nesses casos desperdiça informação canónica e força o utilizador a um segundo turno de conversa.

**Por que expandir o catálogo agora?**  
O catálogo incompleto significava que 29 das 41 especialidades passavam pelo RAG sem qualquer ancoragem canónica. Com o catálogo completo, o LLM tem contexto fiável para qualquer especialidade do grupo e o guardrail pode distinguir "especialidade sem profissionais" de "mensagem completamente fora do catálogo".

**Por que normalizar sinónimos?**  
O utilizador diz "pediatra", o catálogo regista "Pediatria". Sem normalização, o guardrail classifica como `not-operational` e o LLM responde do RAG sem dados do catálogo. Com `isReferencedWithAliases`, a mensagem é correctamente mapeada para a entrada canónica.

---

## Alternatives Considered

**Alternativa A — Expandir via RAG apenas**  
Ingerir os dados dos 41 profissionais como documentos RAG. Rejeitada: RAG é probabilístico e não garante exactidão em fatos operacionais (preços, disponibilidade). O catálogo é a fonte de verdade para esses dados.

**Alternativa B — Manter fallback e pedir mais contexto ao utilizador**  
O LLM pedia "qual unidade prefere?" antes de responder. Rejeitada: degrada a UX para perguntas de descoberta legítimas ("que especialidades têm?") e aumenta a latência percebida.

**Alternativa C — Resolver ambiguidade com segunda chamada LLM**  
Fazer uma chamada LLM adicional para desambiguar quando o contexto é parcial. Rejeitada: aumenta latência e custo sem garantia de melhoria — o contexto parcial já é suficiente para o LLM responder com precisão.

---

## Consequences

- **Positivo:** Respostas a perguntas sobre especialidades são sempre ancoradas em dados canónicos reais.
- **Positivo:** UX melhorada — utilizadores recebem informação útil (preços, profissionais, unidades) mesmo sem especificar todos os critérios.
- **Positivo:** O guardrail nunca mais retorna um fallback genérico para mensagens que mencionam uma especialidade real do catálogo.
- **Positivo:** Sinónimos coloquiais passam a resolver correctamente.
- **Negativo:** O catálogo em `cmp.catalog.ts` precisa de ser mantido em sincronia com dados reais — alterações no quadro clínico requerem re-seed do MongoDB.
- **Negativo:** O contexto parcial pode ser ligeiramente menos preciso do que o contexto completo; o LLM pode recomendar unidades que não têm vaga imediata. O overlay de scheduling já instrui o LLM a confirmar disponibilidade via `listar_opcoes_agenda`.

---

## Related

- `server/src/catalogs/cmp.catalog.ts` — fonte de dados do catálogo cmp
- `server/src/services/operational-catalog.service.ts` — guardrail + resolver
- `docs/STABILIZATION-GAPS.md` — comportamentos estabilizados do catálogo
- `docs/ENGINE.md` — contrato do engine (separação catálogo / RAG)
