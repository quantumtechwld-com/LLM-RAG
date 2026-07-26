# Demo Engine — Documentação

> Estado sincronizado em 2026-07-14 para auth, produção e onboarding. Os pontos de entrada correctos para o modelo actual de acesso são [project-context.md](project-context.md), [START-HERE.md](START-HERE.md) e [TENANTS.md](TENANTS.md).

## Índice

### Motor (Engine)
| Documento | Conteúdo |
|---|---|
| [ENGINE.md](ENGINE.md) | Conceito, princípios, arquitectura conceptual, ciclo de vida de um request |
| [RUNTIME-FLOWS.md](RUNTIME-FLOWS.md) | Fluxos de runtime do engine: tenant, auth, SSE, agent router, scheduling e feedback |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Arquitectura técnica detalhada (camadas, routes, modelos, componentes) |
| [FEATURES.md](FEATURES.md) | Inventário completo de features implementadas, backlog e ADRs |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Guia de desenvolvimento, regras arquitecturais, workflow local |
| [DASHBOARD.md](DASHBOARD.md) | Guia vivo de arquitectura modular do Dashboard Admin — regras, checklist e anti-padrões para novos widgets/tenants |

### Tenants
| Documento | Conteúdo |
|---|---|
| [TENANTS.md](TENANTS.md) | Schema de config.json, roles, ingestão RAG, criar tenant, tenants actuais |
| [INGEST.md](INGEST.md) | Guia detalhado de ingestão de documentos |

### Operações
| Documento | Conteúdo |
|---|---|
| [DEPLOYMENT.md](DEPLOYMENT.md) | Deploy em VPS HostGator (Ubuntu 22.04, sem Docker), checklist completo |
| [SECURITY.md](SECURITY.md) | Arquitectura de segurança, 5 camadas, RBAC, backup, monitorização |

### Qualidade
| Documento | Conteúdo |
|---|---|
| [TESTING.md](TESTING.md) | Estratégia de testes, vitest, fixtures, como correr |

### Estratégia
| Documento | Conteúdo |
|---|---|
| [STRATEGY.md](STRATEGY.md) | Posicionamento de produto, diferenciadores, roadmap de moat |
| [STABILIZATION-GAPS.md](STABILIZATION-GAPS.md) | Análise curta dos gaps para estabilizar a verdade operacional do produto |
| [PRODUCT-OPPORTUNITIES.md](PRODUCT-OPPORTUNITIES.md) | Catálogo de produtos de IA reaproveitando o engine — o que já existe vs. o que precisa de ser criado, por produto avaliado |

### ADRs (Architecture Decision Records)
| ADR | Decisão |
|---|---|
| [001](adr/001-mern-stack.md) | Stack MERN |
| [002](adr/002-mongodb-vector-search.md) | MongoDB para RAG |
| [003](adr/003-multi-tenant-config.md) | Config por ficheiro JSON |
| [004](adr/004-multilingual-language-lock.md) | Language Lock para consistência multilíngue (franc-min + topK:5) |

### Documentação HTML (Apresentações e Guias Externos)

> Ficheiros HTML standalone com formatação visual rica — destinados a stakeholders não técnicos, clientes ou integração externa. Não duplicam os `.md` acima (têm propósito e audiência distintos).

| Ficheiro | Conteúdo | Audiência |
|---|---|---|
| [engine-overview.html](engine-overview.html) | Visão completa do sistema — arquitectura, features, deploy | Técnica (apresentação interna) |
| [runtime-flows.html](runtime-flows.html) | Vista visual dos fluxos de runtime: resolução de tenant, auth, SSE, agent router, scheduling com OTP e feedback | Técnica / backend / operação |
| [presentation.html](presentation.html) | Apresentação geral do Demo Engine (pitch/overview) | Stakeholders / clientes |
| [COMERCIAL-CUSTOS.html](COMERCIAL-CUSTOS.html) | Proposta comercial — custos, pricing, ROI, funcionalidades incluídas | Comercial / direcção |
| [COMERCIAL-MERCADOS.html](COMERCIAL-MERCADOS.html) | Pricing diferenciado por mercado (BR / EU / US) | Comercial / internacionalização |
| [COMERCIAL-CONSUMO.html](COMERCIAL-CONSUMO.html) | Classificação de clientes por consumo real (bandas, excedente, processo mensal) — modelo inspirado em OpenAI/Twilio | Comercial / direcção |
| [GUIA-UTILIZACAO.html](GUIA-UTILIZACAO.html) | Guia de utilização do assistente e painel admin para o tenant CMP (Grupo Saúde Plus) | Utilizadores finais / staff clínico |
| [tenant-analysis.html](tenant-analysis.html) | Análise comparativa dos tenants configurados | Técnica / produto |
| [tenant-knowledge-flow.html](tenant-knowledge-flow.html) | Guia visual curto para separar verdade operacional estruturada de documentos/RAG e manter consistência com crescimento da base | Técnica / operação |
| [TESTING-GUIDE.html](TESTING-GUIDE.html) | Guia de testes em formato visual (complementa [TESTING.md](TESTING.md)) | Técnica / QA |
| [WIDGET-INTEGRATION.html](WIDGET-INTEGRATION.html) | Guia de integração do widget de chat via JS snippet (feature em backlog) | Técnica / integrações |

---

## URLs de produção

| URL | Acesso |
|---|---|
| `https://demo.quantumtechwld.com/cmp?key=<chave>` | Chat demo (semi-privado) |
| `https://demo.quantumtechwld.com/cmp/admin` | Admin (requer password) |
| `https://demo.quantumtechwld.com/api/health` | Health check |

---

## Comandos rápidos

```bash
# Desenvolvimento local
docker compose up -d          # Inicia MongoDB + server + client
npx vitest run                # Testes (do /server)
npx tsc --noEmit              # Verificar TypeScript

# Deploy / produção
scp + ssh -p <VPS_SSH_PORT> root@<VPS_IP>   # Acesso ao VPS
pm2 status                             # Estado dos processos
pm2 reload demo-engine                 # Recarregar servidor
/usr/local/bin/demo-engine-backup.sh   # Backup manual MongoDB

# Secrets
cd server && NODE_ENV=production npx tsx --tsconfig tsconfig.json scripts/create-secret.ts <slug>
```
