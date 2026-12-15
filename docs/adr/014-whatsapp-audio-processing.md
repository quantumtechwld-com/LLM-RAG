# ADR-014 — Processamento de áudio recebido no WhatsApp

**Date:** 2026-12-14
**Last updated:** 2026-12-15
**Status:** Accepted — aprovação local; não constitui autorização de activação ou deploy em produção.

## Contexto

O canal WhatsApp já recebe mensagens de texto. Para suportar mensagens de voz sem criar um
segundo pipeline conversacional, é necessário obter uma transcrição e encaminhá-la junto com
eventual texto da mesma mensagem como entrada textual do utilizador. O download do media é uma
fronteira de segurança: o endereço de media e os redirects vêm de um serviço externo, o conteúdo
pode ser grande e a operação depende de um serviço de transcrição.

O processamento também pode envolver dados pessoais sensíveis. Áudio e transcrição podem conter
dados de saúde (categoria especial, Art. 9 RGPD/GDPR); a decisão técnica, por si só, não determina
base legal nem comprova conformidade.

## Decisão

Processar no máximo um áudio por mensagem WhatsApp e transcrevê-lo com Whisper. Aceitar apenas
`audio/ogg`, `audio/mpeg`, `audio/mp4`, `audio/wav` e `audio/webm`, até **5.000.000 bytes**.
Combinar o texto fornecido pelo remetente e a transcrição como conteúdo textual de um único turno
do utilizador, omitindo a parte vazia. Se o processamento falhar ou não produzir transcrição útil,
responder com fallback a pedir que a mensagem seja enviada por texto.

O fetch do media deve:

- começar num URL HTTPS confiável do endpoint de media Twilio;
- enviar `Authorization` apenas nesse pedido inicial;
- aceitar no máximo um redirect **307**, apenas para os hosts exactos
  `media.twiliocdn.com` ou `s3-external-1.amazonaws.com`;
- não encaminhar `Authorization` ao host de destino;
- abortar a operação ao atingir **10 segundos** no total.

**Risco residual de SSRF/DNS:** a validação de HTTPS e hostname exacto reduz a superfície de
ataque, mas não faz DNS/IP pinning e não elimina o risco de uma resolução DNS comprometida.
Antes de qualquer activação em produção, manter egress firewall/ACL a bloquear redes privadas,
loopback, link-local e endpoints de metadata, permitindo apenas os destinos necessários. Esta
restrição de rede é um requisito operacional futuro, não uma mitigação declarada como implementada.

Limitar a **4** processamentos de áudio simultâneos, sem fila; rejeitar imediatamente trabalho
que exceda a capacidade. Deduplicar webhooks pela chave composta `tenantSlug + MessageSid` e
reter a chave por **7 dias**. Não persistir os bytes de áudio em ficheiros ou armazenamento local.
A transcrição é texto de conversa e pode ser persistida no histórico da sessão conforme o
comportamento normal desse histórico.

**Trade-off de confiabilidade aprovado pelo utilizador:** gravar o receipt antes do ACK evita
reprocessar redeliveries, mas o trabalho segue em `setImmediate` volátil, sem outbox ou worker.
Se o processo cair após o ACK, a redelivery será deduplicada e a mensagem pode não ser processada
até o receipt expirar (7 dias). O comportamento é best-effort, não exactly-once nem durável;
recuperação automática está fora do escopo actual.

O código não activa o webhook WhatsApp por si só: `WHATSAPP_ENABLED` tem valor por defeito
`false`. A transcrição de áudio tem a flag separada `WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED`,
também `false` por defeito; sem a activar, o serviço pede ao remetente que envie texto. Os valores
efectivos de produção dependem da configuração de deploy e não são determinados por esta ADR.
A aprovação local não é deploy, aprovação comercial, validação legal ou autorização de activação.

Áudio/transcrição podem conter dados pessoais, incluindo dados de saúde. Esta decisão técnica
não determina a base legal nem comprova que qualquer texto ou mecanismo de consentimento seja
legalmente suficiente ou conforme. Antes de activar a transcrição, o responsável pelo tratamento
deve avaliar base legal, consentimento quando aplicável e termos de tratamento/subprocessamento.

```mermaid
sequenceDiagram
    participant U as Utilizador WhatsApp
    participant T as Twilio
    participant W as Processador WhatsApp
    participant M as Media Twilio/CDN/S3
    participant O as Whisper/OpenAI
    participant C as Pipeline conversacional

    U->>T: Texto e/ou um áudio
    T->>W: Webhook com MessageSid e metadados
    W->>W: Deduplicar por tenant + MessageSid (TTL 7 dias)
    W->>M: Download limitado, redirect 307 único e allowlist
    Note over W,M: Authorization apenas no pedido inicial; timeout total 10s
    M-->>W: Bytes de áudio (máx. 5.000.000)
    W->>O: Transcrever (máx. 4 operações concorrentes)
    O-->>W: Transcrição textual
    W->>C: Texto original + transcrição como turno textual
    C-->>U: Resposta conversacional
    Note over W: Áudio não é persistido localmente
```

## Alternativas consideradas

| Alternativa | Vantagens | Desvantagens / razão para não escolher |
|---|---|---|
| Suportar apenas mensagens de texto | Sem download de media nem custo/transferência para transcrição. | Não satisfaz a necessidade de entrada por voz e exclui mensagens enviadas como áudio. |
| Guardar ficheiros de áudio para processamento posterior | Permite reprocessamento e filas duráveis. | Aumenta retenção, superfície de exposição e requisitos de apagamento; desnecessário para o fluxo síncrono limitado escolhido. |
| Seguir redirects automaticamente ou confiar em qualquer URL | Implementação mais simples. | Pode encaminhar credenciais ou permitir que o servidor aceda a destinos arbitrários; rejeitado em favor de um salto único com hosts exactos. |
| Enfileirar pedidos acima da capacidade | Absorve picos temporários. | Exige fila, persistência/gestão de jobs e definição de retenção; aumenta o tempo de resposta. A primeira versão rejeita sem fila e usa fallback textual. |
| Guardar áudio no histórico em vez de transcrever | Preserva o original. | Armazena dados mais ricos e aumenta a retenção; contradiz a minimização escolhida e não alimenta directamente o pipeline textual existente. |

## Consequências

**Positivas:**

- Reutiliza o pipeline conversacional textual e mantém um único turno lógico para texto e fala.
- MIME, tamanho, redirect, credenciais, timeout e concorrência têm limites explícitos.
- O áudio binário não passa a fazer parte do armazenamento local da aplicação.
- A chave idempotente por tenant impede que um retry de webhook inicie de novo o processamento
  durante a janela de retenção de 7 dias.

**Negativas:**

- A transcrição depende de serviços externos e de rede; falhas e saturação degradam para pedido
  textual em vez de processamento assíncrono.
- Há custo e transferência de conteúdo para Whisper/OpenAI. Antes de qualquer activação, o
  responsável deve aprovar base legal, consentimento quando aplicável e termos de tratamento.
- A transcrição é conteúdo textual e pode permanecer no histórico de conversa; não persistir o
  áudio não elimina as obrigações de retenção, acesso e apagamento aplicáveis ao texto.
- A janela de idempotência de 7 dias requer armazenamento da chave composta durante esse período.

**Operacional / estado:**

- WhatsApp não está activado em produção; esta decisão local não altera esse estado.
- A feature não significa que a fase comercial, produção ou avaliação de compliance esteja pronta.
- Não activar `WHATSAPP_ENABLED` em produção sem aprovação separada e processo de deploy.

## Referências

- [`docs/FEATURES.md`](../FEATURES.md) — F30, estado e limites do suporte WhatsApp texto/áudio.
- `server/src/routes/whatsapp.route.ts` — webhook e validação de entrada do canal.
- `server/src/services/whatsapp.service.ts` — pipeline conversacional de mensagens WhatsApp.
- `server/src/models/session.model.ts` — histórico textual e retenção existente de sessões.
- `server/src/env.ts` — `WHATSAPP_ENABLED` desligado por defeito.
- `docs/adr/006-gdpr-ttl-data-minimization.md` — retenção/minimização; não é uma aprovação legal
  para o tratamento específico de áudio nem para a transferência a terceiros.
