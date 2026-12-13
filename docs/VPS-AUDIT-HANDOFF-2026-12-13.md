# Auditoria do VPS — estado e passagem de contexto

> **Data da observação:** 2026-12-13, aproximadamente 17:10–17:19 UTC; verificações adicionais read-only por volta das 18:00 UTC
> **Âmbito:** observação read-only da produção e comparação com documentação disponível no workspace.
> **Estado desta passagem:** o VPS foi inspecionado sem alterações. As alterações preexistentes do checkout foram preservadas; este handoff foi o único ficheiro do checkout editado nesta passagem. Foram criados um clone de comparação e um worktree de build limpo em `%TEMP%`; pagamentos, jobs e dados não foram alterados.

## Objetivo

Consolidar o estado observado do demo-engine no VPS, as divergências documentais e as precauções para o próximo agente. Este documento é um snapshot, não substitui nova verificação antes de uma intervenção.

## Resumo executivo

- API, MongoDB, PM2, backups diários, firewall, Fail2ban e renovação TLS estavam operacionais.
- O Nginx passa `nginx -t`, mas apresenta avisos de `server_name` duplicado para `demo.quantumtechwld.com`. Um ficheiro de backup `.bak` está em `sites-enabled`, diretório incluído por wildcard; os nomes duplicados do ficheiro posterior são ignorados.
- No tenant CMP, `payment.enabled=true`; as variáveis exigidas para pagamentos estão presentes, mas o modo Stripe e o fluxo de checkout/webhook não foram testados.
- Verificação posterior, sem imprimir a chave: o prefixo Stripe indica **modo de teste**. A presença de chave/webhook continua sem validar o fluxo de checkout/webhook.
- SMS e OTP estão habilitados. WhatsApp está desabilitado.
- O deploy documentado é manual: build local, SCP de artefactos, reload PM2 e health check. Não foi encontrado pipeline GitHub que publique no VPS.
- O checkout local tem 73 caminhos com estado não limpo e diverge do `master` remoto. O VPS não tem metadados Git, por isso o commit que gerou os artefactos não foi identificado.
- Após criar este handoff, `git status --short` passou a mostrar 74 entradas: 38 caminhos rastreados modificados e 36 não rastreados. Uma das 36 entradas é este documento; o conjunto anterior tinha 73.
- Não se alterou o Nginx: depois de autorizar inicialmente uma correção cirúrgica, o utilizador escolheu aguardar pela reconciliação da fonte de deploy. A decisão sobre alterar a configuração de pagamentos também permanece em aberto.

## 1. Observações confirmadas no VPS

### Aplicação, MongoDB e jobs

| Componente | Observação |
|---|---|
| `demo-engine` | PM2 `online`; aproximadamente 10 h de uptime, 6 restarts acumulados e 0 unstable restarts no momento da verificação. |
| Health check | `https://demo.quantumtechwld.com/api/health` respondeu HTTP 200, com `status: ok` e MongoDB `connected`. |
| Rotas públicas verificadas | GET para `/cmp/admin` e `/widget.js` respondeu HTTP 200; isto não valida autenticação nem a experiência Admin após login. |
| MongoDB / Node | `mongod` ativo; MongoDB em `127.0.0.1:27017` e Node em `127.0.0.1:3001`. |
| Lembretes | Processo PM2 `stopped` entre execuções, com `cron_restart: 0 18 * * *`. O log arquivado da execução de 12/12 reporta início, ligação à BD e conclusão: 0 enviados e 0 erros. |
| Expiração de pagamentos | Processo PM2 `stopped` entre execuções, com `cron_restart: */5 * * * *`. A execução observada às 14:10 -03 concluiu, ligou/desligou da BD e reportou 0 órfãos cancelados. |
| Contagens de negócio | Não foram consultadas contagens de consultas, pagamentos pendentes ou utentes. `orphansCancelled: 0` não significa que não existam pagamentos pendentes. |

O host usa o fuso `America/Sao_Paulo` (UTC-03). A documentação comenta que os lembretes correm às 18:00 UTC, enquanto a configuração PM2 é `0 18 * * *` e os registos observados mostram execuções às 18:00. Confirmar o fuso efetivo do cron antes de alterar o horário.

### Configuração do tenant e variáveis

Verificações de configuração foram limitadas à presença de variáveis, estados booleanos e permissões; **nenhum valor de segredo ou hash foi registado**.

- CMP: `publicChat=true`, `payment.enabled=true`; `secretHash` e `roleSecretHashes` existem; não foram encontrados origins localhost.
- `.env`: existe com permissões `600`.
- Flags: `NOTIFICATIONS_ENABLED=true`, `OTP_ENABLED=true`; `WHATSAPP_ENABLED` não definido (default desligado).
- Presença confirmada para as variáveis Stripe (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `APP_BASE_URL`), Twilio SMS/Verify e Resend. A chave Stripe foi classificada como test; presença não prova validade nem entrega funcional.
- `TWILIO_WHATSAPP_FROM` não está definido; WhatsApp não está ativado.

Não foram iniciados checkouts, enviados SMS/OTP, chamados webhooks nem feitas transações.

### Nginx, firewall e TLS

- `nginx -t` reportou sintaxe válida, mas avisos de `server_name demo.quantumtechwld.com` duplicado em 80/443 e de MIME `text/html` duplicado noutro virtual host.
- `/etc/nginx/nginx.conf` inclui `/etc/nginx/sites-enabled/*`. Esse diretório contém o link ativo `demo.quantumtechwld.com` e um ficheiro regular `demo.quantumtechwld.com.bak`; ambos declaram o domínio. Os ficheiros não são idênticos. `nginx -T` confirma que ambos são carregados; o ficheiro ativo aparece antes do `.bak` na saída e o Nginx avisa que os nomes duplicados são ignorados.
- Diff read-only posterior: a única diferença de conteúdo entre o ficheiro ativo e o `.bak` é o bloco `location /payments/`, presente no ativo e ausente no `.bak`. O template versionado `deploy/nginx.conf` também não contém esse bloco. `nginx -T` mostra a rota no ficheiro ativo, mas não foi feito um pedido funcional a `/payments/`; não afirmar que o fluxo funciona. Não substituir o ficheiro ativo pelo template sem primeiro preservar/validar a rota de pagamentos.
- A ordem de `nginx -T` mostra o ficheiro ativo antes do `.bak`; os avisos indicam que os nomes duplicados posteriores são ignorados, pelo que a configuração ativa é a candidata selecionada para o domínio. Não foi feito um pedido funcional a `/payments/`; a rota configurada não equivale a fluxo de pagamento validado.
- UFW ativo, política default `deny incoming`; entradas permitidas para 22022, 80 e 443; 3000 e 25 explicitamente negadas. MongoDB e Node escutam apenas em loopback. Existem listeners wildcard em 3000/4000/4001, mas a alcançabilidade externa desses serviços não foi testada; a política default do UFW nega entrada.
- Fail2ban ativo, com quatro jails: `demo-engine-auth`, `nginx-http-auth`, `sshd` e `sshd-aggressive`.
- `certbot.timer` ativo. Certificado de `demo.quantumtechwld.com` válido até 2027-02-02 UTC na data da inspeção.

### Backups e artefactos

- Cron root configurado para `/usr/local/bin/demo-engine-backup.sh` diariamente às 03:00.
- Log de 13/12 reporta backup OK; existiam sete arquivos diários, de 07/12 a 13/12.
- Testes públicos confirmaram HTTP 200 e TLS válido para health, Admin SPA e widget.
- Não foi encontrada pasta `dist` aninhada dentro de `client/dist`.
- Mtimes dos artefactos no VPS: servidor em 11/08; cliente e widget em 03–04/08. São indícios de idade, não identificam por si só o commit implantado.

## 2. Repositório e processo de deploy

- O `origin` do workspace é `git@github.com:quantumtechwld-com/LLM-RAG.git`, conforme confirmado pelo utilizador.
- Branch padrão remota: `master`; commit remoto observado: `d3e0f83` (2026-09-17).
- Branch local: `master`, HEAD `3d75820` (2026-07-31). A comparação via GitHub não encontrou esse commit local no remoto. O estado local reportava 73 caminhos não limpos; não foram classificados nem alterados.
- O tracking local `origin/master` está em `d2b8590`, enquanto o `master` publicado no GitHub está em `d3e0f83`. O HEAD local está 26 commits à frente do tracking local; o GitHub tem 2 commits depois desse tracking. As duas linhas precisam de ser comparadas antes de reconciliar. Os dois commits remotos são `5c23ac67` (README) e `d3e0f83` (“Add files via upload”).
- Contagem de estado atual: 74 entradas (38 modificadas/rastreadas + 36 não rastreadas), incluindo este documento novo. O diff dos 38 ficheiros rastreados resume 1.333 inserções e 1.132 remoções. A lista inclui alterações de código, docs, testes/snapshots, bundle gerado, artefactos e scripts temporários; ainda não foi feita revisão de conteúdo dos 74 caminhos.
- Entre os caminhos não rastreados estão peças de WhatsApp (rota, serviço, middleware e testes), calendário/Admin, contacto, documentos/ADR, snapshots, artefactos e scripts `tmp-*`/resultados. Classificação feita pelos caminhos, não revisão funcional.
- Não existe `.git` na instalação do VPS, portanto não foi possível obter o commit da release.
- O ficheiro remoto `.github/workflows/ci.yml` existe e corresponde ao ficheiro local. Define quality gates e scan de segredos, não deploy; os gatilhos apontam para `main`/`develop`, não para a branch padrão `master`. A API do GitHub reportou zero workflows registados e `gh run list` não mostrou execuções.
- **Processo documentado como praticado:** build no checkout local, SCP do `server/dist` e/ou `client/dist`, reload PM2 e health check. Ver `AGENTS.md` e `docs/DEPLOYMENT.md`. Não foi identificado um repositório separado que implemente CI/CD de deploy para este VPS.

Conclusão: o repositório do projeto está identificado, mas a proveniência exata da release e a relação entre o checkout local e o `master` remoto continuam por reconciliar. Não fazer push/merge em bloco, `reset`, `clean`, checkout destrutivo ou deploy a partir das alterações locais sem revisão.

## 3. Documentação desatualizada ou contraditória

| Fonte | Declaração/documentação | Evidência atual ou conflito |
|---|---|---|
| `docs/DEPLOYMENT.md` | Checklist de manutenção diz que backups MongoDB não estão configurados. | Cron diário e backups de 07–13/12 foram observados no VPS. |
| `docs/FEATURES.md`, `docs/project-context.md`, `docs/PENDENCIAS.html` | Pagamentos são descritos como desligados/sem tenant ativo. | Configuração de produção CMP tem `payment.enabled=true` e variáveis Stripe presentes. |
| `docs/DEVELOPMENT.md` | Consentimento, remoção de campo de saúde e política de privacidade aparecem como pendentes. | `docs/PENDENCIAS.html` lista itens relacionados entre os que não devem voltar a ser tratados como pendentes. O código e a implementação atual não foram revalidados nesta auditoria. |
| `docs/project-context.md` | Última atualização indicada: 2026-08-01. | Snapshot anterior aos levantamentos atuais. |
| `docs/PENDENCIAS.html` | Levantamento indicado: 2026-09-26. | Continua útil como backlog a verificar, não como estado atual confirmado. As caixas são guardadas no `localStorage` do browser, não no repositório. |
| `deploy/ecosystem.config.cjs` / logs | Comentário do cron diz 18h UTC. | Host em UTC-03 e histórico PM2 às 18:00; confirmar interpretação do horário. |

## 4. Backlog documentado — ainda precisa de validação

Os itens abaixo são os que os documentos listam; **não foram confirmados como pendentes no código atual nem na versão do VPS**.

### Correções listadas em `docs/PENDENCIAS.html`

1. Resolver perguntas sobre profissionais em diferentes formulações.
2. Desambiguar nomes de especialidades semelhantes.
3. Abortar a chamada OpenAI quando o cliente encerra o streaming.
4. Fazer E2E cobrir sub-abas de super admin.
5. Localizar mensagens SMS segundo o idioma.
6. Pedir confirmação/resumo antes de persistir uma marcação.
7. Mostrar estado e expiração de pagamentos pendentes em “As minhas consultas”.
8. Separar histórico da fila ativa na tabela da lista de espera.

### Features e evolução

- **WhatsApp:** código descrito como implementado, mas não ativado; falta confirmar Sandbox, overlay OTP apropriado para CMP e autorização antes de ligar a flag.
- **Pagamentos:** tratar a divergência primeiro. Produção já apresenta flag ativa e variáveis presentes; modo Stripe é test. Confirmar intenção, validade e webhook sem expor segredos ou cobrar clientes.
- Confirmação de presença por SMS; imagens seguras no chat; criação/publicação de ofertas e provisionador de tenant; visibilidade de snapshots e acompanhamento humano; ciclo de aceite/expiração da waitlist; Google Calendar por profissional; melhorias responsivas/ordenação no Admin; widgets de dashboard por tenant; MFA; reformulação de perguntas de seguimento no RAG.
- `docs/ENGINE.md` e `docs/STABILIZATION-GAPS.md` também indicam validação de coerência entre slug/config/namespace e provisionamento genérico de catálogo/tenant como pendentes.
- Itens condicionais: hybrid search/reranking/Atlas, extração de entidades, self-reflection, handoff humano, catálogo não-clínico, PWA e melhorias de CI/secrets/alertas LLM. A própria documentação condiciona alguns deles a métricas ou necessidade de produto.
- Pendências organizacionais em `docs/PENDENCIAS.html`: notificação à CNPD e nomeação de DPO.

## 5. Avaliação do plano em fases

O utilizador partilhou os títulos e a ordem das fases, mas não o texto completo das secções de “riscos críticos” e “boas notícias”; a validação abaixo cobre o conteúdo fornecido e os dados read-only recolhidos.

- **Fase 0 — aprovada e necessária.** O início recomendado está correto. “Limpar o Git” não deve significar apagar alterações: classificar e preservar os 38 caminhos rastreados modificados, os 36 não rastreados e a divergência dos commits antes de qualquer merge/push/deploy. Não executar `git clean`, `reset` ou checkout destrutivo.
- **Fase 1 — necessária, mas não classificar como downtime-zero garantido nem como falha já materializada.** O Nginx tem avisos de vhost duplicado, mas `nginx -t` passa e as URLs testadas respondem. O ficheiro ativo contém `/payments/`; o `.bak` e o template versionado não. A correção precisa preservar essa rota e ser reversível. Validar o bloco carregado, depois `nginx -t`, reload gracioso e health/rotas. O segredo Stripe está em modo **test**, não live; o modo test não valida integração pronta para cobrança.
- **Fase 2 — ordem correta após definir a base de código e o estado as-built.** Atualizar documentação a partir de evidência, distinguindo estado observado de alvo aprovado; não marcar itens do backlog como pendentes/resolvidos sem verificar código e testes.
- **Fase 3 — manter bloqueada até as anteriores.** WhatsApp está desligado em produção, mas parte do código relacionado aparece como local não rastreado/modificado. Primeiro classificar essa implementação e seus testes; depois confirmar sandbox, overlay/OTP, privacidade e autorização de ativação. Suporte técnico a Pix/pagamentos não prova prontidão comercial ou regulatória para o Brasil.

## 6. Próximos passos recomendados para outro agente

1. **Revalidar o snapshot:** confirmar hora, PM2, health check, logs resumidos, backup mais recente, `nginx -t`, certificado e estado do workspace antes de agir.
2. **Preservar o checkout:** classificar os 38 ficheiros rastreados, os 36 caminhos não rastreados e os commits locais/remotos divergentes. Não limpar, resetar ou publicar em bloco. Separar alterações intencionais de outputs/snapshots temporários sem apagar nada.
3. **Nginx:** preservar a rota `/payments/` existente no ficheiro ativo; o `.bak` e `deploy/nginx.conf` não a contêm. O utilizador autorizou inicialmente uma correção cirúrgica, mas depois escolheu **aguardar**; nenhuma alteração deve ser feita até confirmar a fonte/configuração pretendida e como manter a rota no repositório. Se aprovada, tornar a correção reversível, validar `nginx -t` e repetir GETs de health/Admin/widget. Reload gracioso não deve ser descrito como downtime-zero garantido.
4. **Pagamentos:** não alterar `payment.enabled` até confirmar a intenção. A chave Stripe foi classificada como **test** sem expor o valor; webhook secret e `APP_BASE_URL` estão presentes. Validade do segredo e entrega do webhook continuam desconhecidas. Não fazer transação real sem autorização explícita.
5. **Docs:** atualizar a visão “as-built” e separar o “estado-alvo” aprovado. Resolver primeiro as divergências de backups, pagamentos, GDPR e timezone; não usar as caixas HTML como fonte de status.
6. **Backlog funcional:** comparar cada item com o código rastreado e testes; marcar como concluído, pendente ou não verificável com evidência, antes de alterar código.
7. **Deploy:** seguir o fluxo histórico documentado de build local → SCP → reload/health check; confirmar artefactos e ramo aprovados antes de qualquer deploy. Não criar pipeline nem mudar o modelo de deploy sem pedido explícito.

## 7. Limites da inspeção

- Nenhum valor real de `.env`, hash, token, chave Stripe/Twilio ou dado pessoal foi exibido ou registado neste documento; foram extraídos apenas estados booleanos/presença e permissões.
- Não foram consultados documentos de pacientes, contagens de marcações/pagamentos, nem conteúdos de backup.
- Não foram disparados jobs, SMS, OTP, webhooks ou operações financeiras.
- Nenhum ficheiro do VPS ou código de implementação foi alterado durante a auditoria.

## 8. Referências

- [AGENTS.md](../AGENTS.md) — processo operacional e deploy histórico.
- [DEPLOYMENT.md](DEPLOYMENT.md) — deploy, segurança, backups e estado de produção documentado.
- [FEATURES.md](FEATURES.md) — inventário e backlog.
- [project-context.md](project-context.md) — contexto canónico, com snapshot de 2026-08-01.
- [DEVELOPMENT.md](DEVELOPMENT.md) — itens GDPR em conflito com outras fontes.
- [PENDENCIAS.html](PENDENCIAS.html) — snapshot de 2026-09-26; estado de caixas apenas local ao browser.
- [ENGINE.md](ENGINE.md) e [STABILIZATION-GAPS.md](STABILIZATION-GAPS.md) — gaps de catálogo/provisionamento.
- [ci.yml](../.github/workflows/ci.yml) — workflow de qualidade, sem etapa de deploy.

## 9. Fase 0 — reconciliação read-only (2026-12-13)

### Baseline do checkout

- Checkout observado em `master`, HEAD `3d758200556c03d702b43c7b6d280972da68685d`.
- `git status --short`: 74 entradas — 38 ficheiros rastreados modificados e 36 entradas não rastreadas. As entradas de diretórios não rastreados são expandidas para **66 ficheiros** por `git ls-files --others --exclude-standard`. Nada staged; sem eliminações rastreadas ou conflitos por resolver.
- Diff unstaged dos ficheiros rastreados: **38 ficheiros, +1333/-1132**.
- `docs/PENDENCIAS.html` foi lido como contexto e permanece inalterado. A sua indicação de pagamentos “off” é uma declaração documental local, não uma verificação do estado de produção.

### Comparação com `master` remoto

- Para não alterar o checkout existente, foi criado um clone separado em `C:\Users\HP\AppData\Local\Temp\LLM-RAG-phase0-master-20261213`. Nele, a branch local foi obtida por fetch read-only do repositório existente para `local-checkout-master`; o repositório original não recebeu fetch nem alterações. O clone permanece disponível para a continuação desta reconciliação.
- Base comum: `d2b8590bb5765039bf8c06005796fde2d860ca42`.
- `master` local: `3d758200556c03d702b43c7b6d280972da68685d`; **26 commits à frente** da base.
- `master` remoto: `d3e0f83cc5008a873864f0489f61e3ee8ec61849`; **2 commits à frente** da base. Os commits remotos adicionam `README.md` e alteram `docs/SECURITY.md`.
- Os commits locais divergentes alteram 55 caminhos (**+6492/-370**). Não há sobreposição de caminhos entre os 55 ficheiros alterados pelos commits locais e os 2 caminhos alterados no remoto; também não há sobreposição desses 2 caminhos com os ficheiros rastreados atualmente modificados.
- Pelas mensagens dos commits, o trabalho local divergente concentra-se no módulo Stripe/pagamentos, integração Admin e expiração de pagamentos, além de alterações no widget, consentimento, agenda e logging. Isto classifica o tema dos commits, não valida a implementação.
- Esta comparação estabelece a divergência, mas **não autoriza merge, rebase, push ou deploy**. O conteúdo das alterações locais e a proveniência do artefacto em produção continuam por validar.

### Artefactos observados em produção

- PM2 confirma `demo-engine` online, Node.js 20.20.2 e entry point `/home/deploy/demo-engine/server/dist/server/src/server.js`. O processo indica versão `0.1.0`; isto não é um identificador de commit.
- Foram comparados manifestos SHA-256 de `server/dist` e `client/dist` no VPS e no checkout local: VPS **125 ficheiros**, local **119**; os 119 caminhos locais existem no VPS com hashes idênticos e sem divergências. O VPS tem seis ficheiros adicionais:
  - `server/dist/server/src/routes/chat.route.js.bak-pricing-fix`
  - `server/dist/server/src/routes/chat.route.js.bak-pricing-fix2`
  - `server/dist/server/src/routes/payment.service.js`
  - `server/dist/server/src/repositories/admin.route.js`
  - `server/dist/server/src/services/tenant.service.js.bak-pricing-fix`
  - `server/dist/server/src/services/payment.service.js`
- Pesquisa textual read-only nos ficheiros JavaScript compilados não encontrou referências literais aos nomes-base dos seis ficheiros adicionais. Isso sugere que não são importados diretamente pelos bundles examinados, mas não exclui carregamento dinâmico; não os apagar nem executar.
- SHA-256 do entry point do servidor: `07f67af3f605de534e7a4634a68c6bffb9b6ad061c338577790d03c18a21c30c` em ambos os lados. O HTML publicado referencia `index-D3yoG9FU.js` (SHA-256 `94b2b57e945c871cfc16491e118cefe91cc2625c6f3960921b5409ca4f92458a`) e `index-BDPp3-vE.css` (SHA-256 `2151dce5de6f4de99ac85e5e4f433e622292625e21e3be780c0ca9d27c665dde`); os hashes também coincidem entre local e VPS. Mtimes observados no VPS: entry point do servidor em 11/08/2026 e `client/dist/index.html` em 03/08/2026.
- Isto prova correspondência dos artefactos locais presentes com os ficheiros correspondentes em produção, **não** qual commit ou estado de source os gerou. Os seis ficheiros adicionais no VPS não foram executados nem removidos; não foram encontrados usos textuais diretos, mas o carregamento dinâmico não foi excluído. A proveniência por commit e a decisão sobre qual source deve ser publicado continuam pendentes.

### Build limpo do commit candidato

- Foi criado um worktree limpo do commit `3d758200556c03d702b43c7b6d280972da68685` em `C:\Users\HP\AppData\Local\Temp\LLM-RAG-phase0-clean-build`. As dependências server/client foram instaladas offline a partir dos lockfiles, com scripts de instalação desativados. O build usou Node.js **24.12.0** (o VPS usa 20.20.2), `tsc`/`tsc-alias` e `tsc`/`vite build`; foi concluído com sucesso, sem executar testes.
- Comparação com os 119 ficheiros locais que coincidem com produção: build limpo com 118 ficheiros, 9 caminhos presentes só nos artefactos de produção, 8 só no build limpo e 10 divergências de hash em caminhos comuns.
- Só em produção: `server/dist/server/src/middleware/verify-twilio-signature.js`, `server/dist/server/src/routes/contact.route.js`, `server/dist/server/src/routes/whatsapp.route.js`, `server/dist/server/src/services/context-assembly.service.js`, `server/dist/server/src/services/whatsapp.service.js`, `client/dist/assets/index-BDPp3-vE.css`, `client/dist/assets/index-D3yoG9FU.js`, `client/dist/assets/AppointmentsCalendar-CAlCyRST.js`, `client/dist/assets/AiInsights-DgVfKIi2.js`.
- Só no build limpo: `client/dist/assets/AppointmentsCalendar-CPx6eqcN.js`, `client/dist/assets/AiInsights-lgOe9cBL.js`, `client/dist/assets/AppointmentsStatusChart-CnK7IiJ3.js`, `client/dist/assets/index-sOHeTjiF.css`, `client/dist/assets/index-DD9Idfdn.js`, `client/dist/assets/KpiRow-BBMg5H62.js`, `client/dist/assets/chart-CfiYGqcn.js`, `client/dist/assets/SessionsChart-BhduI_RN.js`.
- Hash diferente em caminhos comuns: `client/dist/index.html`, `client/dist/logos/quantum-tech-logo-dark.svg`, `server/dist/server/src/agents/triage.agent.js`, `server/dist/server/src/app.js`, `server/dist/server/src/env.js`, `server/dist/server/src/models/session.model.js`, `server/dist/server/src/repositories/session.repository.js`, `server/dist/server/src/routes/admin.route.js`, `server/dist/server/src/routes/chat.route.js`, `server/dist/server/src/services/otp.service.js`.
- Os cinco módulos server-only não existem no commit candidato; as fontes correspondentes estão atualmente não rastreadas no checkout local. O `app.js` de produção importa e monta `/webhook/whatsapp/:tenant` e `/contact`, enquanto o build limpo do commit não contém essas rotas. Isto confirma que **os artefactos em produção não foram gerados apenas a partir do commit candidato**; não prova, por si só, qual checkout/build os gerou.
- O middleware WhatsApp inclui uma verificação de `WHATSAPP_ENABLED` (default `false`) antes da assinatura Twilio. A observação anterior da configuração VPS indicou a flag não definida; não foi feito pedido ao endpoint. A rota `/contact` está montada com limitador de 5 pedidos por IP/hora; não foram feitos pedidos nem enviados emails.
- A divergência dos bundles cliente e alguns ficheiros server também pode ser afetada pelo ambiente Node 24 versus Node 20 e pelas alterações do checkout. O resultado do build limpo é evidência contra o commit candidato como fonte única, não uma atribuição definitiva a um commit alternativo. Não foi feita qualquer instalação com acesso à rede, alteração do checkout original ou operação no VPS.

### Build isolado do estado local atual

- Foi criada outra cópia temporária do commit candidato, aplicada a diff dos ficheiros rastreados e copiadas apenas as fontes client/server não rastreadas necessárias ao build. O checkout original e a VPS não foram alterados.
- As dependências server/client foram restauradas offline pelos lockfiles com scripts de lifecycle desativados. `tsc`/`tsc-alias`, `tsc`/`vite build` e o build do widget concluíram com sucesso em Node.js 24.12.0. Nenhum script utilitário, teste, endpoint ou operação com efeitos externos foi executado.
- Comparados `server/dist`, `client/dist` e `client/dist-widget`: a cópia local e o build isolado têm os mesmos **122 caminhos**. **117 ficheiros** têm hashes idênticos; os cinco restantes são diferenças de formatação: quatro ficam idênticos após normalizar CRLF/LF (`quantum-tech-logo-dark.svg` nos dois bundles, `triage.agent.js` e `admin.route.js`), e `client/dist/index.html` difere apenas por uma linha vazia adicional no build isolado.
- O `widget.js` tem hash idêntico em produção, no checkout e no rebuild: `1b20e24d759cf206a76e4285d5bba01f238521989807cb64ab0031d7cea0a8ef`. Na pasta publicada `client/dist-widget`, existe ainda `widget.js.backup` (ausente localmente); o checkout/rebuild tem `logos/logo-dark-square@200x200.png` (ausente na pasta publicada). O SVG do logo coincide entre VPS e checkout; a diferença de bytes do rebuild é apenas de fim de linha. Nenhum destes ficheiros foi removido.
- Em conjunto com a comparação anterior, isto mostra que o estado atual do checkout — incluindo as fontes não rastreadas de WhatsApp/contacto e as alterações rastreadas — é **reproduzível e conteúdo-equivalente aos principais artefactos publicados**, salvo diferenças de fim de linha, uma linha vazia e resíduos/ativos estáticos de diretório. A melhor explicação é que a produção foi compilada a partir de um snapshot de source equivalente a este estado local, ou de um snapshot equivalente. Isto **não fornece um SHA de commit** e não prova qual checkout foi usado no deploy.
- A configuração anterior observada em produção mantinha `WHATSAPP_ENABLED` não definido (default `false`); o middleware devolve 404 antes da validação de assinatura quando desligado. A rota `/contact` está montada com rate limit de 5 pedidos por IP/hora. Não foram feitos pedidos nem enviados emails.

### Classificação estrutural do workspace

- A classificação seguinte é por tipo/caminho, não valida comportamento nem atribui autoria. Contagens: **38 rastreados modificados** e **66 ficheiros não rastreados** (36 entradas no `git status`, pois diretórios são apresentados de forma colapsada).

#### Rastreado — implementação/configuração (17)

- `client/package-lock.json`, `client/package.json`
- `client/src/locales/en.json`, `client/src/locales/es.json`, `client/src/locales/pt.json`
- `client/src/pages/AdminPage.tsx`, `client/src/pages/ChatPage.tsx`
- `client/src/pages/admin/dashboard/AppointmentsCalendar.tsx`
- `client/src/pages/admin/dashboard/dashboardWidgetRegistry.ts`
- `client/widget/widget.ts`
- `server/src/app.ts`, `server/src/env.ts`
- `server/src/models/session.model.ts`
- `server/src/repositories/session.repository.ts`
- `server/src/routes/chat.route.ts`
- `server/src/services/otp.service.ts`
- `shared/types.ts`

#### Rastreado — documentação/instruções (7)

- `.github/copilot-instructions.md`
- `.github/instructions/backend-engineer.instructions.md`
- `.github/instructions/engineering-governance.instructions.md`
- `docs/FEATURES.md`, `docs/PAYMENT-MODULE-ANALYSIS.html`
- `docs/PRODUCT-OPPORTUNITIES.md`, `docs/project-context.md`

#### Rastreado — testes (4) e artefactos de build/snapshot (10)

- Testes/fixtures: `e2e/fixtures/api-mocks.ts`, `e2e/fixtures/test-data.ts`, `e2e/tests/chat.spec.ts`, `server/tests/chat.route.test.ts`.
- Build/snapshots: `client/dist-widget/widget.js`; `e2e/snapshots/admin-login.spec.ts/login-form.png`; snapshots `tab-analytics.png`, `tab-conhecimento-precos.png`, `tab-consultas.png`, `tab-espera.png`, `tab-feedback.png`, `tab-pacientes.png` em `e2e/snapshots/admin-tabs.spec.ts/`; `chat-empty.png` e `chat-with-message.png` em `e2e/snapshots/chat.spec.ts/`.

#### Não rastreado — implementação (13) e configuração Nginx (2)

- Cliente: `client/src/components/ChatSidebar.tsx`; em `client/src/pages/admin/dashboard/calendar/`: `AgendaView.tsx`, `AppointmentDetailDialog.tsx`, `DayView.tsx`, `MiniCalendar.tsx`, `MonthView.tsx`, `WeekView.tsx`, `calendarUtils.ts`.
- Servidor: `server/src/middleware/verify-twilio-signature.ts`, `server/src/routes/contact.route.ts`, `server/src/routes/whatsapp.route.ts`, `server/src/services/context-assembly.service.ts`, `server/src/services/whatsapp.service.ts`.
- Configuração: `deploy/nginx-activaai-http.conf`, `deploy/nginx-activaai.conf`. Relacionamento com o deploy deste VPS não estabelecido.

#### Não rastreado — documentação (5)

- `docs/FEEDBACK-GAP-FLUXO.html`, `docs/PENDENCIAS.html`
- `docs/RESTAURANT-TENANT-ANALYSIS.md`
- `docs/VPS-AUDIT-HANDOFF-2026-12-13.md`
- `docs/adr/013-human-handoff-twilio-conversations.md`

#### Não rastreado — testes (7), snapshots (9) e outputs (2)

- Testes: `client/src/pages/admin/dashboard/calendar/__tests__/MonthView.test.tsx`, `calendarUtils.test.ts`; `e2e/tests/admin-calendar.spec.ts`, `landing-page.spec.ts`, `whatsapp-smoke.spec.ts`; `server/tests/whatsapp.route.test.ts`, `whatsapp.service.test.ts`.
- Snapshots em `e2e/snapshots/admin-calendar.spec.ts/`: `calendar-agenda-view.png`, `calendar-day-view.png`, `calendar-month-view.png`, `calendar-week-view.png`; em `e2e/snapshots/landing-page.spec.ts/`: `landing-desktop-hero.png`, `landing-mobile-footer.png`, `landing-mobile-hero.png`, `landing-small-hero.png`, `landing-tablet-hero.png`.
- Outputs não lidos: `server/test_result.txt`, `server/test_results.txt`.

#### Não rastreado — scripts/utilitários (11), não executados

- `deploy/deploy-activaai.sh`, `load-test-chat.js`, `simulate-dev.ps1`, `test-whatsapp-webhook.mjs`
- `tmp-check-appts-yesterday.js`
- `tmp-check-prod.js`, `tmp-check-prod2.js`, `tmp-check-prod3.js`, `tmp-check-prod4.js`, `tmp-check-prod5.js`, `tmp-check-prod6.js`

#### Não rastreado — apresentação/artefactos visuais (17), proveniência não resolvida

- `apresentacao-ia.html`
- `artifacts/activaai-landing.html`
- `artifacts/agentops-hero/agentops-hero-en.html`, `agentops-hero-en.png`, `agentops-hero-es.html`, `agentops-hero-es.png`
- `artifacts/marketing-kit.html`, `artifacts/planos-servico.html`, `artifacts/planos-servico.png`
- `artifacts/post-instagram-1080.html`, `artifacts/post-linkedin-1200x628.html`
- `artifacts/wireframe-chat-flat.html`, `artifacts/wireframe-chat-fullscreen.html`, `artifacts/wireframe-chat-gpt-style.html`, `artifacts/wireframe-chat-llm.html`, `artifacts/wireframe-fullscreen.html`, `artifacts/wireframe-v2.html`

- Nenhum dos scripts/utilitários não rastreados listados acima foi executado; `server/test_result.txt` e `server/test_results.txt` não foram lidos. Não executar, apagar, publicar ou atribuir estes itens até rever o conteúdo e o destino de cada um. A classificação deixa explícitos os casos de proveniência ainda não resolvidos.

### Limites e próximos passos

- A classificação das alterações é estrutural; ainda não foi feita revisão funcional, de segurança ou de qualidade dos 38 ficheiros modificados e dos 66 ficheiros não rastreados.
- O handoff e os restantes ficheiros não rastreados não devem ser staged ou commitados automaticamente. Preservar todas as alterações até o utilizador decidir a reconciliação.
- **Fase 0 — reconciliação as-built concluída, com limite documentado.** O commit `3d75820` não representa sozinho os artefactos publicados. O build do estado local atual reproduz os principais outputs em conteúdo; o `widget.js` coincide byte a byte. A produção corresponde, com alta confiança, a um snapshot equivalente ao estado local atual, não a um commit identificável. Sem SHA de build/metadados no VPS, o commit exato não pode ser recuperado nem deve ser inventado. O checkout permanece preservado e sujo; criar branch/commit limpo a partir do snapshot requer revisão e autorização separadas. `docs/PENDENCIAS.html` permanece inalterado. Fase 1 continua em espera.
- Não houve alterações no VPS, Nginx, pagamentos ou jobs, nem execução de testes/operações de servidor.

### Findings médios adiados — revisão do snapshot de 2026-12-13

Os seguintes findings foram classificados como médios na revisão de código. Neste lote, só foi autorizada a correção da âncora temporal das fixtures para estabilizar os E2E; os restantes comportamentos permanecem para avaliação em tarefas próprias:

1. **Calendário — seleção de data após navegação.** `AppointmentsCalendar.advance()` atualiza o cursor do período, mas pode deixar `selectedDate` no período anterior; validar a data selecionada e o painel de detalhe ao navegar.
2. **E2E — fixtures temporais não determinísticas (parcialmente resolvido).** A data fixa no browser divergia das datas geradas pelo relógio do processo Node. A âncora do relógio e das marcações foi fixada no lote `fix/reconcile-green-checks`; a filtragem temporal geral dos mocks não foi alterada e fica como follow-up.
3. **WhatsApp — deduplicação de mensagens.** A deduplicação por texto pode descartar mensagens legítimas ou processar retries; avaliar idempotência pela identidade do webhook (`MessageSid`) associada ao tenant.
4. **Contacto — interpolação HTML.** Campos recebidos (`name`, `business`, `sector`) são interpolados sem escape no email administrativo; avaliar escape de HTML.
5. **Contacto — sucesso de envio.** O endpoint pode responder `{ ok: true }` mesmo se os envios de email falharem; definir comportamento de erro ou persistência/retry.

Estes registos não são uma aprovação de risco para produção. O item 4 requer atenção de segurança numa tarefa separada. Não executar alterações no VPS nem ativar integrações a partir destes findings.
