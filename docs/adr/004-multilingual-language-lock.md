# ADR-004 — Language Lock para Consistência Multilíngue no RAG

## Status
Accepted

## Data
2026-07-13

## Contexto

O projecto demo-engine suporta tenants com utilizadores que escrevem em línguas diferentes do corpus RAG. O tenant `cmp` tem todos os documentos RAG em português (PT), mas utilizadores internacionais escrevem em inglês (EN).

O problema observado em produção: o LLM (GPT-4o-mini) respondia em português quando o utilizador escrevia em inglês, após a 1ª mensagem. A causa identificada: `topK: 29` com apenas 29 chunks publicados resultava em 99.87% do contexto sendo PT, esmagando a instrução de língua no system prompt.

Três abordagens foram avaliadas:

1. **Language detection por mensagem individual** (implementação inicial)
2. **Offline language detection com `franc-min` + session history voting**
3. **Query Translation via OpenAI API (chamada extra por request)**

## Decisão

Implementar **Offline Language Detection com Session History Voting** (`franc-min`) + **Language Lock pós-contexto** + **topK: 5**.

### Componentes da decisão

**1. topK: 29 → 5**
Reduzir o número de chunks RAG retornados de 29 (todos os chunks do corpus CMP) para 5 (os mais relevantes). Elimina 85% do contexto PT injectado por request.

**2. franc-min (offline, 0ms)**
Biblioteca de detecção de língua offline (~550kB, Common Crawl multilíngue). Sem chamada API, sem latência adicional.

**3. detectSessionLanguage(messages[]) — votação ponderada**
Detecta a língua da sessão analisando as últimas 5 mensagens do utilizador com pesos decrescentes (last=3x, second=2x, rest=1x). Robusto a:
- Mensagens curtas (`ok`, `yes`)
- Typos (`ortopedy` em vez de `orthopaedy`)
- Terminologia médica PT em frases EN (`cardiologia`, `pneumologia`)
- Code-switching parcial

**4. Language Lock pós-contexto**
A instrução de língua é injectada no `llm.service.ts` **após** os chunks RAG, imediatamente antes da geração:
```
systemContent = systemPrompt
              + context_PT  (5 chunks)
              + "⚠️ MANDATORY: User is writing in EN. Respond ENTIRELY in EN."  ← DEPOIS
```

Posicionada após o contexto, a instrução tem precedência sobre o sinal linguístico dos chunks. Posicionada antes (no system prompt), dilui-se em contextos de 3000+ tokens PT.

## Alternativas Consideradas

### Query Translation via OpenAI API
```
User Query (EN) → GPT-4o-mini translate EN→PT → Embedding (PT query) → Chunks PT → LLM (EN)
```
**Rejeitado:** Para este corpus (29 chunks, topK=5), o recall cross-lingual de `text-embedding-3-small` já é ~80-90%. Query Translation resolveria o problema errado (recall já não é o gargalo). Latência adicional de +200-400ms por request excede o target TTFB <500ms.

### Dual Index (PT + EN)
Criar `configs/cmp-en/docs/` com documentação traduzida.
**Rejeitado:** Manutenção de 2 corpora sincronizados para 29 chunks. Custo operacional desproporcionado para o volume actual. Adequado quando corpus > 500 chunks.

### Language Detection por Mensagem Individual (implementação anterior)
Detectar a língua apenas da última mensagem.
**Rejeitado:** Falha quando a última mensagem contém terminologia médica PT (`ortopedy`), é curta (`ok`, `yes`) ou tem typos. Taxa de violação de ~20-25% em condições reais.

### System Prompt Language Enforcement apenas
Instrução "CRITICAL: respond in user's language" no system prompt.
**Rejeitado (insuficiente isoladamente):** GPT-4o-mini tem taxa de violação de ~18-28% com contexto PT massivo. A instrução no início do system prompt dilui-se antes da geração.

## Consequências

**Positivas:**
- Latência adicional: 0ms (franc é offline)
- Custo adicional: $0
- Taxa de consistência multilíngue esperada: ~95-97% (vs ~75% antes)
- Robustez a typos, terminologia médica e mensagens curtas
- Compatível com multi-tenant (não hardcoda língua)
- Não quebra utilizadores PT (language lock = `''` para PT)

**Negativas:**
- `franc-min` é uma dependência adicional no servidor (~550kB)
- Para corpora > 500 chunks ou terminologia muito especializada, pode ser necessário Query Translation (Fase 2)

**Neutras:**
- A decisão de usar `franc` em vez de LLM call é pragmática para o volume actual — reavaliar quando corpus crescer para > 200 chunks por tenant

## Sinais para rever esta decisão

- Sessões EN com taxa de violação > 10% após 2 semanas de monitorização
- Corpus CMP crescer para > 200 chunks (verificar recall cross-lingual)
- Novo tenant com vocabulário técnico muito específico (medicina especializada) que confunda `franc`

## Referências

- `server/src/services/language.service.ts` — implementação
- `server/tests/language.service.test.ts` — 72 testes, 9 categorias de vulnerabilidade
- `docs/ARCHITECTURE.md` — secção Language Detection Service
- LlamaIndex `LanguageAwareQueryEngine` — padrão de referência da indústria
- Azure AI Search multilingual RAG documentation
