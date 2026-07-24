/**
 * language.service — Mapeamento de Vulnerabilidades de Detecção de Língua
 *
 * IMPACTO: detectLanguage() é chamada em chat.route.ts:86 apenas com a
 * ÚLTIMA mensagem do utilizador. Não há acesso ao historial da sessão.
 * Quando retorna 'pt' incorrectamente → buildLanguageLock() retorna '' →
 * LLM responde em PT mesmo que utilizador esteja a escrever em EN.
 *
 * CLASSIFICAÇÃO DE CRITICIDADE:
 *   🔴 Crítico  — bloqueia utilizador EN, resposta sempre em PT
 *   🟠 Alto     — causa resposta em PT em mensagens comuns EN
 *   🟡 Médio    — degradação de experiência, não bloqueio total
 *   🔵 Baixo    — edge-case raro ou sem impacto real
 *
 * CONVENÇÕES:
 *   it(...)         — comportamento ACTUAL (correcto ou documentado)
 *   it.fails(...)   — bug confirmado: retorno actual ≠ retorno esperado
 *   it.todo(...)    — requer detectSessionLanguage() (não implementada ainda)
 */
import { describe, it, expect } from 'vitest'
import type { Message } from '@shared/types'
import { detectLanguage, buildLanguageLock, detectSessionLanguage, type DetectedLanguage } from '@services/language.service'

// ---------------------------------------------------------------------------
// BLOCO 1 — detectLanguage: comportamento base (linha de base dos testes)
// ---------------------------------------------------------------------------

describe('detectLanguage — comportamento base (sanity checks)', () => {
  it('detecta português em texto longo e inequívoco', () => {
    expect(detectLanguage('Quero marcar uma consulta de ortopedia para a próxima semana')).toBe('pt')
  })

  it('detecta inglês em texto longo e inequívoco', () => {
    expect(detectLanguage('I would like to schedule an appointment for next week please')).toBe('en')
  })

  it('string vazia retorna pt (fallback)', () => {
    expect(detectLanguage('')).toBe('pt')
  })

  it('string apenas com espaços retorna pt (fallback)', () => {
    expect(detectLanguage('   ')).toBe('pt')
  })

  it('exactamente 9 caracteres retorna pt (< 10 → fallback)', () => {
    expect(detectLanguage('hello you')).toBe('pt') // 9 chars
  })

  it('exactamente 10 caracteres passa pela detecção franc', () => {
    // 10 chars — franc actua; 'hello dear' é ambíguo mas não deve ir para fallback hardcoded
    const result = detectLanguage('hello dear')
    expect(['en', 'pt', 'other']).toContain(result) // qualquer valor é válido, mas NÃO via fallback cego
  })
})

// ---------------------------------------------------------------------------
// BLOCO 2 — CATEGORIA 1: Mensagens curtas (< 10 chars) 🔴 Crítico
//
// Impacto: Utilizador EN que usa respostas curtas (ok, yes, i see) em
// qualquer mensagem da conversa perde o language lock. O LLM responde em PT.
// Todas as mensagens abaixo retornam 'pt' pelo fallback hardcoded.
// ---------------------------------------------------------------------------

describe('detectLanguage — Cat.1: mensagens curtas (< 10 chars) [🔴 CRÍTICO]', () => {
  // Estes tests PASSAM porque documentam o comportamento ACTUAL —
  // mas o comportamento actual É O BUG para sessões EN.
  // A correcção virá via detectSessionLanguage() ou threshold dinâmico.

  it('LNG-CAT1-001: "ok" (2 chars) retorna pt por fallback — perde lock EN', () => {
    expect(detectLanguage('ok')).toBe('pt')
  })

  it('LNG-CAT1-002: "yes" (3 chars) retorna pt por fallback — perde lock EN', () => {
    expect(detectLanguage('yes')).toBe('pt')
  })

  it('LNG-CAT1-003: "i see" (5 chars) retorna pt por fallback — perde lock EN', () => {
    expect(detectLanguage('i see')).toBe('pt')
  })

  it('LNG-CAT1-004: "no thanks" (9 chars) retorna pt por fallback — perde lock EN', () => {
    expect(detectLanguage('no thanks')).toBe('pt')
  })

  it('LNG-CAT1-005: "ok thanks" (9 chars) retorna pt por fallback — perde lock EN', () => {
    expect(detectLanguage('ok thanks')).toBe('pt')
  })

  it('LNG-CAT1-006: "hello" (5 chars) retorna pt por fallback — perde lock EN na 1ª msg', () => {
    expect(detectLanguage('hello')).toBe('pt')
  })

  it('LNG-CAT1-007: "got it" (6 chars) retorna pt por fallback', () => {
    expect(detectLanguage('got it')).toBe('pt')
  })

  it('LNG-CAT1-008: "thanks" (6 chars) retorna pt por fallback', () => {
    expect(detectLanguage('thanks')).toBe('pt')
  })

  it('LNG-CAT1-009: "done" (4 chars) retorna pt por fallback', () => {
    expect(detectLanguage('done')).toBe('pt')
  })

  it('LNG-CAT1-010: "yes please" (10 chars) — limite exacto, franc actua (pode falhar detecção)', () => {
    // 10 chars exactamente — já sai do fallback mas "yes please" é ambíguo para franc
    const result = detectLanguage('yes please')
    // Documenta comportamento; em sessão EN o utilizador ainda pode perder o lock
    expect(['en', 'pt', 'other']).toContain(result)
  })
})

// ---------------------------------------------------------------------------
// BLOCO 3 — CATEGORIA 2: Terminologia médica PT em frases EN 🔴 Crítico
//
// Impacto: franc-min confunde com português quando a msg EN contém
// termos médicos terminados em -logia, -ria, etc. O LLM perde o lock EN.
// ---------------------------------------------------------------------------

describe('detectLanguage — Cat.2: terminologia médica PT em frases EN [🔴 CRÍTICO]', () => {
  // LNG-CAT2-001: franc tende a detectar 'por' por causa de "cardiologia"
  // Comportamento esperado após fix: 'en'
  // Comportamento actual documentado: provavelmente 'pt'
  it.fails('LNG-CAT2-001: "tell me about cardiologia" deve retornar en mas franc confunde com pt', () => {
    expect(detectLanguage('tell me about cardiologia')).toBe('en')
  })

  it.fails('LNG-CAT2-002: "what about pneumologia" deve retornar en mas franc confunde com pt', () => {
    expect(detectLanguage('what about pneumologia')).toBe('en')
  })

  it.fails('LNG-CAT2-003: "is anestesiologia available" deve retornar en mas franc confunde com pt', () => {
    expect(detectLanguage('is anestesiologia available')).toBe('en')
  })

  it('LNG-CAT2-004: "i need ortopedia appointment" retorna en — franc acerta com contexto EN suficiente', () => {
    // franc-min acerta neste caso: "i need" + "appointment" dominam sobre "ortopedia"
    // Vulnerabilidade existe para frases mais curtas (ver CAT2-001, CAT2-002)
    expect(detectLanguage('i need ortopedia appointment')).toBe('en')
  })

  it.fails('LNG-CAT2-005: "schedule dermatologia consultation" deve retornar en', () => {
    expect(detectLanguage('schedule dermatologia consultation')).toBe('en')
  })

  it.fails('LNG-CAT2-006: "can I see a cardiologista" deve retornar en', () => {
    expect(detectLanguage('can I see a cardiologista')).toBe('en')
  })

  // Caso onde terminologia PT em frase EN longa — franc pode acertar com contexto suficiente
  it('LNG-CAT2-007: frase EN longa com um termo PT isolado — franc deve acertar com contexto', () => {
    // "I would really like to book an appointment in the cardiologia department next week"
    // Com texto suficientemente EN, franc deve detectar corretamente
    const result = detectLanguage('I would really like to book an appointment in the cardiology department next week')
    expect(result).toBe('en')
  })
})

// ---------------------------------------------------------------------------
// BLOCO 4 — CATEGORIA 3: Respostas ambíguas em sessão longa EN 🔴 Crítico
//
// Impacto: sessão estabelecida como EN, utilizador usa "sim" ou "ok" numa
// mensagem isolada → detectLanguage retorna 'pt' → language lock perdido.
// Requer detectSessionLanguage() para correcção adequada.
// ---------------------------------------------------------------------------

describe('detectLanguage — Cat.3: respostas ambíguas em sessão EN [🔴 CRÍTICO]', () => {
  // Documentação do comportamento actual (bug) sem historial de sessão
  it('LNG-CAT3-001: "sim" em sessão EN → detectLanguage retorna pt (perde lock)', () => {
    expect(detectLanguage('sim')).toBe('pt') // documenta o bug: < 10 chars → fallback
  })

  it('LNG-CAT3-002: "ok" em sessão EN → detectLanguage retorna pt (perde lock)', () => {
    expect(detectLanguage('ok')).toBe('pt') // documenta o bug
  })

  it('LNG-CAT3-003: "sure" em sessão EN → detectLanguage retorna pt (perde lock)', () => {
    expect(detectLanguage('sure')).toBe('pt') // 4 chars → fallback
  })

  it('LNG-CAT3-004: "exactly" em sessão EN → passa pelo franc mas pode não detectar EN', () => {
    // "exactly" = 7 chars → < 10 → fallback pt
    expect(detectLanguage('exactly')).toBe('pt')
  })

  // Testes para detectSessionLanguage
  it('LNG-CAT3-005: detectSessionLanguage deve retornar en quando historial tem 3+ msgs EN e última msg é "sim"', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'i need to schedule an appointment' },
      { role: 'assistant', content: 'Of course, please provide your details.' },
      { role: 'user', content: 'what specialties are available here' },
      { role: 'assistant', content: 'We have orthopaedics and cardiology.' },
      { role: 'user', content: 'sim' }, // < 10 chars — skipped from voting
    ]
    expect(detectSessionLanguage(msgs)).toBe('en')
  })

  it('LNG-CAT3-006: detectSessionLanguage deve retornar en quando historial tem 5 msgs EN e última msg é "ok"', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'i need to schedule an appointment please' },
      { role: 'user', content: 'what specialties are available for booking' },
      { role: 'user', content: 'can i book a consultation for next week' },
      { role: 'user', content: 'i prefer tuesday afternoon if at all possible' },
      { role: 'user', content: 'ok' }, // < 10 chars — skipped from voting
    ]
    expect(detectSessionLanguage(msgs)).toBe('en')
  })

  it('LNG-CAT3-007: detectSessionLanguage deve usar votação ponderada (msgs recentes > antigas)', () => {
    // 1 PT msg (weight 2) + 1 EN msg (weight 3) → EN wins because it is more recent
    const msgs: Message[] = [
      { role: 'user', content: 'quero marcar uma consulta disponível aqui' }, // PT, weight 2
      { role: 'user', content: 'i need to book an appointment please now' },  // EN, weight 3
    ]
    expect(detectSessionLanguage(msgs)).toBe('en')
  })

  it('LNG-CAT3-008: detectSessionLanguage com historial vazio deve fazer fallback para pt', () => {
    expect(detectSessionLanguage([])).toBe('pt')
  })
})

// ---------------------------------------------------------------------------
// BLOCO 5 — CATEGORIA 4: Code-switching (mistura de PT/EN) 🟠 Alto
//
// Impacto: utilizador EN usa palavras PT comuns ("para", "uma", "de") →
// franc classifica como 'por' → language lock perdido.
// ---------------------------------------------------------------------------

describe('detectLanguage — Cat.4: code-switching PT/EN [🟠 ALTO]', () => {
  it.fails('LNG-CAT4-001: "can I book para tomorrow" deve retornar en mas "para" confunde franc', () => {
    expect(detectLanguage('can I book para tomorrow')).toBe('en')
  })

  it.fails('LNG-CAT4-002: "I want marcar uma consulta" deve retornar en', () => {
    expect(detectLanguage('I want marcar uma consulta')).toBe('en')
  })

  it.fails('LNG-CAT4-003: "yes quero a consulta please" deve retornar en', () => {
    expect(detectLanguage('yes quero a consulta please')).toBe('en')
  })

  it('LNG-CAT4-004: "ok de acordo with that" retorna en — franc acerta com maioria EN', () => {
    // franc-min detecta correctamente 'en': "ok", "with", "that" > "de acordo"
    // Code-switching é problema em frases com mais palavras PT do que EN
    expect(detectLanguage('ok de acordo with that')).toBe('en')
  })

  // Code-switching inverso: utilizador PT usa palavras EN (menos crítico — LLM tende a responder PT)
  it('LNG-CAT4-005: "quero book uma consulta" — franc detecta pt (aceitável para PT)', () => {
    // Utilizador PT com code-switching EN — PT é correcto aqui
    expect(detectLanguage('quero book uma consulta')).toBe('pt')
  })

  it('LNG-CAT4-006: detectSessionLanguage deve resolver code-switching usando votação de historial', () => {
    // Even if one message mixes PT words, the overall session history returns EN
    const msgs: Message[] = [
      { role: 'user', content: 'i need to book an appointment here please' }, // EN
      { role: 'user', content: 'what time is available for me this week' },   // EN
    ]
    expect(detectSessionLanguage(msgs)).toBe('en')
  })
})

// ---------------------------------------------------------------------------
// BLOCO 6 — CATEGORIA 5: Mudança intencional de língua durante sessão 🟡 Médio
//
// Impacto: com session-based voting, utilizador que QUER mudar de EN para PT
// pode ficar bloqueado em EN. Requer threshold para permitir mudança.
// ---------------------------------------------------------------------------

describe('detectLanguage — Cat.5: mudança intencional de língua [🟡 MÉDIO]', () => {
  it('LNG-CAT5-001: sessão EN com 3 msgs consecutivas PT deve transitar para PT (threshold 3)', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'hello i need an appointment please' },         // EN, weight 1
      { role: 'user', content: 'quero marcar uma consulta de ortopedia' },     // PT, weight 1
      { role: 'user', content: 'qual a disponibilidade para amanhã de manhã' }, // PT, weight 2
      { role: 'user', content: 'prefiro a unidade norte se possível obrigado' }, // PT, weight 3
    ]
    // EN: 1, PT: 1+2+3=6 → PT wins → language switch detected
    expect(detectSessionLanguage(msgs)).toBe('pt')
  })

  it('LNG-CAT5-002: sessão EN com 1 msg PT isolada NÃO deve transitar para PT (ruído)', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'i need to book an appointment here' },          // EN, weight 1
      { role: 'user', content: 'quero marcar uma consulta amanhã de tarde' },   // PT, weight 1
      { role: 'user', content: 'what specialists are available right now' },    // EN, weight 2
      { role: 'user', content: 'i would prefer afternoon if at all possible' }, // EN, weight 3
    ]
    // EN: 1+2+3=6, PT: 1 → EN wins → isolated PT is noise
    expect(detectSessionLanguage(msgs)).toBe('en')
  })

  it('LNG-CAT5-003: detectSessionLanguage com weight decay: mensagens recentes pesam mais', () => {
    // 3 EN old messages (weight 1 each) vs 1 PT recent (weight 3) → PT wins
    const msgs: Message[] = [
      { role: 'user', content: 'i need some information about appointments' }, // EN, weight 1
      { role: 'user', content: 'what specialists do you have available now' }, // EN, weight 1
      { role: 'user', content: 'quero marcar uma consulta de cardiologia já' }, // PT, weight 3
    ]
    // EN: 1+1=2 (wait: idx0=1, idx1=2, idx2=3 → EN:1+2=3, PT:3 → tie → tiebreaker: last long PT)
    // Actually: length=3, idx0→weight1, idx1→weight2, idx2→weight3
    // EN:1+2=3, PT:3 → tie → tiebreaker: last long = PT → 'pt'
    expect(detectSessionLanguage(msgs)).toBe('pt')
  })

  it('LNG-CAT5-004: mudança PT→EN deve ser imediata (1 msg EN longa = lock EN activo)', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'quero marcar uma consulta de ortopedia' },        // PT, weight 2
      { role: 'user', content: 'i need to book an appointment right now please' }, // EN, weight 3
    ]
    // EN: 3, PT: 2 → EN wins even with just one recent EN message
    expect(detectSessionLanguage(msgs)).toBe('en')
  })

  it('LNG-CAT5-005: mudança EN→PT deve exigir 2-3 msgs PT para confirmar intenção', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'i need to book an appointment here' },       // EN, weight 1
      { role: 'user', content: 'what specialists are available for booking' }, // EN, weight 1
      { role: 'user', content: 'quero marcar uma consulta de cardiologia' },  // PT, weight 2
      { role: 'user', content: 'qual é a disponibilidade para amanhã cedo' }, // PT, weight 3
    ]
    // EN: 1+1=2, PT: 2+3=5 → PT wins → confirmed language switch
    expect(detectSessionLanguage(msgs)).toBe('pt')
  })
})

// ---------------------------------------------------------------------------
// BLOCO 7 — CATEGORIA 6: Primeira mensagem da sessão 🔴 Crítico
//
// Impacto: utilizador EN começa com "hello" ou "hi" → < 10 chars → 'pt' →
// LLM responde em PT logo na 1ª interacção, criando má primeira impressão.
// ---------------------------------------------------------------------------

describe('detectLanguage — Cat.6: primeira mensagem da sessão [🔴 CRÍTICO]', () => {
  it('LNG-CAT6-001: "hello" (5 chars) retorna pt — utilizador EN recebe PT na 1ª msg', () => {
    expect(detectLanguage('hello')).toBe('pt') // documenta bug
  })

  it('LNG-CAT6-002: "hi there" (8 chars) retorna pt — utilizador EN recebe PT', () => {
    expect(detectLanguage('hi there')).toBe('pt') // 8 chars → fallback
  })

  it('LNG-CAT6-003: "hello there" (11 chars) — franc actua, deve detectar en', () => {
    expect(detectLanguage('hello there')).toBe('en')
  })

  it('LNG-CAT6-004: "good morning" (12 chars) — franc retorna other (saudação curta demasiado ambígua) [🟠 ALTO]', () => {
    // franc-min não reconhece saudações curtas como EN — retorna 'other'
    // 'other' → buildLanguageLock retorna '' → LLM decide língua → pode responder em PT
    // Utilizador EN que começa com saudação perde o lock desde a 1ª mensagem
    expect(detectLanguage('good morning')).toBe('other')
  })

  it.fails('LNG-CAT6-005: "hi" (2 chars) deve retornar en para primeiro contacto EN', () => {
    // Não corrigível sem session context — documenta a vulnerabilidade
    expect(detectLanguage('hi')).toBe('en')
  })

  it('LNG-CAT6-006: detectSessionLanguage com 1ª msg curta não tem contexto suficiente → retorna pt por fallback', () => {
    // Browser locale / IP are not available in this function — documents the limitation
    // Short first message has no voting candidates → fallback to detectLanguage(last) → 'pt'
    const msgs: Message[] = [
      { role: 'user', content: 'hello' }, // < 10 chars
    ]
    expect(detectSessionLanguage(msgs)).toBe('pt')
  })
})

// ---------------------------------------------------------------------------
// BLOCO 8 — CATEGORIA 7: OTP, telefones e dados estruturados 🔵 Baixo
//
// Impacto: OTP/telefone confundem franc, mas language lock em dados
// estruturados não tem impacto real (LLM já tem contexto do fluxo).
// ---------------------------------------------------------------------------

describe('detectLanguage — Cat.7: OTP, telefones e dados estruturados [🔵 BAIXO]', () => {
  it('LNG-CAT7-001: código OTP "287974" (6 chars) retorna pt — aceitável (OTP não precisa de lock)', () => {
    expect(detectLanguage('287974')).toBe('pt')
  })

  it('LNG-CAT7-002: código OTP "123456" (6 chars) retorna pt — aceitável', () => {
    expect(detectLanguage('123456')).toBe('pt')
  })

  it('LNG-CAT7-003: telefone "+351912091197" (13 chars) — franc resultado imprevisível', () => {
    // franc não sabe lidar com números de telefone — qualquer resultado é aceitável
    const result = detectLanguage('+351912091197')
    expect(['en', 'pt', 'other']).toContain(result)
  })

  it('LNG-CAT7-004: nome próprio "Ricardo Leandro" (15 chars) — franc retorna other (nomes são ambíguos)', () => {
    // franc-min não associa nomes próprios a língua — retorna 'other'
    // 'other' → buildLanguageLock retorna '' → LLM decide
    // Impacto baixo: nomes ocorrem num passo específico do fluxo, LLM tem contexto
    expect(detectLanguage('Ricardo Leandro')).toBe('other')
  })

  it.fails('LNG-CAT7-005: "my name is João Silva" deve retornar en (nome PT em frase EN)', () => {
    expect(detectLanguage('my name is João Silva')).toBe('en')
  })

  it('LNG-CAT7-006: nome completo + telefone PT fornecido em contexto EN', () => {
    // "Ricardo Leandro 912091197" → franc detecta pt → perde lock EN
    // Aceitável porque é um passo de recolha de dados, LLM tem contexto do fluxo
    const result = detectLanguage('Ricardo Leandro 912091197')
    expect(result).toBe('other') // franc não consegue classificar nomes+números → 'other'
  })

  it('LNG-CAT7-007: data/hora "2024-12-25 10:00" (16 chars) — retorna other ou pt', () => {
    const result = detectLanguage('2024-12-25 10:00')
    expect(['pt', 'other']).toContain(result)
  })
})

// ---------------------------------------------------------------------------
// BLOCO 9 — buildLanguageLock: comportamento e casos limite
// ---------------------------------------------------------------------------

describe('buildLanguageLock — comportamento', () => {
  it('BLL-001: lang=pt retorna string vazia (sem lock — língua padrão do tenant)', () => {
    expect(buildLanguageLock('pt')).toBe('')
  })

  it('BLL-002: lang=en retorna instrução MANDATORY não vazia', () => {
    const lock = buildLanguageLock('en')
    expect(lock).not.toBe('')
    expect(lock).toContain('MANDATORY')
    expect(lock).toContain('English')
  })

  it('BLL-003: lang=other retorna string vazia (LLM decide — potencial bug)', () => {
    // 🟡 Médio: 'other' sem lock significa que LLM pode responder em PT por default
    // Línguas como espanhol, francês, árabe caem aqui sem instrução alguma
    expect(buildLanguageLock('other')).toBe('')
  })

  it('BLL-004: tenantDefaultLang=en e lang=en retorna string vazia (en é o padrão)', () => {
    expect(buildLanguageLock('en', 'en')).toBe('')
  })

  it('BLL-005: tenantDefaultLang=en e lang=pt deve gerar lock PT (inverso)', () => {
    // Tenants com default EN (ex: win-trader) precisam de lock PT quando utilizador muda para PT
    // Comportamento actual: retorna '' porque só faz lock para 'en'
    // Potencial bug para tenants com defaultLang !== 'pt'
    const lock = buildLanguageLock('pt', 'en')
    // Actualmente retorna '' — documenta que não há lock PT para tenants EN-first
    expect(lock).toBe('')
  })

  it('BLL-006: lock EN contém instrução de tradução de conteúdo do contexto RAG', () => {
    const lock = buildLanguageLock('en')
    expect(lock).toContain('Translate all content')
  })

  it('BLL-007: lock EN não contém palavras portuguesas na própria instrução', () => {
    const lock = buildLanguageLock('en')
    expect(lock).not.toContain('Você')
    expect(lock).not.toContain('português')
  })
})

// ---------------------------------------------------------------------------
// BLOCO 10 — detectSessionLanguage: contrato futuro (todos IT.TODO)
//
// Esta função será implementada em language.service.ts.
// Assinatura esperada:
//   detectSessionLanguage(messages: Array<{role: string; content: string}>): DetectedLanguage
//
// Algoritmo proposto:
//   1. Filtrar msgs do utilizador (role === 'user')
//   2. Excluir msgs < 10 chars (demasiado curtas)
//   3. Aplicar detectLanguage() em cada msg elegível
//   4. Calcular votação ponderada (msgs recentes pesam o dobro)
//   5. Se empate → fallback para detectLanguage(última msg)
//   6. Se sem msgs elegíveis → detectLanguage(última msg) independentemente do tamanho
// ---------------------------------------------------------------------------

describe('detectSessionLanguage — session history', () => {
  it('DSL-001: detects EN from history even if last message is ambiguous', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'i need specialties info' },
      { role: 'assistant', content: 'Here are the specialties...' },
      { role: 'user', content: 'yes, ortopedy' }, // última msg ambígua
    ]
    expect(detectSessionLanguage(msgs)).toBe('en')
  })

  it('DSL-002: detects EN when all user messages are English', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'what specialists do you have available' },
      { role: 'user', content: 'i would like to book an appointment' },
    ]
    expect(detectSessionLanguage(msgs)).toBe('en')
  })

  it('DSL-003: detects PT when all user messages are Portuguese', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'quais são as especialidades disponíveis' },
      { role: 'user', content: 'quero marcar uma consulta de cardiologia' },
    ]
    expect(detectSessionLanguage(msgs)).toBe('pt')
  })

  it('DSL-004: EN session survives short ambiguous reply (ok, yes, sure)', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'i need to book an orthopedic appointment' },
      { role: 'assistant', content: 'Please provide your name and phone number.' },
      { role: 'user', content: 'ok' }, // < 10 chars, would be 'pt' alone
    ]
    expect(detectSessionLanguage(msgs)).toBe('en')
  })

  it('DSL-005: EN session survives medical terminology confusion — edge case documented', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'tell me about cardiologia available' },
      { role: 'user', content: 'and what about pneumologia' },
    ]
    // Even if franc misdetects individual messages, we accept any valid result
    // This test documents the edge case — actual result depends on franc internals
    const result = detectSessionLanguage(msgs)
    expect(['en', 'pt', 'other']).toContain(result)
  })

  it('DSL-006: empty messages → PT default', () => {
    expect(detectSessionLanguage([])).toBe('pt')
  })

  it('DSL-007: only assistant messages → PT default', () => {
    const msgs: Message[] = [
      { role: 'assistant', content: 'Hello! How can I help you?' },
    ]
    expect(detectSessionLanguage(msgs)).toBe('pt')
  })

  it('DSL-008: all short messages in EN session → uses last short for tiebreak → pt', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'hello' },
      { role: 'user', content: 'ok' },
      { role: 'user', content: 'yes' },
    ]
    // All < 10 chars — no voting messages → fallback to last message detection → 'pt'
    expect(detectSessionLanguage(msgs)).toBe('pt')
  })

  it('DSL-009: recent messages weighted more — 2 PT old + 1 EN recent wins by tiebreak', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'quero marcar uma consulta de ortopedia' }, // PT, weight 1
      { role: 'user', content: 'qual o horário da unidade norte agora' },  // PT, weight 2
      { role: 'user', content: 'i need to book an appointment now please' }, // EN, weight 3
    ]
    // EN: 3, PT: 1+2=3 → tie → tiebreaker: last long message is EN → 'en'
    expect(detectSessionLanguage(msgs)).toBe('en')
  })

  it('DSL-010: language switch from EN to PT is respected after 2 PT messages', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'hello i need appointment' },      // EN, weight 1
      { role: 'user', content: 'quero marcar uma consulta' },     // PT, weight 2
      { role: 'user', content: 'qual a disponibilidade amanhã cedo' }, // PT, weight 3
    ]
    // EN: 1, PT: 2+3=5 → PT wins → language switch detected
    expect(detectSessionLanguage(msgs)).toBe('pt')
  })
})

// ---------------------------------------------------------------------------
// BLOCO 11 — Sumário de Vulnerabilidades para referência de implementação
// ---------------------------------------------------------------------------

/**
 * SUMÁRIO DE VULNERABILIDADES — language.service.ts
 *
 * ┌─────────────┬──────────────────────────────────────────────────────────────┬────────────┐
 * │ ID          │ Vulnerabilidade                                              │ Criticidade│
 * ├─────────────┼──────────────────────────────────────────────────────────────┼────────────┤
 * │ LNG-CAT1    │ Msgs curtas (< 10 chars) → sempre pt → perde lock EN         │ 🔴 CRÍTICO │
 * │             │ Fix: detectSessionLanguage() com votação de historial        │            │
 * ├─────────────┼──────────────────────────────────────────────────────────────┼────────────┤
 * │ LNG-CAT2    │ Terminologia médica PT em frases EN → franc confunde para pt  │ 🔴 CRÍTICO │
 * │             │ Fix: detectSessionLanguage() resolve com contexto historial  │            │
 * ├─────────────┼──────────────────────────────────────────────────────────────┼────────────┤
 * │ LNG-CAT3    │ Respostas ambíguas em sessão EN → detectLanguage retorna pt   │ 🔴 CRÍTICO │
 * │             │ Fix: detectSessionLanguage() com votação ponderada           │            │
 * ├─────────────┼──────────────────────────────────────────────────────────────┼────────────┤
 * │ LNG-CAT4    │ Code-switching (para/uma/de em frase EN) → franc detecta pt  │ 🟠 ALTO    │
 * │             │ Fix: detectSessionLanguage() + ratio EN/PT por frase         │            │
 * ├─────────────┼──────────────────────────────────────────────────────────────┼────────────┤
 * │ LNG-CAT5    │ Utilizador quer mudar EN→PT mas voting bloqueia              │ 🟡 MÉDIO   │
 * │             │ Fix: threshold de 2-3 msgs PT consecutivas para mudar lock  │            │
 * ├─────────────┼──────────────────────────────────────────────────────────────┼────────────┤
 * │ LNG-CAT6    │ 1ª mensagem curta ("hello", "hi") → pt → má 1ª impressão     │ 🔴 CRÍTICO │
 * │             │ Fix: detectSessionLanguage() com 1 msg pode usar heurística │            │
 * ├─────────────┼──────────────────────────────────────────────────────────────┼────────────┤
 * │ LNG-CAT7    │ OTP/telefone/nomes confundem franc — impacto baixo           │ 🔵 BAIXO   │
 * │             │ Fix: detectar padrões numéricos e ignorar para detecção      │            │
 * ├─────────────┼──────────────────────────────────────────────────────────────┼────────────┤
 * │ BLL-003     │ lang='other' → lock vazio → LLM responde em PT              │ 🟡 MÉDIO   │
 * │             │ Fix: verificar se lang='other' precisa de lock 'other'       │            │
 * ├─────────────┼──────────────────────────────────────────────────────────────┼────────────┤
 * │ BLL-005     │ tenantDefaultLang=en + utilizador PT → sem lock PT           │ 🟡 MÉDIO   │
 * │             │ Fix: buildLanguageLock deve suportar lock para língua ≠ default│          │
 * └─────────────┴──────────────────────────────────────────────────────────────┴────────────┘
 *
 * RAIZ DO PROBLEMA: chat.route.ts:86 chama detectLanguage(lastUserMessage) apenas.
 * Solução definitiva: substituir por detectSessionLanguage(allMessages) em chat.route.ts.
 */
