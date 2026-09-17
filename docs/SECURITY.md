# 🛡️ Security — Arquitectura e Políticas de Segurança

## Modelo de Segurança

O **LLM-RAG Engine** implementa uma estratégia de defesa em profundidade estruturada em **5 camadas**:

```text
Internet
    │
[1] Nginx + UFW          — Rate limit, TLS, headers, firewall
    │
[2] Express middleware   — Helmet, CORS, body limit, rate limiters
    │
[3] authenticate()       — JWT validation, tenant isolation, RBAC
    │
[4] Zod validation       — Input sanitization em todas as rotas
    │
[5] Domain logic         — Content scanner, audit log, no-show scorer
```

---

## Camada 1 — Infraestrutura e Rede

### Firewall (UFW)
```text
ALLOW  <VPS_SSH_PORT>/tcp   SSH (porta não-standard, key-only)
ALLOW  80/tcp      HTTP → redirect 301 para HTTPS
ALLOW  443/tcp     HTTPS
DENY   25/tcp      Mail (bloqueado)
DENY   3000/tcp    Next.js directo (bloqueado)
DENY   *           Tudo o resto
```

### Nginx
* `server_tokens off` — versão do servidor não exposta.
* TLS 1.2 / 1.3 apenas, ciphers modernos (Let's Encrypt `options-ssl-nginx.conf`).
* HSTS: `max-age=63072000; includeSubDomains; preload`.
* Origem canónica dos headers expostos no edge em produção: `Strict-Transport-Security`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`.
* Rate limit: `limit_req_zone 30r/min por IP`.

### SSH
* Porta não-standard (`<VPS_SSH_PORT>`).
* `PasswordAuthentication no` — acesso exclusivo por chave pública.
* `PermitRootLogin prohibit-password` — acesso root restrito a chave.

### Fail2ban Jails
| Jail | Alvo | Trigger | Ban |
| :--- | :--- | :--- | :--- |
| `sshd` | porta `<VPS_SSH_PORT>` | 5 falhas em 10min | 1h |
| `sshd-aggressive` | porta `<VPS_SSH_PORT>` | 3 falhas em 5min | 24h |
| `nginx-http-auth` | 80/443 | Padrão Nginx | Padrão |
| `demo-engine-auth` | `/api/auth/login` | 8 falhas em 5min | 2h |

### MongoDB
* `bindIp: 127.0.0.1` — acessível estritamente localmente.
* `authorization: enabled` — autenticação obrigatória.
* Utilizador de aplicação com permissões mínimas (`readWrite` na base `demo-engine`).

---

## Camada 2 — Express Middleware

### Helmet.js
Aplica automaticamente:
* `Content-Security-Policy`: `default-src 'self'`, sem inline JS.
* `X-DNS-Prefetch-Control`: `off`.
* `X-Download-Options`: `noopen`.
* `X-XSS-Protection`: `0` (CSP moderno é suficiente).

*Nota: Em `NODE_ENV=production`, o Helmet omite headers duplicados já injetados pelo Nginx edge para evitar conflitos.*

### CORS
```typescript
cors({ origin: env.CORS_ORIGIN })
// Em produção: https://demo.quantumtechwld.com
```

### Rate Limiters (Express)
| Rota | Limite | Janela | Mensagem de Erro |
| :--- | :--- | :--- | :--- |
| `/auth/*` | 5 req | 15 min | `RATE_LIMIT_EXCEEDED` |
| `/chat/*` | 60 req | 1 min | `RATE_LIMIT_EXCEEDED` |
| `/health` | 120 req | 1 min | `RATE_LIMIT_EXCEEDED` |
| Todas as outras | 120 req | 1 min | `RATE_LIMIT_EXCEEDED` |

* `trust proxy: 1` ativo — IP do cliente identificado corretamente via `X-Forwarded-For` do Nginx.
* Body limit: `express.json({ limit: '1mb' })` contra ataques de body flooding.

---

## Camada 3 — Autenticação e Autorização

### Configuração de JWT
| Parâmetro | Valor |
| :--- | :--- |
| Algoritmo | HS256 |
| Access Token TTL | 15 minutos |
| Refresh Token TTL | 7 dias |
| Segredos | 64 hex chars gerados via `openssl rand -hex 32` |
| Armazenamento no Cliente | `sessionStorage` (não `localStorage`) |

### Hierarquia de Roles (RBAC)
```text
super_admin (3)       — Acesso total ao sistema
knowledge_manager (2) — Admin de conteúdos e base de conhecimento
tenant_editor (1)     — Acesso exclusivo ao chat do tenant
```

### Middlewares e Regras de Segurança
* `authenticate()`: Valida JWT, isola o tenant e atribui o escopo (`authScope`).
* `requireRole()`: Bloqueia requisições caso a role do utilizador seja inferior à exigida (ex: `knowledge_manager` necessário para gerir documentos e aceder ao admin).
* **Verificação de Origem (`verifyOriginForPublicChat`)**: Reforço para limitar o uso de tokens públicos apenas a origens e domínios autorizados (`config.allowedOrigins`).
* **Binding de Sessão por Actor**: Vincula o `sessionId` ao `actorKey` derivado do token para prevenir hijacking de sessão.

---

## Camada 4 — Validação de Input (Zod)

Todos os `req.body` são validados estritamente com **Zod schemas** antes do processamento:

```typescript
export const ChatBodySchema = z.object({
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant']),  // 'system' bloqueado (SEC-002)
    content: z.string().min(1).max(4000), // Máximo 4000 caracteres por mensagem
  })).min(1).max(50),                     // Máximo 50 mensagens por pedido
  sessionId: z.string().optional(),
});
```

---

## Camada 5 — Lógica de Domínio e Content Scanner

### Content Scanner (Prompt Injection Protection)
Analisa submissões de documentos, mensagens de chat e contexto RAG antes de injetar no prompt do LLM.

**Padrões de Ataque Detetados (15+ regras com Normalização Unicode NFKD):**
1. `ignore previous instructions` / `disregard prior instructions`
2. `system prompt reference`
3. `you are now` (Role hijack) / `pretend to be` (Persona hijack)
4. `act as if no restrictions` / `from now on you will`
5. `jailbreak attempt` / `jailbreak mode` / `new persona assignment`
6. Inline scripts (`<script`, `javascript:`, `data:text`)
7. Remote markdown images e encurtadores de URL conhecidos (SEC-018 - Prevenção de exfiltração de dados).

### Audit Log e GDPR Compliance
* **Audit Logging**: Registo imutável de todas as aprovações, rejeições e operações sensíveis (`{ tenant, action, source, actor, details, createdAt }`).
* **Art. 17 GDPR (Direito ao Apagamento)**: Rota dedicada `DELETE /admin/:tenant/gdpr/:telefone` que elimina registos associados ao número de telefone em todas as coleções.
* **OTP / Twilio Verify**: Verificação em duas etapas via SMS antes de permitir acesso a dados de histórico ou marcações.

---

## 📊 Avaliação de Postura de Segurança e Ferramentas

| Categoria | Score | Estado |
| :--- | :---: | :--- |
| Infraestrutura / Rede | 9/10 | UFW, Nginx, Fail2ban ativos |
| Autenticação & Autorização | 8/10 | JWT de curta duração, RBAC estrito |
| Validação de Inputs | 9/10 | Schemas Zod em 100% das rotas |
| Prevenção de Injeção / RAG | 9/10 | Content Scanner com 15+ regras |
| Dados & GDPR | 8/10 | Purga Art. 17 e retenção com índices TTL |
| **Geral** | **8.6 / 10** | **Nível Empresarial** |

### Análise Estática (SAST)
* `npm audit`: Ativo no pipeline de CI (bloqueia em erros de severidade *high*).
* Semgrep & CodeQL: Configurados/integrados via GitHub Actions.
