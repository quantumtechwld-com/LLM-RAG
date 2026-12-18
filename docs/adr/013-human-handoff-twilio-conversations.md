# ADR-013 — Human Handoff: decisão build vs. buy e escopo do piloto

**Data:** 2026-09-18 (decisão original) · nota de piloto: 2026-12-17

## Decisão original

Este ADR mantinha Twilio Conversations como opção pós-tração para um dashboard unificado de
conversas. O chat web SSE não fazia parte dessa integração.

## Nota de escopo do piloto (P1 item 6)

Para validar a operação com tráfego real antes de adoptar uma plataforma de conversação unificada,
o primeiro piloto é deliberadamente menor:

- canal único: WhatsApp Business já integrado no Demo Engine;
- aba **Atendimentos** própria no Admin, com lista/detail e filtros por estado;
- handoff leve persistido na sessão: `bot`, `waiting_human` e `human_active`;
- pausa do bot por TTL atómico de 8 horas, com retomada manual;
- mensagens recebidas durante a pausa continuam no histórico e não provocam resposta automática;
- recepção responde pelo número oficial configurado para o tenant;
- envio externo bloqueado por `WHATSAPP_ENABLED=false`, com RBAC tenant-scoped e auditoria;
- resumo determinístico com intenção, dados recolhidos e motivo do transbordo;
- transcrições de áudio permanecem no histórico e são identificadas na interface.

Este piloto **não** usa CometChat, Twilio Conversations, SMS, RCS ou chat web. A adopção da
Twilio Conversations e a unificação de canais continuam decisões pós-tração e não são implicadas
por esta implementação.

As credenciais reais, números oficiais, webhooks de produção e activação de tenants ficam fora do
piloto de código. A configuração do remetente usa uma referência tenant-specific no config, por
exemplo `TWILIO_CMP_WHATSAPP_FROM`, sem guardar o valor secreto em `config.json`.

## Segurança e limites operacionais

As rotas Admin exigem `tenant_editor` ou superior e incluem o tenant e o `sessionId` em todas as
consultas/mutações. O takeover é condicional no MongoDB para evitar duas recepções assumirem a
mesma conversa. O envio valida texto, segmenta mensagens longas e só persiste a mensagem depois
de uma resposta bem-sucedida do Twilio; erros de rede, janela de 24 horas ou configuração são
devolvidos sem declarar entrega. O estado é revalidado antes do envio do bot para reduzir a janela
de corrida entre takeover e processamento LLM.

O piloto não resolve ainda presença multi-atendente, fila avançada, outbox/worker durável ou
entrega exactly-once. Esses requisitos permanecem candidatos para uma decisão posterior sobre
Twilio Conversations ou outra solução.
