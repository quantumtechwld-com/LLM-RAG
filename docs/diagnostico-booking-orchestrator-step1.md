# Diagnóstico da marcação — Etapa 1 do booking-orchestrator

Status: diagnóstico somente leitura. Nenhuma alteração de código de produção,
VPS ou banco foi realizada.

## Base e escopo

- Branch: `diag/booking-orchestrator-step1`
- Base solicitada: `8f6a040`
- Base efetivamente inspecionada: `64a8a872dfb0419a5be412b5fc577cbd0f3544b8`
- Diferença entre as bases: ajuste isolado de reconexão/revogação do Google
  Calendar.
- `master` não foi alterada.
- Artefatos não rastreados preexistentes foram preservados.
- Release VPS conhecido: `64a8a87`; o valor `8f6a040` não deve ser tratado como
  release ativo sem nova confirmação operacional.
- `RELEASE_SHA` confirmado por leitura na VPS:
  `64a8a872dfb0419a5be412b5fc577cbd0f3544b8`.
- `WHATSAPP_ENABLED` confirmado por leitura na VPS: `true`.

## 1. Caminhos de entrada

### Texto Web Chat/Widget

`chat.route.ts` recebe a mensagem, carrega o journey e escolhe entre
interceptações determinísticas, `routeMessage`/`streamChat` e chamadas de
`agenda.tool.ts`. A mesma rota também trata OTP, retomada, seleção textual,
proposta e pagamento.

### Clique de horário

`POST /options/select` em `chat.route.ts:940` chama
`handleScheduleOptionAction`. O caminho recarrega a disponibilidade, valida se o
horário ainda está na lista, grava `pendingTime` quando falta contexto e, quando
completo, chama `reservar_consulta`.

### OTP

O fluxo de verificação e retomada está em `chat.route.ts:1298-1367`. Ele promove
identidade, persiste dados resolvidos e tenta continuar a jornada.

### WhatsApp

`whatsapp.route.ts` persiste o inbound e acorda o worker. O processamento ocorre
em `whatsapp.service.ts:224`, que tem pré-processamento próprio, regras de
identidade, handoff, áudio, proposta e chamada de `routeMessage`/`streamChat`.

### Stripe

`payment.route.ts` cria checkout, recebe webhook e expõe estado. O chat consulta
o estado em `chat.route.ts:1397-1402`; `agenda.tool.ts` cria proposta/reserva
com `pending_payment` quando o tenant exige pagamento.

## 2. Matriz de evidência

Legenda: “PASSA” significa teste automatizado explícito; não significa
homologação ponta a ponta. “NÃO TESTADA” significa que não há prova suficiente.

| Cenário | Teste isolado | Rota real | Widget publicado |
|---|---|---|---|
| OTP em inglês/reenvio | PASSA — `agenda.tool.test.ts:1691-1729` | NÃO TESTADA nesta etapa | NÃO TESTADA |
| Troca de telefone durante OTP | PASSA — `agenda.tool.test.ts:1740` | NÃO TESTADA nesta etapa | NÃO TESTADA |
| WhatsApp pedindo telefone/OTP | PASSA parcialmente — `whatsapp.service.test.ts:378` | FALHA observada em conversa real anterior | NÃO TESTADA nesta etapa |
| Divergência de nome | PASSA — `agenda.tool.test.ts:1835-1859` | NÃO TESTADA ponta a ponta | NÃO TESTADA |
| Serviço selecionado por `"1"` | PASSA apenas em componentes isolados | FALHA observada no caso Ana Monteiro, com `MISSING_BOOKING_CONTEXT` repetido | NÃO TESTADA |
| Dois serviços exigem escolha | PASSA — `agenda.tool.test.ts` e `whatsapp.service.test.ts:352` | NÃO TESTADA completa | NÃO TESTADA |
| `15:00` por clique versus texto | Há testes separados | FALHA observada: os caminhos divergiram | NÃO TESTADA com stack real |
| `15:30` oferecido e recusado no clique | Há validação de horário | FALHA observada na conversa real | NÃO TESTADA |
| `amanhã às 15:00` preservado | PASSA — `chat.route.test.ts:690` | FALHA/sem prova no caso Ana | NÃO TESTADA |
| Card/contexto obsoleto | PASSA em limpeza — `chat.route.test.ts:975,1244` | NÃO TESTADA em rota real | NÃO TESTADA |
| Pagamento pendente/retorno Stripe | PASSA — `stripe.adapter.test.ts:257-335` | NÃO TESTADA recentemente | NÃO TESTADA |
| Caso completo Dra. Ana Monteiro | NÃO há reprodução equivalente completa | FALHA observada | NÃO TESTADA |
| `Consulta do Viajante` fantasma | NÃO TESTADA | Sem explicação comprovada | NÃO TESTADA |

## 3. Evidência do caso Dra. Ana Monteiro

Fatos confirmados:

1. O catálogo resolveu a especialidade, profissional e unidade.
2. A lista exibida continha `10:00`, `11:30`, `14:00` e `15:30`.
3. `15:00` não fazia parte da lista exibida.
4. Houve chamadas de disponibilidade com `MISSING_BOOKING_CONTEXT`.
5. Depois houve chamadas `OK`, mas não houve evidência de `BookingProposal` ou
   `reservar_consulta` concluída.
6. A ausência de Google Calendar da Dra. Ana não explica sozinha o erro:
   `google-calendar-availability.service.ts:155-160` retorna `null` sem
   conexão, e `agenda.tool.ts:852-859` continua usando slots do catálogo.

Conclusão factual: o caso não chegou a uma proposta real.

Conclusão ainda não comprovada: não há evidência suficiente para escolher entre
snapshot de disponibilidade divergente, contexto parcial no clique ou uma
segunda validação de serviço. O log atual não registra a lista de horários, o
identificador da lista nem o journey completo no momento do clique.

## 4. Escritores e leitores do journey

O mapeamento mostra múltiplos donos:

- `session.repository.ts:177-235` reconstrói o estado.
- `session.repository.ts:321-380` grava campos genéricos e remove campos com
  `null`.
- `agenda.tool.ts:178-216` persiste estado durante chamadas de ferramenta.
- `chat.route.ts` grava e limpa `pending*`, `resolved*`, data, hora, OTP e
  proposta em vários ramos.
- `whatsapp.service.ts:344-394` faz limpeza e resolução própria antes do
  pipeline conversacional.
- `agent-router.ts:49-109` escolhe o caminho de LLM, sem ser o dono do estado.

Não há uma única função responsável por resolver contexto, validar slot e criar
`BookingProposal` para todos os canais.

## 5. Contrato proposto do orquestrador

### Entrada

```text
tenantSlug, sessionId, actorKey, channel, userAction,
journeySnapshot, scheduleOfferId opcional
```

O canal define a política de identidade: Web/Widget usam OTP; WhatsApp não deve
pedir telefone/OTP durante a marcação. Essa política é ortogonal a
`waiting_human`, `human_active`, emergência, fila durável e data de nascimento.

### Resultado

```text
status: CONTEXT_INCOMPLETE | AVAILABILITY_READY | PROPOSAL_CREATED |
        NEED_CONFIRMATION | BOOKED | PAYMENT_PENDING | REJECTED
code: código estável sem texto gerado pelo LLM
missing: campos ausentes
nextAction: pergunta ou ação determinística
scheduleOfferId: identificador imutável quando houver lista
```

Uma lista deve conter o contexto que a gerou, origem (`catalog` ou
`google_calendar`), data, profissional, especialidade, unidade, serviço e
horários. Um clique só pode ser aceito se a lista ainda for válida e o horário
continuar livre. A criação de proposta deve ocorrer nesta mesma camada.

### Regras invioláveis

- O LLM não escolhe IDs, não inventa especialidade/serviço e não cria reserva
  diretamente.
- Sem contexto completo, não consultar disponibilidade.
- Sem slot validado, não criar proposta.
- Sem `BookingProposal`, nunca pedir confirmação.
- Uma proposta e uma reserva devem ser idempotentes por sessão/ação.
- `waiting_human` e `human_active` não podem ser apagados pelo fluxo de
  marcação.
- Emergência deve ser resolvida antes do LLM.

## 6. Causas agrupadas

### Facto: estado distribuído

`chat.route.ts`, `whatsapp.service.ts` e `agenda.tool.ts` possuem regras próprias
de resolução e limpeza. Isso permite que um dado apareça resolvido num caminho e
ausente noutro.

### Facto: clique e texto não compartilham a mesma entrada

O clique usa `handleScheduleOptionAction`; texto passa por ramos de seleção e
LLM. Ambos podem chamar disponibilidade/reserva com snapshots diferentes.

### Facto: a proteção contra proposta inventada é tardia

`llm.service.ts:389-445` bloqueia texto sem proposta depois da geração, mas não
impede que a conversa entre num estado intermediário incorreto.

### Hipótese sem prova suficiente

A origem exata do `15:30` recusado e do loop da Dra. Ana não foi identificada.
O sistema não registra os dados necessários para distinguir as hipóteses.

## 7. Migração recomendada

1. Contrato e testes de reprodução.
2. Texto Web/Widget usando o orquestrador para contexto e disponibilidade.
3. `/options/select` usando o mesmo `scheduleOfferId` e a mesma validação.
4. OTP apenas como adaptador de identidade/retomada.
5. WhatsApp usando o mesmo orquestrador, mantendo suas regras de canal e ADR-015.
6. Stripe consumindo o estado da proposta, sem decidir contexto.
7. Remoção dos guardrails antigos apenas depois de cada etapa ter matriz verde.

Sessões antigas devem ser interpretadas pelo adaptador de compatibilidade e não
ter seus dados de identidade/handoff apagados. O rollback deve desligar o novo
orquestrador por tenant e retornar ao caminho anterior sem migrar ou destruir o
journey antigo.

## 8. Recomendação

Prosseguir com a Opção A: um orquestrador compartilhado, migração incremental e
remoção progressiva dos caminhos antigos. A Opção B — reescrita imediata — tem
maior risco para OTP, WhatsApp, Calendar, Stripe e sessões abertas.

Antes da Etapa 2, ainda é necessário executar as reproduções pelas rotas reais
com stack disponível. Nesta etapa não foi criado um servidor local com banco,
LLM, Calendar e Twilio simulados; portanto os casos marcados “rota real” ou
“Widget publicado” não devem ser considerados aprovados.

## 9. Reprodução pelas rotas Express

Arquivo: `server/tests/booking-orchestrator.step1.route-repro.test.ts`.
O teste usa `createApp`, Supertest, MongoDB em memória do setup Vitest, catálogo
sintético equivalente ao fluxo cmp e providers simulados. Não usa tokens reais,
LLM real, Twilio, Stripe ou Calendar externo.

| Caso | Resultado | Evidência |
|---|---|---|
| Ana Monteiro até proposta | FALHA REPRODUZIDA | A rota chama `buscar_disponibilidade` em `chat.route.ts:736-751` antes de verificar o serviço ausente em `chat.route.ts:803-807`; `reservar_consulta` não foi chamada. O teste falha na expectativa de proposta. |
| Serviço `"1"` | PASSA | A rota respondeu 200 e não chamou `buscar_disponibilidade` enquanto o serviço permanecia não resolvido. |
| `15:30` oferecido e clicado | PASSA | A rota chamou `buscar_disponibilidade` e depois `reservar_consulta`; resposta 200. |
| Clique versus texto | PASSA apenas no nível de transporte | As duas rotas responderam 200 e chegaram ao handler; o teste ainda não prova equivalência de proposta persistida. |
| Card obsoleto após troca de data | PASSA parcialmente | Não chamou `reservar_consulta` e respondeu `Esta lista de horários já não é válida...` com lista atualizada. A rejeição existe; a mensagem/nextAction ainda não está padronizada. |
| `amanhã às 15:00` preservado | PASSA | O journey manteve `resolvedDate=2027-01-04` e `resolvedTime=15:00` após o turno seguinte. |

Os dois casos classificados como falha são falhas de produto/contrato, não
falhas de infraestrutura do harness. O caso de paridade ainda precisa de uma
asserção adicional de igualdade de `BookingProposal` quando o orquestrador
existir; neste estágio a evidência é apenas que os dois endpoints foram
executados.

Execução do arquivo: `5 passed, 1 failed`. A falha é o caso Ana Monteiro acima;
os outros cinco testes passaram. O teste foi executado sem rede externa, com
MongoDB em memória e providers simulados.

## 10. Resultados estruturados obrigatórios do orquestrador

Além dos estados básicos, o contrato deve conter estes resultados:

| Código | Condição | `nextAction` determinística |
|---|---|---|
| `TIME_SLOT_UNAVAILABLE` | Horário ausente da lista, ocupado ou snapshot inválido | `show_current_availability`; informar que o horário não está disponível e devolver a lista atual, sem criar proposta |
| `PROPOSAL_EXPIRED` | Proposta fora do prazo ou invalidada | `ask_new_time`; limpar somente a proposta e pedir nova data/horário |
| `EXTERNAL_SERVICE_ERROR` | Calendar, catálogo, pagamento ou provider indisponível | `retry_same_action`; informar indisponibilidade temporária, não inventar vaga e não criar checkout/reserva duplicado |
| `HUMAN_HANDOFF` | Pedido humano elegível | `queue_human_or_fallback`; confirmar o pedido sem prometer prazo; fora do horário, mostrar `fallbackContact` |
| `HANDOFF_ESCALATE_AFTER_RETRIES` | Duas falhas consecutivas sem resolução | `offer_human_fallback`; oferecer contacto humano/fallback e encerrar o ciclo de tentativa, sem loop |

Todos devem devolver `code`, `reason`, `missing`, `nextAction` e, quando
aplicável, `scheduleOfferId`. Nenhum deles deve ser decidido pelo texto livre do
LLM.

## 11. Contrato completo do LLM

O LLM deve limitar-se a extrair intenção e dados livres em uma saída
estruturada, por exemplo:

```json
{
  "intent": "book|ask_availability|choose_option|confirm|cancel|human|other",
  "textFields": { "dateText": null, "timeText": null, "nameText": null },
  "optionValue": null,
  "confirmation": false,
  "confidence": 0
}
```

Validação, normalização e resolução são do servidor. O LLM deixa de ter acesso
direto a estas ferramentas de efeito ou de decisão de contexto:

- `buscar_disponibilidade`;
- `reservar_consulta`;
- `confirmar_proposta`;
- `cancelar_consulta`;
- qualquer ferramenta que escolha IDs de catálogo ou crie checkout.

O servidor gera deterministicamente:

- pergunta do campo em falta;
- lista e botões de serviço/unidade/profissional;
- lista de horários e mensagem de horário indisponível;
- resumo da `BookingProposal` e pedido de confirmação;
- estado de pagamento e checkout;
- proposta expirada;
- erro de provider;
- confirmação, recusa ou encaminhamento humano;
- emergência 112/192;
- mensagens OTP e regras de canal.

## 12. Plano de migração e rollback

### Etapa 1 — contexto e disponibilidade

Adicionar o orquestrador e migrar primeiro os ramos de texto em `chat.route.ts`.
Ao final, os ramos duplicados de resolução de IDs e consulta de disponibilidade
em `chat.route.ts` deixam de decidir negócio; permanecem apenas como adaptadores.
Rollback: flag por tenant para o caminho anterior, sem alterar sessões.

### Etapa 2 — clique

Migrar `handleScheduleOptionAction` em `chat.route.ts:664-940` para consumir
`scheduleOfferId` e o contexto assinado pelo orquestrador. Remover a validação
paralela de lista/slot quando a nova função estiver verde. Rollback: reativar o
adaptador antigo e invalidar apenas ofertas novas.

### Etapa 3 — OTP e retomada

Fazer a retomada de `chat.route.ts:1298-1367` chamar o mesmo resolvedor, sem
duplicar criação de proposta. Rollback: manter compatibilidade de leitura com
`resolved*`/`pending*` existentes.

### Etapa 4 — WhatsApp

Migrar `whatsapp.service.ts:224-755`, preservando fila durável, entrega,
emergência, `waiting_human`/`human_active` e data de nascimento. Remover apenas
os ramos de contexto/reserva duplicados após equivalência comprovada. Rollback:
flag de canal, sem pedir telefone/OTP nem apagar identidade ou handoff.

### Etapa 5 — Stripe

Fazer o retorno de `payment.route.ts` consumir somente a proposta/appointment
vinculada. Não mover webhook nem alterar estados financeiros. Rollback: manter
o adaptador de leitura anterior.

Nenhuma etapa deve apagar campos legados antes de existir leitura compatível para
sessões abertas.

## 13. Etapa 2A — implementação local

Implementação local realizada na branch `diag/booking-orchestrator-step1`, sem
push/deploy:

- `booking-orchestrator.service.ts` contém a resolução determinística e os
  resultados estruturados.
- `agent.bookingOrchestratorEnabled` é opt-in e permanece desligado quando
  ausente.
- `chat.route.ts` usa o núcleo opt-in antes de consultar disponibilidade tanto
  no clique como no caminho textual de seleção de horário.
- `llm.service.ts` não executa diretamente ferramentas de marcação quando a
  flag está ativa; argumentos canônicos continuam sendo fornecidos pelo
  servidor.
- `tenant.service.ts` e `shared/types.ts` validam a nova flag.
- Os estados e fluxos do ADR-015 não foram alterados.
- O fluxo atual não permite consultar disponibilidade apenas por especialidade:
  `agenda.tool.ts` exige `professionalId` para `buscar_disponibilidade`. A
  Etapa 2A preserva esse comportamento, pede o profissional e não chama a
  ferramenta enquanto ele faltar.
- O resultado de disponibilidade do caminho orquestrado registra horários,
  origem (`catalog`/`google_calendar`) e motivo técnico de rejeição sem PII.

Testes da Etapa 2A: `10/10` verdes no harness Express com MongoDB em memória e
providers simulados. A suíte completa posterior ficou em `1489/1489` servidor,
`120/120` cliente e `36/36` E2E estrutural. O Widget publicado não foi testado;
isso permanece requisito antes de remover o caminho legado.

## 14. Etapa 2B — oferta e proposta

A Etapa 2B usa uma oferta persistida por `scheduleOfferId`, válida por 10 minutos,
com o fuso IANA do tenant (`TenantConfig.timezone`). A proposta também permanece
válida por 10 minutos. A oferta é imutável; novas listas marcam a anterior como
`superseded`, e o TTL MongoDB da coleção `scheduleoffers` remove documentos
expirados após `expiresAt`.

Foi acrescentado o índice parcial único
`uniq_schedule_offer_time_proposal` em `appointmentproposals`, sobre
`{ tenantSlug, scheduleOfferTimeKey }`, onde a chave é
`professionalId:data:hora` (o `scheduleOfferId` continua associado à oferta).
Ele só se aplica a documentos que têm
`scheduleOfferTimeKey`, preservando propostas legadas. O índice deve ser criado
 apenas pelo mecanismo normal de índices da aplicação; não foi aplicado na VPS.

### 14.1 Contrato operacional e verificação pré-deploy

- A oferta expira em 10 minutos; a proposta também expira em 10 minutos. O
  contexto usa o fuso IANA do tenant (`TenantConfig.timezone`).
- A coleção `scheduleoffers` possui TTL em `expiresAt` com
  `expireAfterSeconds: 0`. A proposta mantém o TTL existente em `expiresAt`.
- O índice parcial exato é `{ key: { tenantSlug: 1, scheduleOfferTimeKey: 1 },
  unique: true, partialFilterExpression: { scheduleOfferTimeKey: { $exists: true } },
  name: "uniq_schedule_offer_time_proposal" }`.
- Consulta read-only para duplicatas antes de deploy:
  `db.appointmentproposals.aggregate([{ $match: { scheduleOfferTimeKey: { $exists: true } } }, { $group: { _id: { tenantSlug: "$tenantSlug", scheduleOfferTimeKey: "$scheduleOfferTimeKey" }, count: { $sum: 1 }, ids: { $push: "$proposalId" } } }, { $match: { count: { $gt: 1 } } }])`.
- `server/src/db.ts` não define `autoIndex`; a criação automática depende do
  padrão/configuração do Mongoose no ambiente. O índice não foi aplicado nem
  verificado na VPS nesta etapa.
- Sem `patientName`, o clique preserva a oferta ativa, grava o
  `scheduleOfferId` na jornada e pergunta somente o nome.
- Erro externo na revalidação retorna `EXTERNAL_SERVICE_ERROR`, sem proposta e
  sem marcar o horário como ocupado. Slot ocupado retorna
  `TIME_SLOT_UNAVAILABLE` e uma nova lista. O contador de falhas é reiniciado
  pelo helper quando já existe efeito final; a persistência do contador ainda
  não está integrada a todos os caminhos.
- O parser aceita `15:30`, `15h30`, `às 15h30`, `1500` e `15h`. Horários
  ambíguos, inválidos ou fora da oferta são rejeitados sem proposta.
