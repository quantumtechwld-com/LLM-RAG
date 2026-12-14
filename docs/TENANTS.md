# Tenants — Guia de Configuração

## O que é um tenant

Um tenant é um cliente do Demo Engine. Cada tenant tem:
- Um **slug** único (ex: `cmp`, `demo`, `win-trader`)
- Um **ficheiro de configuração** em `configs/<slug>/config.json`
- Um **namespace RAG isolado** em MongoDB
- **Documentos de conhecimento** em `configs/<slug>/docs/`
- Opcionalmente, **chaves de acesso** para autenticação

---

## Estrutura de directorias

```
configs/
└── <slug>/
    ├── config.json          ← Configuração completa do tenant
    ├── eval-queries.json    ← Queries de avaliação RAG (opcional)
    └── docs/
        ├── *.md             ← Documentos de conhecimento (RAG)
        └── ...
```

---

## Schema completo de config.json

```json
{
  "slug": "string",

  "persona": {
    "name": "string",
    "systemPrompt": "string"
  },

  "llm": {
    "model": "gpt-4o-mini | gpt-4o | gpt-4-turbo | ...",
    "temperature": 0.0,
    "maxTokens": 3000
  },

  "rag": {
    "topK": 29,
    "namespace": "string",
    "minScore": 0.25
  },

  "tools": ["agenda"],

  "ui": {
    "logo": "/logos/<slug>.svg",
    "primaryColor": "#hex",
    "placeholder": "string",
    "displayName": "string"
  },

  "agent": {
    "enabled": true,
    "confidenceThreshold": 0.4,
    "memoryMaxTokens": 3000,
    "escalationIntent": "escalation",
    "fallbackIntent": "faq",
    "toolIntents": ["scheduling"],
    "triagePrompt": "string (opcional — substitui o prompt padrão de triage)",
    "triageModel": "string (opcional — modelo OpenAI usado só na chamada de triagem; sem isto usa-se llm.model — 2026-07-22)",
    "escalationPhone": "string (opcional — número de telefone para alertas de escalation via SMS)",
    "specialistOverlays": {
      "scheduling": "string (overlay adicionado ao systemPrompt no modo scheduling)",
      "faq": "string (opcional)",
      "complaint": "string (opcional)"
    },
    "intents": [
      { "name": "scheduling", "description": "string" },
      { "name": "faq",        "description": "string" },
      { "name": "complaint",  "description": "string" },
      { "name": "escalation", "description": "string" }
    ]
  },

  "notifications": {
    "appointmentConfirmed": "string (suporta {name} {date} {time} {id})",
    "slotAvailable":        "string (suporta {name} {date} {time})",
    "escalationAlert":      "string (suporta {tenant} {reasoning} {confidence} {intent} {preview})"
  },

  "publicChat": true,

  "secretHash": "string (bcrypt hash — quando definido, JWT é obrigatório para chat)",

  "roleSecretHashes": {
    "knowledge_manager": "string (bcrypt hash — acesso ao admin e base de conhecimento)",
    "super_admin": "string (bcrypt hash — acesso total)"
  }
}
```

---

## Campos obrigatórios vs opcionais

| Campo | Obrigatório | Notas |
|---|---|---|
| `slug` | ✅ | Deve corresponder ao nome da pasta em `configs/` |
| `persona.name` | ✅ | Nome do assistente exibido ao utilizador |
| `persona.systemPrompt` | ✅ | Define o comportamento base do assistente |
| `llm.*` | ✅ | Modelo, temperatura e max tokens |
| `rag.*` | ✅ | Namespace, topK e minScore |
| `ui.*` | ✅ | Logo, cor, placeholder e displayName |
| `tools` | ❌ | Lista de ferramentas activas. Omitir = sem ferramentas |
| `agent.*` | ❌ | Omitir = sem agent router (LLM directo com RAG) |
| `notifications.*` | ❌ | Templates de notificação SMS (Twilio) |
| `publicChat` | ❌ | Permite emissão de JWT anónimo para chat via `/api/auth/public-token/:tenant` |
| `secretHash` | ❌ | Recomendado para produção. Sem este campo, o tenant não fica público por omissão em produção |
| `roleSecretHashes.*` | ❌ | Hashes de acesso administrativo por role; ausência não concede privilégios automáticos em produção |

---

## Modelo de acesso e roles

### Compatibilidade local/dev (sem secretHash)
- Em desenvolvimento e testes, um tenant sem `secretHash` continua acessível
- Nesse modo de compatibilidade, o middleware atribui `super_admin` para suportar fluxos locais e testes legados
- Este comportamento não deve ser tratado como contrato de produção

### Tenant protegido (com secretHash)
- Chat requer token JWT obtido via `POST /auth/login` com o secret ou via auto-login `?key=<secret>` no cliente
- Login sem role explícita → papel `tenant_editor`
- Login com `role: knowledge_manager` ou `role: super_admin` exige o hash correspondente em `roleSecretHashes`
- Admin depende sempre de JWT válido para o tenant do URL

### Chat público controlado (`publicChat=true`)
- O cliente pode pedir um token anónimo em `POST /api/auth/public-token/:tenant`
- O token emitido usa `scope: public_chat`
- Esse token permite conversar no chat sem promover o actor a role administrativa
- O acesso continua isolado por tenant e por actor, incluindo histórico de sessão e feedback

### Produção
- Tenant sem `secretHash` não fica “público” por omissão
- Em `NODE_ENV=production`, o middleware devolve `503 NOT_CONFIGURED` para tenants não configurados
- Se o objectivo for exposição pública controlada, documentar explicitamente `publicChat` e validar o fluxo `/api/auth/public-token/:tenant`

### Hierarquia de roles
```
super_admin (3)
    │  acesso total
    ▼
knowledge_manager (2)
    │  admin, base de conhecimento, aprovação de documentos
    ▼
tenant_editor (1)
    │  apenas chat
```

---

## Gerar segredos de acesso

```bash
# Gerar chave de acesso ao chat (secretHash)
cd server
NODE_ENV=production npx tsx --tsconfig tsconfig.json scripts/create-secret.ts <slug>

# A chave gerada é o valor a usar no URL:
# https://demo.dominio.com/<slug>?key=<chave>

# Gerar password de admin (knowledge_manager)
node -e "require('bcryptjs').hash('PASS',12).then(h=>console.log(h))"
# Copiar o hash para config.json → roleSecretHashes.knowledge_manager

# Rodar chave (invalida todos os tokens activos)
NODE_ENV=production npx tsx --tsconfig tsconfig.json scripts/create-secret.ts <slug> --rotate
```

### Quando usar `publicChat`

Usar `publicChat=true` apenas quando o produto precisa de chat aberto sem secret manual para o utilizador final, mas ainda assim quer:

- emissão de JWT temporário pelo backend
- isolamento por tenant
- binding por actor/sessão
- bloqueio de acesso administrativo

Não usar `publicChat` como atalho para desligar autenticação em produção.

---

## Ingestão de documentos RAG

Os documentos em `configs/<slug>/docs/*.md` são processados:
1. Divididos em chunks (chunker.ts — paragraph-aware)
2. Embeddings gerados via OpenAI `text-embedding-3-small`
3. Armazenados em MongoDB com `namespace: slug`

```bash
# Ingerir todos os documentos de um tenant
cd server
NODE_ENV=production npx tsx --env-file=../.env --tsconfig tsconfig.json scripts/ingest-docs.ts <slug>

# Re-ingerir após adicionar/modificar documentos
# (o script apaga os chunks antigos e re-cria)
NODE_ENV=production npx tsx --env-file=../.env --tsconfig tsconfig.json scripts/ingest-docs.ts <slug>
```

### Formato dos documentos

- Ficheiros `.md` com Markdown estruturado
- Cabeçalhos (`##`, `###`) criam limites de chunk naturais
- Linguagem natural melhora a qualidade da busca semântica
- Evitar tabelas puras sem texto descritivo (baixa relevância semântica)

### Tabela de preços (via Admin)

A tabela de preços pode ser editada pelo admin web e é re-ingerida automaticamente:
1. Admin edita `PUT /knowledge/<slug>/prices`
2. Server gera markdown com linguagem natural:
   ```
   - Consulta de Cardiologia: Particular: 65€, ADSE: 40€, Seguro: 30€
   ```
3. Apaga chunks com `metadata.source === 'tabela-precos'`
4. Re-ingere o novo chunk

### Documentos via Admin (fluxo de aprovação)

1. Editor submete texto/ficheiro → `POST /knowledge/<slug>/docs`
2. Content scanner verifica prompt injection (7 padrões)
3. Chunks guardados como `status: 'draft'` (namespace normal, não visível no chat)
4. Knowledge manager revê → aprova (`/approve`) ou rejeita (`/reject`)
5. Aprovação: chunks movidos para `status: 'published'` + audit log

---

## Ferramentas disponíveis

| Tool key | Ficheiro | Capacidades |
|---|---|---|
| `agenda` | `tools/agenda.tool.ts` | `buscar_disponibilidade`, `reservar_consulta` (com unidade), `cancelar_consulta`, `consultar_minhas_consultas` (gate OTP), `enviar_otp`, `verificar_otp`, `consultar_minha_fila` (gate OTP), `cancelar_fila`, `listar_opcoes_agenda`, `calcular_data` |

### Activar ferramentas

```json
{
  "tools": ["agenda"],
  "agent": {
    "toolIntents": ["scheduling"]
  }
}
```

---

## Provisionamento básico local

Na branch `feat/whatsapp-audio`, o comando abaixo cria a configuração do tenant em `CONFIGS_DIR`,
uma pasta `docs/` vazia e um catálogo operacional vazio no MongoDB. **Esta implementação é local e
ainda não foi implantada em produção.**

Execute a partir da pasta `server`, com `.env` configurado e MongoDB acessível:

```bash
npm run tenant:provision -- \
  --slug clinica-br \
  --display-name "Clínica Brasil" \
  --currency BRL \
  --locale pt-BR \
  --phone-country-code 55
```

Todos os cinco argumentos são obrigatórios. A moeda deve ser suportada por `Intl` (ISO-4217); locale
e código telefónico são explícitos para evitar aplicar formatos e prefixos de outro país.

O provisionador **não** cria credenciais, utilizadores, unidades, especialidades, profissionais,
serviços, ofertas ou documentos RAG, e não ativa pagamentos (`payment.enabled=false`). O Admin
permite criar ofertas apenas quando as entidades correspondentes já existem no catálogo. Portanto,
este comando é uma base técnica, não um onboarding comercial pronto para clientes.

As ofertas são geridas em `/knowledge/:tenant/catalog/offers` por `knowledge_manager` ou role
superior. A API valida as referências no catálogo do mesmo tenant; desativar uma oferta também
cancela entradas pendentes/notificadas da waitlist relacionadas. O preço é apresentado conforme
`payment.currency` (ou EUR quando não definido) e `ui.locale`; moeda configurada inválida é erro,
nunca fallback silencioso.

## Criar um novo tenant — processo manual completo

```bash
# 1. Criar estrutura de directorias
mkdir -p configs/<slug>/docs

# 2. Criar config.json (copiar de demo e adaptar)
cp configs/demo/config.json configs/<slug>/config.json
# Editar: slug, persona, llm, rag.namespace, ui, tools, agent

# 3. Adicionar documentos de conhecimento
# configs/<slug>/docs/informacoes-gerais.md
# configs/<slug>/docs/servicos.md
# ... (todos os documentos relevantes)

# 4. Ingerir documentos
cd server
NODE_ENV=production npx tsx --env-file=../.env --tsconfig tsconfig.json scripts/ingest-docs.ts <slug>

# 5. Testar localmente
# Chat: http://localhost:5173/<slug>
# Admin: http://localhost:5173/<slug>/admin

# 6. Em produção: decidir modelo de acesso
#    - protegido: gerar secretHash
#    - público controlado: activar publicChat e validar /api/auth/public-token/:tenant

# 7. Se protegido, gerar secretHash
NODE_ENV=production npx tsx --tsconfig tsconfig.json scripts/create-secret.ts <slug>
pm2 reload demo-engine
```

### Checklist mínima para tenant de produção

- `slug` e `rag.namespace` coerentes
- `secretHash` presente para tenants protegidos
- `roleSecretHashes` configurado para roles administrativas necessárias
- `publicChat=true` apenas se o fluxo público controlado foi decidido explicitamente
- Nenhuma documentação interna a afirmar que “tenant sem secretHash = público em produção”

---

## Tenants actuais

| Slug | Descrição | Status | Observações |
|---|---|---|---|
| `cmp` | Grupo Saúde Plus — demo clínica | ✅ Produção | Semi-privado, 4 unidades, tabela de preços |
| `demo` | Demo genérico | ✅ Dev | Tenant de teste para desenvolvimento; não assumir exposição pública equivalente em produção |
| `win-trader` | Assistente de trading B3 | 🔧 Em desenvolvimento | Ferramentas de mercado |
| `clinica-demo` | Demo clínica alternativo | 🔧 Parcial | Base de conhecimento em construção |
