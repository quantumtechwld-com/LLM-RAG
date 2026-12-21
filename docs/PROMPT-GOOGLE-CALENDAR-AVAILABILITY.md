# Prompt final — disponibilidade bidirecional Google Calendar

## Contexto e limites

Implementar disponibilidade integrada com Google Calendar no `demo-engine`, sem alterar PIX, WhatsApp, SMS, Stripe fora do fluxo necessário, RAG, Nginx, firewall, PM2 dos outros sites ou produção.

Base: `master` limpa em `e80c34e`.

Não fazer push nem deploy. Não expor segredos, tokens, `.env` ou dados reais de pacientes nos logs/testes.

## Objetivo

Manter o fluxo local intacto para profissionais sem Calendar e, para profissionais habilitados, remover da oferta os intervalos `busy` do Google, sem confirmar marcações que não existam simultaneamente no MongoDB e no Calendar.

Regra de negócio:

- vários profissionais da mesma clínica podem atender no mesmo horário;
- cada profissional só pode ter uma consulta por horário;
- uma conta Google não pode ser partilhada por dois profissionais diferentes do mesmo tenant;
- o mesmo profissional pode usar a mesma conta Google em tenants/clínicas diferentes, porque pode trabalhar em várias clínicas.

## Fase 0 — inspeção obrigatória

Antes de editar:

1. Confirmar as rotas atuais de proposta, pagamento, webhook, cancelamento e reagendamento.
2. Confirmar os estados e campos atuais de `Appointment`, `Payment` e `calendarSync`.
3. Confirmar a contagem real dos testes existentes antes da alteração.
4. Procurar duplicados de `tenantSlug + googleSub` e conexões sem `googleSub`; não criar o índice até resolver a política desses dados.
5. Confirmar que a produção atual tem uma única instância; cache em memória só é aceitável como otimização, nunca como fonte de verdade.

Se algum pressuposto divergir do código, parar e reportar antes de editar.

## 1 — Timezone IANA

Usar sempre o timezone IANA do tenant (`Europe/Lisbon`, `America/Sao_Paulo`, etc.):

- `calcular_data` deve calcular hoje, amanhã e dias da semana no fuso do tenant;
- `timeMin`/`timeMax` do Google devem ser RFC3339 com o offset real e DST correto;
- slots, comparação de intervalos e eventos com hora devem usar o mesmo fuso;
- nunca usar UTC, `process.env.TZ` ou o fuso do VPS como fallback silencioso;
- tenant sem timezone IANA válido deve bloquear disponibilidade e confirmação com erro explícito;
- não permitir alterar o timezone de um tenant sem decisão de reconciliação dos eventos existentes;
- preservar `date`, `time` e `slotId` já gravados; não migrar consultas antigas automaticamente;
- usar `calendarSync.timezone` quando existir para interpretar eventos antigos.

Eventos de dia inteiro devem ser testados quando o timezone da conta Google for diferente do timezone do tenant; alertar o Admin sobre possível deslocamento de dia.

## 2 — OAuth e modelo de conexão

Adicionar o escopo mínimo:

```text
https://www.googleapis.com/auth/calendar.events.freebusy
```

Manter a criação/atualização de eventos existente. Guardar e verificar os escopos realmente concedidos em `connection.scopes`.

Antes de criar o índice:

- localizar duplicados por `tenantSlug + googleSub`;
- resolver/desativar duplicados de forma segura;
- tratar conexões legadas sem `googleSub`;
- criar índice único parcial em `tenantSlug + googleSub` apenas para conexões ativas com `googleSub` válido; o índice é por tenant e não global, permitindo o mesmo profissional em várias clínicas;
- considerar conexões legadas sem `status` conforme a regra atual de compatibilidade.

Uma ligação de Google deve pertencer a um único profissional dentro do tenant. Se a conta já estiver ligada a outro profissional no mesmo tenant, rejeitar a ligação. A mesma conta pode estar ligada ao mesmo profissional em tenants diferentes.

Expor no Admin:

- `connected`;
- `missing_freebusy_scope`;
- `reconnection_required`;
- `calendar_unavailable`.

Adicionar uma flag por profissional, default `false`, para ativar a disponibilidade Google somente depois do teste real e da reconexão, por exemplo `availabilityGoogleEnabled`.

## 3 — Escopo de leitura do Calendar

Neste ciclo usar somente `freeBusy.query`. Não usar `events.list`, para não ler eventos pessoais do profissional nem depender de um token OAuth real durante o desenvolvimento.

No reagendamento, o intervalo do próprio evento antigo não deve causar conflito artificial. Como `freeBusy` não identifica qual evento originou cada intervalo, não é seguro simplesmente descontar todo o intervalo antigo: um evento externo menor e contido nele poderia ficar oculto.

Regra segura deste ciclo:

- consultar `freeBusy` sem cache;
- não permitir reagendamento para um slot que se sobreponha ao intervalo atual;
- para reagendar para outro slot sem sobreposição, usar os intervalos `busy` normalmente;
- não registrar qualquer corpo de resposta do Google.

Se no futuro for necessário permitir reagendamento dentro do intervalo atual, será preciso aprovar um mecanismo de leitura de eventos ou um calendário operacional separado.

## 4 — Disponibilidade e fail-closed

### Sem Calendar habilitado

Preservar exatamente o comportamento atual:

- grelha operacional;
- ausências;
- consultas `active` e `pending_payment` no MongoDB;
- índice único por `tenantSlug + slotId`.

### Com Calendar habilitado e saudável

Em `buscar_disponibilidade`:

1. gerar slots locais;
2. remover ausências;
3. remover consultas internas ocupadas;
4. chamar `freeBusy.query` para `primary`;
5. remover slots que sobreponham `[busy.start, busy.end)`;
6. retornar somente horários restantes.

Se o horário solicitado estiver ocupado por um evento Google, não criar proposta, hold, pagamento ou consulta. Retornar indisponibilidade de horário sem revelar detalhes do evento e apresentar os horários livres restantes da data. Se não restar nenhum, oferecer datas/profissionais alternativos, lista de espera ou contacto humano.

Usar cache de 20 segundos somente na listagem, por `(tenantSlug, professionalId, date)`. Nunca usar cache na confirmação.

### Erro ou escopo inválido

Se houver token revogado, erro HTTP, timeout, resposta inválida ou `missing_freebusy_scope`:

- não fazer fallback para a agenda local;
- não oferecer horários desse profissional;
- informar indisponibilidade temporária/reconexão necessária;
- sugerir outro profissional, data, lista de espera ou contacto humano;
- sinalizar o Admin.

Se todos os profissionais falharem, manter fail-closed e oferecer contacto humano/lista de espera.

## 5 — Escrita síncrona e idempotência

Criar `eventId` determinístico válido no padrão Google `^[a-v0-9]{5,1024}$`, sem underscore, hífen ou maiúsculas. Exemplo: prefixo fixo `demo` + ObjectId hexadecimal.

Toda chamada síncrona ao Google deve ter timeout de aproximadamente 5 segundos.

Em HTTP `409`:

- consultar o evento pelo ID;
- aceitar somente se for o evento correto e compatível;
- se estiver `cancelled`, não aceitar como sucesso;
- se estiver incompatível, falhar e alertar;
- qualquer novo ID de tentativa também deve ser determinístico e persistido antes do `insert`.

Criar lease atómico com TTL para impedir corrida com o worker:

- lease ativo: worker não processa;
- lease expirado: worker pode recuperar;
- processo interrompido: worker retoma após o TTL;
- tentativas esgotadas: `retry/failed` e alerta no Admin.

## 6 — Confirmação sem pagamento obrigatório

Para profissional com Calendar habilitado:

1. consultar `freeBusy` sem cache;
2. criar consulta local `active` com o índice único;
3. criar evento Google síncrono, opaco, com o builder atual de título/descrição;
4. se falhar, cancelar a consulta, invalidar cache e retornar indisponibilidade;
5. só depois enviar SMS, persistir efeitos secundários e confirmar ao paciente.

Para profissional sem Calendar, preservar o fluxo atual.

## 7 — Pagamento obrigatório

No momento da reserva, congelar a decisão de pagamento em um snapshot persistido. Não reler `payment.mandatory` atual para decidir o destino de uma consulta existente.

Para `pending_payment` novo:

1. consultar `freeBusy` sem cache;
2. criar consulta local `pending_payment`;
3. criar imediatamente hold Google opaco, sem PII, com timeout de 5 segundos;
4. só depois criar o checkout Stripe;
5. se Stripe falhar, remover hold com retry se necessário, cancelar consulta e invalidar cache;
6. quando pagar, marcar `active` e atualizar o mesmo evento com os dados finais;
7. erro temporário Google depois do pagamento nunca cancela a consulta paga: manter `active`, retry e alerta.

Para `pending_payment` antigos sem snapshot:

- se houver Payment associado em `pending`, tratar como pagamento pendente;
- se não houver Payment, tratar como órfão conforme a regra existente, remover hold se existir e auditar;
- pagamento tardio nunca reativa automaticamente.

## 8 — Expiração e webhook tardio

Na expiração, cancelamento ou falha:

- cancelar o pagamento/consulta local;
- remover o hold Google imediatamente;
- se a remoção falhar, enfileirar retry e alertar o Admin;
- invalidar o cache também em erro, timeout e rollback.

Webhook tardio após expiração:

- alerta imediato ao Admin;
- nunca reativar automaticamente;
- nunca criar evento automaticamente;
- registrar o evento para reconciliação administrativa;
- não criar job, cron, rota, tela ou reembolso automático neste ciclo;
- o reembolso, quando necessário, é feito manualmente no painel do Stripe;
- não ativar PIX; apenas testar reembolso PIX se esse método já existir no sistema.

Cobrir reembolso PIX somente se PIX já existir no sistema; não ativar PIX.

## 9 — Cancelamento e reagendamento

### Cancelamento

- cancelar no MongoDB;
- remover o evento Google imediatamente;
- se falhar, manter consulta cancelada, retry e alerta;
- invalidar cache em todos os caminhos.

### Reagendamento

1. validar novo slot no MongoDB;
2. consultar `freeBusy` sem cache;
3. rejeitar qualquer novo slot que se sobreponha ao intervalo atual;
4. usar `[início, fim)` para sobreposição;
5. atualizar o evento Google existente de forma síncrona;
6. atualizar MongoDB somente depois do Google;
7. se MongoDB falhar, restaurar o evento antigo;
8. se o rollback falhar, preservar o horário antigo como referência, alertar o Admin e criar retry;
9. invalidar cache da data antiga e da nova, inclusive em falhas.

Se o horário escolhido ficar ocupado entre a listagem e a confirmação, rejeitar a confirmação como `SLOT_UNAVAILABLE`, sem criar proposta, pagamento ou nova consulta, e devolver novamente os horários livres/alternativas.

Não apagar o evento antigo antes da atualização do novo horário.

## 10 — Eventos do Google

- eventos do sistema: sempre `opaque`;
- evento `opaque`: bloqueia o intervalo;
- evento `transparent`: não bloqueia;
- evento de dia inteiro `opaque`: bloqueia o dia local;
- evento de dia inteiro `transparent`: não bloqueia, com alerta/instrução no Admin;
- recorrências e eventos cancelados devem ser refletidos pelo `freeBusy` do Google;
- testar timezone diferente entre Google e tenant.

## 11 — Testes obrigatórios

Adicionar testes unitários, integração e regressão para:

1. timezone próximo da meia-noite em `America/Sao_Paulo`;
2. DST em `Europe/Lisbon`;
3. tenant sem Calendar mantendo fluxo atual;
4. Calendar saudável removendo intervalos `busy`;
5. evento de dia inteiro opaco e transparente;
6. recorrências, eventos cancelados e intervalos agregados do `freeBusy`;
7. profissional com erro/token revogado/escopo ausente em fail-closed;
8. cache de 20s somente na listagem;
9. confirmação sem cache;
10. conta Google duplicada rejeitada pelo índice;
11. lease ativo, expirado e recuperação após crash;
12. `eventId` válido e determinístico;
13. `409` idempotente;
14. `409` com evento cancelado;
15. criação síncrona antes de SMS;
16. rollback de falha Google;
17. hold criado antes do Stripe;
18. rollback de falha Stripe;
19. pagamento confirmado atualizando o mesmo evento;
20. erro Google pós-pagamento sem cancelamento;
21. expiração removendo hold;
22. `pending_payment` antigo sem snapshot;
23. webhook tardio sem reativação nem criação automática de evento;
24. reembolso manual documentado sem alteração automática do fluxo financeiro;
25. cancelamento com retry;
26. reagendamento que rejeita sobreposição com o intervalo atual;
27. rollback quando Mongo falha após Google;
28. todas as agendas indisponíveis encaminhando para humano/lista de espera;
29. ausência de eventos pessoais e de conteúdo sensível nos logs.

Manter todos os testes existentes verdes. Medir e reportar a contagem real antes e depois; não assumir uma contagem fixa.

## 12 — Gates antes de cada commit

Após cada fase:

```bash
cd server && npm test
cd server && npm run lint
cd server && npm run build
cd server && npm audit --omit=dev --audit-level=high
cd client && NODE_ENV=test npm test
cd client && npm run build
git diff --check
gitleaks detect
```

Executar também os testes E2E/regressão existentes e verificar que o modo sem Calendar continua igual.

Criar commits separados somente se todos os gates da fase estiverem verdes. Não fazer push nem deploy.

## 13 — Verificação operacional antes do índice

Criar um script/comando somente leitura para executar na VPS antes de qualquer deploy:

- agrupar conexões por `tenantSlug + googleSub`;
- listar contagens e identificadores sanitizados;
- contar conexões sem `googleSub`;
- não imprimir tokens, emails ou segredos;
- não criar nem alterar índices automaticamente.

Só depois de revisar o resultado será autorizada a criação do índice parcial único para conexões ativas.

## Critérios de aceitação

- nenhum horário externo `busy` é oferecido para profissional habilitado;
- falha do Google nunca vira fallback silencioso;
- consulta sem pagamento só é confirmada após evento Google criado;
- checkout só é emitido depois do hold Google;
- consulta paga não é cancelada por erro transitório posterior;
- cancelamentos e expirações removem holds ou geram retry/alerta;
- várias consultas no mesmo horário continuam permitidas para profissionais diferentes;
- um mesmo profissional nunca recebe duas consultas no mesmo slot;
- nenhum segredo ou PII de eventos aparece em logs;
- os tenants sem Calendar permanecem com o comportamento atual;
- working tree limpa ao final, sem push e sem deploy.
