# ADR-011 — Integração Google Calendar por Profissional

- **Data:** 2026-07-21
- **Última atualização:** 2026-12-15
- **Status:** Accepted

> **Estado real:** a implementação está no código e os testes focados passam. A integração **não está configurada nem validada em produção**.

## Contexto

Cada profissional do tenant pode manter o calendário próprio. Um calendário partilhado de
OAuth ou uma Service Account faria a conta do tenant tornar-se ponto único de falha e não
representaria a conta que cada profissional usa normalmente.

O modelo já disponibiliza profissional, data, hora, unidade, serviço e dados do paciente.
As marcações são sincronizadas com MongoDB e o Calendar deve ser um canal secundário:
falhas externas nunca podem impedir ou cancelar uma consulta persistida.

## Decisão

### Modelo OAuth

Usar **OAuth 2.0 Authorization Code com PKCE** por profissional:

- scopes efectivos: `openid email https://www.googleapis.com/auth/calendar.events`;
- state aleatório com TTL de 10 minutos;
- PKCE verifier armazenado cifrado até o callback;
- refresh token armazenado cifrado;
- conta Google ligada validada como `email_verified=true`;
- calendário alvo `primary`.

`googleapis` não é usado no fluxo implementado: o servidor usa os endpoints OAuth/Calendar
do Google diretamente com `fetch`.

### Rotas implementadas

O painel admin usa os routers montados em `/admin/:tenant/calendar`:

| Operação | Método e rota |
|---|---|
| Iniciar ligação | `POST /admin/:tenant/calendar/professionals/:professionalId/connect` |
| Consultar estado | `GET /admin/:tenant/calendar/professionals/:professionalId` |
| Revogar/desligar | `DELETE /admin/:tenant/calendar/professionals/:professionalId` |

O callback público é obrigatoriamente:

```text
GET /integrations/google-calendar/callback?code=...&state=...
```

O callback também pode receber `error`. Após validação, redireciona com 303 para
`/<tenant>/admin?googleCalendar=connected&professionalId=<id>` ou
`/<tenant>/admin?googleCalendar=error&professionalId=<id>`.

As rotas admin exigem `knowledge_manager` ou perfil autorizado pelo middleware. A URI
`GOOGLE_CALENDAR_REDIRECT_URI` deve ser absoluta HTTPS em produção e ter exactamente o
pathname `/integrations/google-calendar/callback`, sem query ou fragment.

### Proteção dos refresh tokens

Os tokens são protegidos por AES-256-GCM com um keyring dedicado:

```text
GOOGLE_CALENDAR_ENCRYPTION_KEYS={"<key-id>":"<base64 de 32 bytes>", "...":"..."}
GOOGLE_CALENDAR_ENCRYPTION_PRIMARY_KEY_ID=<key-id>
```

A cifra usa nonce aleatório de 12 bytes, tag de autenticação de 16 bytes e AAD com
`tenantSlug`, `professionalId` e provider `google-calendar`. Cada segredo cifrado guarda o
ID da chave, nonce, tag e ciphertext.

Na rotação, adicionar a chave nova ao keyring e mudar apenas o ID primário para novas
cifras. Manter todas as chaves antigas enquanto houver documentos que possam precisar delas.
Não existe migração automática nem re-encriptação automática em background.

Até os documentos cifrados com a chave antiga serem removidos ou reautorizados, a chave
antiga continua necessária. Perder uma chave usada por documentos existentes torna os
respectivos refresh tokens ilegíveis e exige nova autorização do profissional.

### Sincronização

Um worker em-processo executa uma batch a cada 15 segundos. Ele processa revogações,
marcações pendentes e ligações existentes. O worker é best-effort: chamadas ao Google têm
timeout e falhas são registadas, contabilizadas para retry ou entregues ao sistema de
revogação sem propagar como falha da operação de marcação.

As operações não existem como garantia exactly-once: o MongoDB guarda a origem e o estado
da sincronização; o Calendar continua um side channel.

O título dos eventos é privacy-by-default o genérico `Consulta`. Por tenant, o título pode
optar por incluir o nome da clínica com `googleCalendar.includeClinicNameInTitle: true`,
a especialidade com `googleCalendar.includeSpecialtyInTitle: true` e/ou
o nome do paciente com `googleCalendar.includePatientNameInTitle: true`, produzindo apenas
os trechos disponíveis e sanitizados no formato `Consulta — Especialidade — Nome`.
Ambas as flags são opcionais e têm default `false`; se omitidas, o comportamento existente
mantém-se inalterado.

Os campos de nome e telefone do paciente só são incluídos na descrição quando o config contém
`googleCalendar.includePatientDetailsInDescription: true`. Nesse modo, a especialidade também
é incluída quando disponível. A descrição continua sem PII quando a flag está ausente ou falsa.
Criação e atualização/reagendamento usam o mesmo builder de evento, incluindo a mesma regra
de título e descrição.

### Variáveis reais

O servidor lê estas variáveis em `server/src/env.ts`:

- `GOOGLE_CALENDAR_CLIENT_ID`
- `GOOGLE_CALENDAR_CLIENT_SECRET`
- `GOOGLE_CALENDAR_REDIRECT_URI`
- `GOOGLE_CALENDAR_ENCRYPTION_KEYS`
- `GOOGLE_CALENDAR_ENCRYPTION_PRIMARY_KEY_ID`

Não existem aliases com os nomes históricos `GOOGLE_CLIENT_*` ou
`GOOGLE_TOKEN_ENCRYPTION_KEY`.

## Alternativas consideradas

| Alternativa | Razão de rejeição |
|---|---|
| OAuth partilhado por tenant | Cria credencial única e não corresponde às contas individuais dos profissionais |
| Service Account + domain-wide delegation | Requer Google Workspace pago e administração de Workspace; não funciona universalmente |
| OAuth sem PKCE | Rejeitado; a implementação usa state e PKCE do Authorization Code flow |
| Sincronização bloqueante na transação de consulta | Rejeitado; indisponibilidade externa não deve afetar o agendamento persistido |
| Título com nome do paciente | Rejeitado pela minimização por defeito e pelo opt-in explícito do tenant |
| Migração automática do keyring | Rejeitado; não existe forma segura de obter plaintext sem reautorização; manter chaves antigas é determinístico |

## Consequências

**Positivas**

- Cada profissional liga e revoga independentemente a própria conta Google.
- O agendamento continua funcional quando o Google Calendar está indisponível.
- Refresh tokens são cifrados com contexto e uma chave não é partilhada com JWT/Stripe.
- A descrição respeita opt-in do tenant e usa minimização por defeito.

**Negativas**

- Requer credenciais OAuth e keyring configurados no ambiente.
- Requer UI e operação por profissional; não há credencial única.
- A rotação exige disciplina operacional e pode exigir reautorização de contas antigas.
- A implementação não é durável exactamente como um outbox externo persistente.

**Neutras**

- PWA/Capacitor ficam fora desta decisão e desta fase.

## Estado de implementação

- ✅ Rotas, callback, PKCE, keyring AES-256-GCM e worker implementados no código.
- ✅ Testes focados de integração/OAuth/descrição implementados e verdes.
- ❌ Credenciais OAuth reais não estão documentadas neste repositório.
- ❌ Google Cloud Callback, keyring de produção e reautorização não foram validados em produção.

## Referências

- [FEATURES.md](../FEATURES.md)
- [DEPLOYMENT.md](../DEPLOYMENT.md)
- [SECURITY.md](../SECURITY.md)
