[README.md](https://github.com/user-attachments/files/32349560/README.md)
# 🚀 LLM-RAG Engine

> **Engine RAG Multi-tenant de Nível Empresarial** com Arquitetura de Segurança em Camadas, Isolamento de Tenants e Conformidade GDPR.

[![CI Status](https://img.shields.io/github/actions/workflow/status/quantumtechwld-com/LLM-RAG/ci.yml?branch=master&label=CI)](https://github.com/quantumtechwld-com/LLM-RAG/actions)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Security](https://img.shields.io/badge/Security-Defesa_em_5_Camadas-green)](#-segurança-e-conformidade)

---

## 📋 Visão Geral

O **LLM-RAG Engine** é uma plataforma corporativa e robusta projetada para gerenciar assistentes virtuais inteligentes baseados em **Retrieval-Augmented Generation (RAG)** e **Modelos de Linguagem de Grande Porte (LLMs)**. 

A solução foi desenvolvida sob uma **arquitetura multi-tenant nativa**, garantindo o isolamento total de dados entre clientes, rigorosos controles de segurança cibernética (defesa em profundidade) e alto desempenho para ambientes de produção.

---

## ✨ Principais Funcionalidades

* 🏢 **Arquitetura Multi-Tenant**: Gestão centralizada de múltiplos clientes/tenants com segregação lógica de dados e configurações independentes (`configs/`).
* 🔒 **Segurança em 5 Camadas**: Proteção avançada contra vazamento de dados, controle de acesso RBAC, rate limiting e sanitização de entradas.
* 🛡️ **Proteção contra Prompt Injection**: *Content Scanner* integrado que analisa mensagens e documentos contra mais de 15 padrões de ataques (ex: role hijacking, jailbreaks, exfiltração de dados).
* 📑 **Pipeline de Ingestão RAG**: Suporte ao ciclo de vida de documentos (rascunhos, aprovação/rejeição e vetorização para busca semântica).
* ⚖️ **Conformidade GDPR / LGPD**: Suporte ao Direito ao Apagamento (Art. 17 GDPR) via rotas dedicadas e anonimização/purga de histórico de PII.
* 🔐 **Autenticação OTP & Verificação de Identidade**: Integração com Twilio Verify para consultas sensíveis e marcações protegidas.
* 🧪 **Suíte de Testes E2E e CI/CD**: Testes automatizados de ponta a ponta com **Playwright**, validação estática de tipos e integração contínua via GitHub Actions.

---

## 📂 Estrutura do Repositório

O projeto adota uma estrutura de **Monorepo** limpa e bem delimitada:

```text
.
├── .github/              # Workflows de CI/CD (GitHub Actions) e instruções Copilot
├── .husky/               # Git Hooks para validação pré-commit
├── client/               # Aplicação Frontend (React / Next.js) e Widget público
├── server/               # API Backend (Node.js, Express, Mongoose, Zod)
├── shared/               # Schemas Zod, tipos TypeScript e utilitários compartilhados
├── configs/              # Configurações específicas de tenants (chaves e hashes)
├── deploy/               # Scripts de implantação, Nginx e configurações de infraestrutura
├── docs/                 # Documentação técnica e arquitetural detalhada
├── e2e/                  # Suíte de testes End-to-End (Playwright)
├── docker-compose.yml    # Orquestração de ambientes locais/produção
├── package.json          # Gerenciamento de dependências globais e scripts
└── playwright.config.ts  # Configuração dos testes E2E
```

---

## 🛠️ Tecnologias Utilizadas

* **Backend**: Node.js, Express, TypeScript, Zod, Mongoose, Helmet.
* **Frontend**: React, Next.js, TypeScript.
* **Banco de Dados**: MongoDB (com suporte a índices TTL e autenticação restrita).
* **Testes**: Playwright (E2E), Vitest / Jest (Unitários).
* **Infraestrutura & DevOps**: Docker, Nginx, UFW, PM2, GitHub Actions.

---

## ⚡ Início Rápido (Quick Start)

### Pré-requisitos
* **Node.js**: `v18+`
* **npm**: `v9+`
* **MongoDB**: Instância local ou URI remota (`v6+`)

### 1. Clonar o Repositório
```bash
git clone https://github.com/quantumtechwld-com/LLM-RAG.git
cd LLM-RAG
```

### 2. Instalar Dependências
```bash
npm install
```

### 3. Configurar Variáveis de Ambiente
Copie o arquivo de exemplo e preencha as credenciais necessárias:
```bash
cp .env.example .env
```

### 4. Executar em Ambiente de Desenvolvimento
```bash
# Executar backend e frontend em simultâneo
npm run dev
```

---

## 🛡️ Segurança e Conformidade

A segurança é o pilar central do **LLM-RAG Engine**. A plataforma adota uma postura de **Defesa em Profundidade em 5 Camadas**:

1. **Infraestrutura / Rede**: Firewall (UFW), Nginx reverse proxy, TLS 1.2/1.3, Fail2ban e HSTS.
2. **Express Middleware**: Helmet.js com CSP estrito, CORS restrito por tenant e rate limiting diferenciado por rota.
3. **Autenticação & Autorização**: JWT de curta duração (15min), isolamento de escopo (`public_chat` vs `admin`) e RBAC (`super_admin`, `knowledge_manager`, `tenant_editor`).
4. **Validação de Inputs**: Schemas estritos com Zod em 100% dos endpoints.
5. **Lógica de Domínio**: Content Scanner para prevenção de Prompt Injection e logs de auditoria imutáveis.

Para obter detalhes completos sobre o modelo de segurança, políticas e checklist pré-produção, consulte o [Guia de Segurança](docs/SECURITY.md).

---

## 🧪 Testes e Qualidade de Código

Para garantir a estabilidade e a regressão zero em produção:

```bash
# Executar validação de tipos TypeScript
npm run typecheck

# Executar testes unitários e de integração
npm run test

# Executar testes End-to-End com Playwright
npm run test:e2e
```

---

## 📚 Índice de Documentação

Para aprofundar-se nos aspectos técnicos e operacionais do projeto, consulte os manuais na pasta `docs/`:

* 🏗️ **[Arquitetura do Sistema](docs/ARCHITECTURE.md)** — Design do motor RAG e fluxos de dados.
* 🛡️ **[Políticas de Segurança](docs/SECURITY.md)** — Detalhamento das 5 camadas e auditoria.
* 🚀 **[Guia de Deployment](docs/DEPLOYMENT.md)** — Instruções de deploy em servidor VPS com Nginx e PM2.
* 🔄 **[Fluxos de Execução](docs/RUNTIME-FLOWS.md)** — Sequência de autenticação, chat e renovação de tokens.
* 📋 **[Guia de Testes](docs/TESTING.md)** — Como rodar e criar novos cenários de testes.

---

## 📄 Licença

Este projeto é de propriedade privada de **Quantum Tech World**. Todos os direitos reservados.
