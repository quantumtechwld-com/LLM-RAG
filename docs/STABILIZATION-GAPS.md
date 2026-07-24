# Estabilização — Verdade Operacional

> **Última atualização:** 2026-07-21 (revisão do item 1 de "Próximos Passos" — parcialmente resolvido pelo Tier 1)

## Estado Atual

Foi implementado um catálogo operacional estruturado e isolado por `tenantSlug`. Ele é a fonte canônica para unidades, especialidades, profissionais, serviços, ofertas ativas, preços e coberturas de seguro usados nos fluxos operacionais.

O catálogo de `clinica-demo` é um conjunto de dados fictícios de demonstração. Nomes, unidades, preços, profissionais e seguradoras nele definidos não representam PII real nem dados operacionais de produção.

## Validação de Estabilização Concluída

- O Vitest do servidor passou com 693 testes em 40 arquivos (estado 2026-07-17; para a contagem actual, ver [project-context.md](project-context.md), confirmado 2026-07-22: 45 ficheiros, 772 testes).
- Os typechecks de server, client e E2E passaram, assim como os builds de server e client.
- O E2E estrutural Playwright passou 17/17 com API mockada, token de fixture em `sessionStorage` e relógio UTC congelado.
- As fixtures Mongo permanecem isoladas por tenant e sessão durante a execução paralela.
- O smoke E2E contra a stack real não foi executado: o Docker Engine local estava indisponível. Portanto, esta validação não afirma resultado para `npm run e2e:smoke`.

## Comportamentos Estabilizados

### Catálogo, agenda e valores comerciais

- Cada oferta associa explicitamente unidade, especialidade, profissional e serviço; a resolução rejeita combinações inválidas, entidades inativas e profissionais não associados à unidade ou especialidade indicada.
- A reserva de consulta e a entrada na waitlist validam a combinação contra uma oferta ativa do tenant antes de persistir o fluxo.
- As ofertas contêm preço particular e as coberturas de seguro parceiras são calculadas no catálogo. Seguradora não cadastrada é tratada como pagamento particular.
- A reserva persiste um snapshot da oferta e um snapshot comercial, incluindo preço, cobertura, copagamento, moeda, regime e instante de vigência. Isso preserva a referência comercial da marcação mesmo após alterações futuras no catálogo.
- Cada oferta declara explicitamente seu papel na elegibilidade de retorno: `qualifying_origin` concede a possibilidade de retorno quando a consulta é marcada como `attended`; `eligible_return` exige essa possibilidade para a reserva; e `none` não participa da regra.
- `attended` com `attendedAt` é a evidência operacional de pagamento para a concessão de retorno; não existe nem é consultado um campo `paymentStatus` nesse fluxo.
- A concessão é vinculada à consulta-origem e somente pode ser consumida pelo mesmo tenant, telefone normalizado e verificado por OTP, profissional e especialidade, até 30 dias após `attendedAt`.
- O consumo cria a consulta de retorno com copagamento e cobertura iguais a zero, é único e não é restaurado se a consulta de retorno for cancelada.
- O consumo da concessão, a criação da consulta de retorno e a auditoria ocorrem na mesma transação. A auditoria registra tenant, ator, ação e identificadores das consultas de origem e retorno, sem nome ou telefone do utente.

### Chat e fatos operacionais

- Para perguntas operacionais confirmáveis, o chat usa o catálogo canônico como autoridade para unidade, especialidade, profissional, serviço, preço e seguro; conteúdo RAG fica limitado a informação geral.
- O chat não confirma disponibilidade ou vaga com base apenas em uma oferta cadastrada. Essas perguntas recebem resposta segura de fallback e devem seguir pelo fluxo de consulta de agenda.
- Combinações inválidas ou fatos não confirmados pelo catálogo também recebem fallback, sem inferência a partir de documentos RAG.

### Waitlist

- A API pública da waitlist exige identidade telefônica verificada por OTP e uma oferta ativa válida para o tenant.
- A fila registra a oferta canônica e pode registrar consentimento explícito para `acceptAnyEligibleUnit`; uma vaga em unidade alternativa só seleciona o utente quando esse consentimento está presente e os demais critérios da oferta são compatíveis.
- Ao cancelar uma consulta com oferta canônica, a seleção do próximo utente considera especialidade, profissional, serviço, unidade compatível e preferência de data antes da notificação.
- Ao desativar uma oferta, as entradas de waitlist pendentes ou já notificadas para essa oferta são canceladas e marcadas para acompanhamento humano.

## Cobertura Verificada

Os testes atuais cobrem, entre outros, isolamento do catálogo por tenant, rejeição de combinação unidade/profissional inválida, cálculo de seguro parceiro e pagamento particular, snapshots comerciais, papéis explícitos de elegibilidade, concessão por `attended`, limite de 30 dias por `attendedAt`, isolamento por tenant, telefone, profissional e especialidade, consumo único inclusive sob concorrência, não restauração após cancelamento, guardrail de chat para fatos operacionais e disponibilidade, OTP na rota de waitlist, consentimento de unidade alternativa, seleção de fila compatível e cancelamento com sinalização humana quando uma oferta é desativada.

## Próximos Passos Pendentes

1. **Parcialmente resolvido pelo Tier 1 (2026-07-20):** a desactivação/reactivação de
   especialidades do catálogo já tem um mecanismo via Admin —
   `PATCH /knowledge/:tenant/catalog/specialties/:id` + sub-tab "Catálogo" no `AdminPage.tsx`
   (engine-level, funciona para qualquer tenant com catálogo persistido). **Continua pendente**:
   um processo genérico de criação/revisão/publicação de **novas** ofertas (o Tier 1 só activa ou
   desactiva entradas já existentes) e um provisionador de catálogo para tenants completamente
   novos, além do seed fictício de `clinica-demo` — ver [ENGINE.md](ENGINE.md#pendências-conhecidas).
2. Melhorar a visibilidade administrativa do catálogo, dos snapshots comerciais e das entradas de waitlist marcadas para acompanhamento humano.
3. Evoluir a waitlist de notificação para um ciclo completo de aceite, expiração e confirmação da vaga, caso seja necessário para a operação.
