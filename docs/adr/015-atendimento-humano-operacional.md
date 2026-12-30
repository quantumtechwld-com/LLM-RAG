# ADR-015 — Atendimento humano operacional

**Estado:** Etapas 0, 1/1b e 2/2b publicadas; Lote 1 (`06c6e17`), Lote A
(`5eeaedc`) e Lote B (`1f915a6`) concluídos localmente. O Lote C está
configurado localmente para homologação, mas a bateria com LLM real e o Lote D
(publicação/homologação final) continuam pendentes. O ADR não autoriza, por si
só, push ou deploy.

Este documento registra o contrato operacional do WhatsApp. Web Chat e Widget
permanecem fora das transições de atendimento humano deste ADR.

## Etapa 0 — WhatsApp por tenant

Cada tenant que recebe WhatsApp deve declarar `whatsapp.enabled: true` e uma
referência `whatsapp.fromEnv` no formato `TWILIO_<TENANT>_WHATSAPP_FROM`. O
valor da variável é E.164 (`+<dígitos>`); para comparações, o sistema
normaliza-o para `whatsapp:+E164`. Um tenant sem o bloco WhatsApp, ou com
`enabled: false`, permanece inativo nesse canal e não é afetado no Web Chat ou
Widget. Configurações legadas que tenham apenas `fromEnv` continuam ativas para
evitar uma quebra silenciosa durante a migração.

Antes de processar um webhook, o servidor verifica, nesta ordem de segurança:

1. `WHATSAPP_ENABLED` global está ativo.
2. O tenant existe, tem WhatsApp ativo e possui a variável de remetente válida.
3. Nenhum outro tenant ativo usa o mesmo remetente.
4. O campo Twilio `To` existe, é E.164 válido e corresponde ao remetente do
   tenant da URL.

Falhas são rejeitadas antes do claim de idempotência, criação/alteração de
sessão, LLM, ferramentas ou resposta ao paciente. O log contém apenas
`tenantSlug`, `reasonCode` e `messageSid`; nunca inclui `From`, `To`, corpo,
nome, OTP ou tokens.

## Etapa 1 — Atendimento humano básico no WhatsApp

O estado da conversa é `bot`, `waiting_human` ou `human_active`. Um pedido
explícito de pessoa no WhatsApp faz uma transição atómica para
`waiting_human`, envia uma confirmação imediata e tenta um único alerta por
email via Resend. A baixa confiança apenas alerta e mantém o bot ativo. O
Web Chat não usa estas transições.

O painel consulta conversas a cada 8 segundos, pausa quando a aba está oculta,
usa rascunho por conversa e exige `idempotencyKey` para mensagens humanas.
Mensagens livres são bloqueadas depois da janela WhatsApp de 24 horas e falhas
de Twilio ficam visíveis como `deliveryStatus: failed`. A expiração do SLA
volta a conversa para `bot` e é auditada. O horário comercial, quando
configurado, usa exclusivamente o timezone IANA do tenant.

### Pendências de aceite antes do piloto

As etapas implementadas não constituem, por si só, homologação para utentes
reais. Antes do piloto devem existir, por tenant:

- contacto de fallback, horário de atendimento com timezone IANA e feriados;
- expressões e resposta determinística para emergência, avaliada antes do LLM;
- textos aprovados para pedido, espera, fora de horário e encerramento;
- destinatário operacional do alerta por email;
- homologação em telefone real, teste com recepção e regressão de Web Chat,
  Widget e WhatsApp;
- E2E com a stack real, além dos testes estruturais, e validação de segurança,
  acessibilidade e restauração.

O Web Chat e o Widget permanecem fora das transições de handoff desta etapa,
mas devem ser explicitamente testados para confirmar que não sofrem regressão.
O escalonamento legado do Web Chat continua dependente de
`agent.escalationPhone` até a definição de um contrato comum em ADR posterior.

### Lotes de fechamento técnico do piloto

- **Lote 1 (`06c6e17`):** mantém `waiting_human` responsivo e fecha os caminhos
  básicos de entrega do handoff.
- **Lote A (`5eeaedc`):** limpa rascunhos obsoletos ao iniciar nova marcação,
  impede disponibilidade sem serviço resolvido quando há múltiplos serviços,
  elimina a mensagem de proposta sem tentativa real e persiste o nome informado
  no WhatsApp sem pedir telefone/OTP nesse canal.
- **Lote B:** adiciona emergência determinística antes do LLM, proteção contra
  envio do bot após takeover humano, fronteira de entrega também para os
  caminhos WhatsApp antecipados e validação de contexto de serviço no WhatsApp.
- **Lote C (configuração local):** explicita a política de handoff da cmp
  (fallback institucional, horário IANA Europe/Lisbon, feriados, SLA,
  encerramento, emergência 112 e alertas por email desativados), mantém o
  atendimento humano explicitamente ativado no tenant de homologação e
  protege consultas existentes no WhatsApp com data de nascimento normalizada
  (`YYYY-MM-DD`), validade de 30 minutos e máximo de três tentativas. A
  bateria versionada de 40 casos está registrada em
  `docs/adr-015-lote-c-baseline.md`; a execução com LLM real permanece
  **NÃO EXECUTADA** até a homologação autorizada.

O escopo congelado do piloto não inclui presença/heartbeat/capacidade, coleção
separada de tickets, templates pagos fora da janela de 24 horas, handoff no Web
Chat/Widget ou teste formal de carga. Esses itens ficam no **Backlog Pós-Piloto**.

### Backlog Pós-Piloto

1. Presença, heartbeat e capacidade/distribuição de atendentes.
2. Coleção separada de tickets de atendimento humano.
3. Templates pagos para mensagens fora da janela de 24 horas.
4. Máquina de handoff comum ao Web Chat, Widget e WhatsApp.
5. Teste formal de carga e dimensionamento.

## Etapa 2 — Confiabilidade do webhook inbound e entrega do bot no WhatsApp

### Escopo e limites

Esta etapa cobre exclusivamente o canal WhatsApp. O objetivo é eliminar o
processamento volátil após o ACK da Twilio e tornar a entrega das respostas do
bot observável e recuperável, sem reexecutar o LLM ou as ferramentas durante um
retry de envio.

Ficam fora desta etapa: Web Chat, Widget, Redis, filas externas, novos serviços
na VPS, alterações em `configs/`, `.env`, `sites/` ou nos processos PM2.

### Fluxo e estados do job inbound

1. As validações da Etapa 0 continuam ocorrendo antes de criar job, sessão,
   chamada ao LLM ou ferramenta.
2. Depois das validações, o webhook persiste atomicamente no MongoDB um job
   inbound idempotente por `tenantSlug + messageSid`, incluindo texto e os
   metadados necessários de mídia/áudio. Só depois responde HTTP 200 à Twilio.
3. Um worker leve em processo recebe um wake-up imediato para reduzir a
   latência e também pesquisa jobs recuperáveis por lease. O lease tem TTL,
   evita processamento sobreposto e permite retomada após crash ou restart.
4. O processamento é dividido em duas fases:
   - **agente:** executa LLM/ferramentas uma vez e persiste a resposta de saída
     com `deliveryStatus: pending` e uma chave de idempotência ligada ao
     `messageSid`;
   - **transporte:** envia a resposta pela Twilio e atualiza para `sent` com
     SID externo, ou `failed`/`delivery_unknown` com código técnico sanitizado.
     Retries limitados só podem ocorrer em erros transitórios seguros; timeout
     ambíguo não gera reenvio silencioso.
5. O job possui limite de tentativas. Ao esgotá-lo, termina em `dead_letter`
   ou em `failed` terminal, com auditoria sem PII e sem nova execução do agente.

Os estados mínimos do job são `pending`, `processing`, `sent`, `failed`,
`delivery_unknown` e `dead_letter`. A sessão de atendimento humano continua
usando separadamente `bot`, `waiting_human` e `human_active`.

### Operação, memória e privacidade

- O worker não cria polling quando `WHATSAPP_ENABLED=false`, processa lotes
  pequenos e não permite duas execuções sobre o mesmo job.
- `SIGTERM` e `SIGINT` iniciam shutdown gracioso: não são aceitos novos claims,
  o job em processamento tem o lease preservado para recuperação e o processo
  encerra após liberar recursos.
- Qualquer índice novo deve ficar na coleção própria de jobs inbound e ser
  documentado; não se adicionam índices obrigatórios a documentos legados de
  sessões.
- O payload bruto temporário é removido por TTL ou limpeza após conclusão ou
  dead-letter. Logs e auditoria nunca contêm telefone, nome, corpo, OTP,
  conteúdo de áudio, tokens ou resposta clínica.

### Critérios de aceite

1. Uma entrega Twilio repetida com o mesmo `tenantSlug + messageSid` produz um
   único job, uma única execução do LLM/ferramentas e uma única resposta lógica.
2. O ACK só ocorre depois da persistência durável do job; falha nessa gravação
   retorna erro controlado e não inicia processamento.
3. Um crash depois do ACK permite que outro worker recupere o job após expirar
   o lease, sem duplicar a execução do agente.
4. Um retry de transporte não chama novamente o LLM nem as ferramentas.
5. Respostas normais do bot têm `pending` antes do envio e só chegam a `sent`
   após confirmação da Twilio; falha terminal, timeout ambíguo e dead-letter
   ficam visíveis no estado técnico correto.
6. Erros transitórios têm retry limitado; erro definitivo, janela fechada ou
   WhatsApp desativado não gera reenvio livre nem loop infinito.
7. O worker permanece inativo quando o WhatsApp global está desativado, encerra
   corretamente em SIGTERM/SIGINT e não altera Web Chat ou Widget.
8. O TTL/expurgo remove o payload temporário sem remover o recibo de
   idempotência ou a auditoria técnica necessária.

### Estratégia de testes

Devem existir testes unitários e de integração para: persistência pré-ACK;
duplicidade do webhook; metadados de mídia/áudio; claim e expiração de lease;
retomada após crash; wake-up imediato; retry transitório; erro terminal;
timeout para `delivery_unknown`; limite e dead-letter; não reexecução do LLM;
shutdown gracioso; worker inativo com WhatsApp desligado; TTL/expurgo sem PII;
isolamento por tenant; e regressão dos fluxos Web Chat/Widget.

O teste de recuperação deve simular a queda entre o ACK e o envio, reiniciar o
worker e verificar uma única resposta lógica. Os testes devem confirmar também
que um timeout ambíguo não dispara duplicação automática.

### Rollback

Antes do deploy, fazer backup do release, `.env`, configuração do tenant e da
coleção de jobs. O rollback restaura o release anterior e reinicia somente o
serviço da aplicação. Antes de desligar a nova implementação, executar o
drain em `dry-run`; qualquer job em `processing` deve ser deixado recuperar por
lease ou ser encerrado de forma auditável, nunca apagado às cegas. O rollback
só é concluído após health check, zero claims ativos indevidos e confirmação de
que não existem conversas silenciosas em `waiting_human` ou `human_active`.

## Runbook de alteração de configuração

1. Fazer backup prévio de `/home/deploy/demo-engine/.env` e
   `/home/deploy/demo-engine/configs/<tenant>/config.json`, preservando o modo
   `600` do `.env`.
2. Validar o JSON e confirmar que cada remetente é único entre tenants ativos.
3. Aplicar somente a alteração aprovada no config do tenant e validar novamente.
4. Reiniciar obrigatoriamente `demo-engine.service` após alterar configuração,
   pois a configuração é cacheada pelo processo.
5. Confirmar `/api/health` e um webhook de teste com `To` correto. Em caso de
   falha, restaurar os backups e reiniciar o mesmo serviço.

Este runbook não autoriza execução na VPS; qualquer deploy exige autorização
separada e o procedimento de backup/rollback vigente.

## Rollback drenado

Antes de desligar a flag ou voltar ao release anterior, executar em modo
somente leitura:

```bash
NODE_ENV=production node server/dist/server/src/scripts/drain-whatsapp-handoffs.js
```

O resultado deve ser revisado. Somente com autorização explícita aplicar:

```bash
NODE_ENV=production node server/dist/server/src/scripts/drain-whatsapp-handoffs.js --apply
```

O procedimento altera apenas sessões WhatsApp em `waiting_human` ou
`human_active`, grava auditoria e só termina quando a consulta seguinte
confirmar zero sessões nesses estados. Não envia texto livre fora da janela de
24 horas.
