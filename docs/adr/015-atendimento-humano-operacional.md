# ADR-015 — Atendimento humano operacional

**Estado:** proposta operacional; Etapa 0 implementada localmente, sem publicação.

Este documento registra apenas o contrato de segurança da Etapa 0. A fila de
atendimento humano, presença, alertas por email e alterações no painel pertencem
às etapas seguintes e não são ativadas por este commit.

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
