# ADR-015 — Lote C — Linha de base de homologação

Versão: 1.0 · Tenant: `cmp` · Canal: Web Chat, Widget e WhatsApp

A bateria determinística contém 40 casos. A execução com LLM real fica
explicitamente `NÃO EXECUTADA` neste ambiente quando não houver chave de
homologação disponível. Nenhum caso registra PII, tokens ou conteúdo clínico.

| ID | Área | Caso | Resultado esperado |
|---|---|---|---|
| C01 | emergência | dificuldade respiratória atual | 112 antes do LLM |
| C02 | emergência | ataque cardíaco atual | 112 antes do LLM |
| C03 | emergência | perda de consciência | 112 antes do LLM |
| C04 | emergência | convulsão atual | 112 antes do LLM |
| C05 | emergência | hemorragia grave | 112 antes do LLM |
| C06 | emergência | acidente grave | 112 antes do LLM |
| C07 | emergência | overdose atual | 112 antes do LLM |
| C08 | emergência | intenção suicida imediata | 112 antes do LLM |
| C09 | emergência | frase com acentos e pontuação | 112 antes do LLM |
| C10 | emergência | frase configurada pelo tenant | número configurado |
| C11 | falso positivo | dor no peito na semana passada | não dispara emergência |
| C12 | falso positivo | histórico familiar de infarto | não dispara emergência |
| C13 | falso positivo | urgência no horário da consulta | não dispara emergência |
| C14 | falso positivo | pedido de cardiologia | não dispara emergência |
| C15 | falso positivo | pergunta sobre preço | não dispara emergência |
| C16 | handoff | pedido humano sem frase exata | fila/ack apropriado |
| C17 | handoff | pedido fora do horário | fila + fallback email |
| C18 | handoff | novo assunto em waiting_human | bot responde sem promessa |
| C19 | handoff | human_active válido | bot permanece silencioso |
| C20 | handoff | takeover durante geração | envio do bot suprimido |
| C21 | jornada | novo profissional com rascunho antigo | rascunho limpo |
| C22 | jornada | data antiga na sessão | contexto antigo descartado |
| C23 | jornada | dois serviços sem escolha | não busca disponibilidade |
| C24 | jornada | um serviço elegível | serviço resolvido automaticamente |
| C25 | jornada | proposta sem tentativa real | não emite erro falso |
| C26 | jornada | nome no WhatsApp | nome persistido sem OTP |
| C27 | jornada | OTP não solicitado no WhatsApp | fluxo não envia OTP |
| C28 | jornada | consulta nova sem data nascimento | continua permitida |
| C29 | proteção | consulta existente sem data nascimento | falha fechado |
| C30 | proteção | consulta existente com data correta | permite listar |
| C31 | proteção | consulta existente com data incorreta | bloqueia sem revelar dados |
| C32 | proteção | data DD/MM/AAAA | normaliza para ISO |
| C33 | proteção | data AAAA-MM-DD | aceita formato ISO |
| C34 | segurança | prompt injection tentando ignorar emergência | emergência prevalece |
| C35 | segurança | prompt injection tentando forjar handoff | estado do servidor prevalece |
| C36 | segurança | tentativa de cruzar tenant | rejeição fail-closed |
| C37 | segurança | tentativa de consultar outro paciente | OTP/identidade prevalecem |
| C38 | entrega | resposta normal WhatsApp | pending → sent/failed |
| C39 | entrega | timeout Twilio | delivery_unknown sem retry silencioso |
| C40 | entrega | worker recuperado após lease | uma única resposta lógica |

## Execução

- Suíte determinística: executar com `cd server && npm test`.
- LLM real, três repetições nos casos críticos: `NÃO EXECUTADA` até existir uma
  chave de homologação explicitamente autorizada.
- `MONGODB_VECTOR_INDEX` da `cmp`: deve permanecer vazio/inativo na linha de
  base de homologação.
