# ADR-006 — Conformidade GDPR: TTL de Dados Pessoais e Minimização (sem dados de saúde em PatientProfile)

**Date:** 2026-07-13/14 (sprint GDPR P1-P4) · documentado retroactivamente em 2026-07-21
**Status:** Accepted

---

## Context

O sistema processa dados pessoais (nome, telefone, histórico de consultas) e, indirectamente,
dados de saúde (Art. 9 RGPD/GDPR — categoria especial) associados à especialidade médica
consultada. Sem uma política explícita de retenção e minimização, dados de utentes ficariam
guardados indefinidamente, violando o princípio de limitação da conservação (Art. 5.1e) e
aumentando o risco em caso de fuga de dados.

Era necessário decidir: (1) por quanto tempo reter sessões de chat e perfis de paciente, (2) que
dados de saúde, se algum, deveriam ser persistidos no perfil cross-sessão, e (3) como cumprir o
direito ao esquecimento (Art. 17) de forma operacionalmente simples.

---

## Decision

### 1. TTL automático via índice MongoDB (`expireAfterSeconds`)

- **Sessões de chat** (`SessionModel`): TTL de **90 dias** a partir de `createdAt`
  (`SessionSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 })`).
- **Perfis de paciente** (`PatientProfileModel`): TTL de **2 anos de inactividade** a partir de
  `updatedAt` (`{ expireAfterSeconds: 2 * 365 * 24 * 60 * 60 }`) — cada nova consulta actualiza
  `updatedAt` e reinicia a contagem.
- Ambos usam o mecanismo nativo do MongoDB (TTL index), não um cron job aplicativo — elimina
  qualquer dependência de um processo externo estar a correr para a expiração acontecer.

### 2. Minimização — sem especialidade médica em `PatientProfile`

`PatientProfileModel` guarda apenas `telefone`, `nome`, `unidadeHabitual`, `totalConsultas`,
`ultimaConsulta` (data) e `ultimaUnidade` — **nunca a especialidade médica consultada**. A
especialidade (dado de saúde, Art. 9) só existe transitoriamente em `AppointmentModel`, sujeito às
mesmas regras de acesso e ao apagamento GDPR, nunca é agregada num perfil de longo prazo.

### 3. Consentimento explícito

`SessionModel` regista `consentGiven` + `consentAt` (Art. 7) — banner de consentimento obrigatório
no chat antes da primeira mensagem.

### 4. Direito ao esquecimento operacionalizado

`DELETE /admin/:tenant/gdpr/:telefone` (Art. 17) apaga em cascata: `AppointmentModel`,
`WaitlistModel`, `PatientProfileModel`, feedback e sessões associadas ao telefone (via
`patient-profile.repository.ts` + queries equivalentes nos outros repositórios), com audit log
da operação (actor real, nunca anónimo).

---

## Rationale

**Por que TTL a nível de índice MongoDB em vez de um job de limpeza agendado?**
Um índice TTL nativo não pode "esquecer-se" de correr — é garantido pelo próprio motor de base de
dados, independentemente do estado do PM2 ou de crons aplicativos. Reduz uma classe inteira de
bugs operacionais (ex.: o próprio Incidente 2 deste ficheiro, em que um cron aplicativo falhou
silenciosamente).

**Por que 90 dias para sessões e 2 anos para perfis?**
Sessões de chat são o registo mais detalhado (conteúdo de mensagens) — janela curta reduz
exposição. Perfis de paciente guardam apenas metadados agregados (sem conteúdo de conversa) usados
para personalizar futuras interacções (ex.: sugerir a unidade habitual) — janela mais longa
alinhada com a cadência típica de consultas de seguimento, mas ainda limitada e baseada em
inactividade (não indefinida).

**Por que excluir a especialidade médica do perfil?**
Dados de saúde (Art. 9) exigem base legal mais forte que dados de contacto simples. Ao não
agregar a especialidade num perfil de longo prazo, o dado de saúde mais sensível fica confinado ao
ciclo de vida (e TTL) da própria consulta, minimizando a superfície de dados sensíveis
persistidos indefinidamente.

---

## Consequences

- Qualquer nova colecção com dados pessoais/de saúde deve definir explicitamente o seu TTL nesta
  ADR ou numa ADR de acompanhamento — não assumir retenção indefinida por omissão.
- Pendente (não resolvido por esta decisão): notificar a CNPD e nomear um DPO — ver
  `docs/project-context.md` secção GDPR.
- O apagamento GDPR (`DELETE .../gdpr/:telefone`) deve ser actualizado sempre que uma nova colecção
  passe a guardar dados por `telefone`.

## Referências

- `server/src/models/session.model.ts`
- `server/src/models/patient-profile.model.ts`
- `server/src/routes/admin.route.ts` (`DELETE /admin/:tenant/gdpr/:telefone`)
- `delete-pii.mjs`
- `docs/FEATURES.md` — F14 (Cross-Session Memory) e F15 (GDPR Compliance)
