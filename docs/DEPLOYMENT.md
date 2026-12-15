# Guia de Deployment — HostGator VPS (sem Docker)

## Arquitectura de produção

```
Internet (80/443)
    │
    ▼
[UFW Firewall] — bloqueia tudo excepto 22, 80, 443
    │
    ▼
[Nginx] — HTTPS (Let's Encrypt) + proxy + static files
    │                                │
    ├─ /                             ├─ client/dist/ (React build)
    └─ /api/*  ──────────────────────► Node.js :3001 (PM2)
                                              │
                                              └─ MongoDB :27017 (127.0.0.1 only)
```

---

## Pré-requisitos

- VPS Ubuntu 22.04 LTS (HostGator)
- Acesso root via SSH
- Subdomínio DNS apontado para o IP do VPS: `demo.saude-plus.pt → IP_DO_VPS`
- Conta OpenAI com API key

---

## 1. Acesso e actualizações iniciais

```bash
ssh root@IP_DO_VPS

apt update && apt upgrade -y
apt install -y curl git build-essential
```

---

## 2. Firewall (UFW)

```bash
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp        # SSH
ufw allow 80/tcp        # HTTP (redirect para HTTPS)
ufw allow 443/tcp       # HTTPS
ufw enable
ufw status
```

> **CRÍTICO**: A porta 27017 (MongoDB) NUNCA deve ser aberta ao exterior.

---

## 3. Fail2ban (protecção SSH brute-force)

```bash
apt install -y fail2ban
systemctl enable fail2ban
systemctl start fail2ban
```

---

## 4. Node.js 20 via NodeSource

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt install -y nodejs
node -v   # deve mostrar v20.x.x
```

---

## 5. PM2 (process manager)

```bash
npm install -g pm2
pm2 startup systemd   # seguir as instruções que aparecem
```

---

## 6. MongoDB Community Edition

```bash
# Importar chave GPG
curl -fsSL https://www.mongodb.org/static/pgp/server-7.0.asc | gpg -o /usr/share/keyrings/mongodb-server-7.0.gpg --dearmor

# Adicionar repositório
echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-7.0.gpg ] \
  https://repo.mongodb.org/apt/ubuntu jammy/mongodb-org/7.0 multiverse" \
  | tee /etc/apt/sources.list.d/mongodb-org-7.0.list

apt update && apt install -y mongodb-org
systemctl enable mongod
systemctl start mongod
```

### Configurar autenticação MongoDB

```bash
mongosh
```

```js
// Dentro do mongosh
use admin
db.createUser({
  user: 'mongoAdmin',
  pwd: 'STRONG_ADMIN_PASS',   // substituir
  roles: [{ role: 'userAdminAnyDatabase', db: 'admin' }]
})

use demo-engine
db.createUser({
  user: 'demoengine',
  pwd: 'STRONG_DB_PASS',      // substituir (usar na MONGODB_URI do .env)
  roles: [{ role: 'readWrite', db: 'demo-engine' }]
})
exit
```

Activar autenticação:
```bash
# Em /etc/mongod.conf, adicionar:
security:
  authorization: enabled

# Garantir que só aceita ligações locais:
net:
  bindIp: 127.0.0.1

systemctl restart mongod
```

---

## 7. Nginx

```bash
apt install -y nginx
```

Adicionar a zone de rate-limit ao bloco `http {}` em `/etc/nginx/nginx.conf`:
```nginx
http {
    # ... existente ...
    limit_req_zone $binary_remote_addr zone=demo_api:10m rate=30r/m;
}
```

Copiar a config do site:
```bash
cp /var/www/demo-engine/deploy/nginx.conf /etc/nginx/sites-available/demo.saude-plus.pt
# Editar e substituir "demo.saude-plus.pt" pelo subdomínio real
nano /etc/nginx/sites-available/demo.saude-plus.pt

ln -s /etc/nginx/sites-available/demo.saude-plus.pt /etc/nginx/sites-enabled/
nginx -t          # validar config
systemctl reload nginx
```

---

## 8. SSL com Let's Encrypt (Certbot)

```bash
apt install -y certbot python3-certbot-nginx

certbot --nginx -d demo.saude-plus.pt

# Renovação automática (já configurada pelo certbot, verificar)
systemctl status certbot.timer
```

---

## 9. Clonar e preparar o projecto

```bash
mkdir -p /var/www
cd /var/www
git clone <URL_DO_REPOSITORIO> demo-engine
cd demo-engine
```

### Configurar variáveis de ambiente

```bash
cp deploy/.env.production.example .env
nano .env    # preencher todos os valores
```

**Gerar JWT secrets seguros:**
```bash
openssl rand -hex 32   # copiar para JWT_ACCESS_SECRET
openssl rand -hex 32   # copiar para JWT_REFRESH_SECRET (deve ser diferente)
```

---

## 10. Build do servidor (TypeScript → JavaScript)

```bash
cd /var/www/demo-engine/server
npm ci --omit=dev
npm run build     # gera server/dist/
cd ..
```

---

## 11. Build do cliente (React → estáticos)

```bash
cd /var/www/demo-engine/client
npm ci
VITE_API_TARGET=http://127.0.0.1:3001 npm run build   # gera client/dist/
cd ..
```

---

## 12. Ingerir documentos no RAG

```bash
cd /var/www/demo-engine
NODE_ENV=production node server/dist/scripts/ingest-docs.js cmp
```

---

## 13. Configurar acesso do tenant (chat público ou semi-privado + admin)

### Opção A — Chat público

Se `config.publicChat=true`, o cliente deve pedir um token anónimo ao backend antes de chamar `POST /chat/:tenant`:

```bash
curl -X POST https://demo.saude-plus.pt/api/auth/public-token/cmp
# Resposta esperada: {"accessToken":"..."}
```

Este token emite apenas `scope: public_chat`. Não substitui credenciais admin e não concede acesso a rotas internas.

### Opção B — Chat semi-privado por chave demo

O script `create-secret` gera automaticamente uma chave aleatória segura e guarda o hash bcrypt no `config.json`:

```bash
cd /var/www/demo-engine
# Gera a chave de acesso ao chat (secretHash no config.json do tenant)
NODE_ENV=production npx tsx server/scripts/create-secret.ts cmp

# ╔══════════════════════════════════════════════════════╗
# ║  GUARDAR ESTA CHAVE — é a ?key= para o URL de demo  ║
# ╚══════════════════════════════════════════════════════╝
# Exemplo de URL gerado:  https://demo.saude-plus.pt/cmp?key=csp_live_abc123...
```

**Gerar a password de administrador** (para acesso ao painel admin):
```bash
node -e "
const bcrypt = require('bcryptjs');
bcrypt.hash('ADMIN_PASSWORD_AQUI', 12).then(h => console.log(h));
"
```

Adicionar manualmente ao `configs/cmp/config.json`:
```json
{
  "roleSecretHashes": {
    "knowledge_manager": "$2b$12$HASH_GERADO_ACIMA"
  }
}
```

---

## 14. Iniciar com PM2

```bash
cd /var/www/demo-engine
mkdir -p /var/log/demo-engine

pm2 start deploy/ecosystem.config.cjs --env production
pm2 save    # guardar para arranque automático
pm2 status  # verificar que está running
# Esperado: demo-engine (online) + demo-engine-reminders (stopped/cron) + demo-engine-payment-expiry (stopped/cron)

# ⚠️ Após o primeiro deploy com o módulo de pagamento: remover índice MongoDB antigo
# (ver docs/adr/012-payment-provider-adapter.md — GAP-26)
# ssh -p <VPS_SSH_PORT> root@<VPS_IP> \
#   "mongosh \$MONGODB_URI --eval 'db.appointments.dropIndex(\"uniq_active_appointment_slot_per_tenant\")'"
```

---

## 15. Verificação final

```bash
# API saudável
curl https://demo.saude-plus.pt/api/health

# Sem portas expostas indevidamente
ss -tlnp | grep -E '27017|3001'
# → NENHUMA deve estar a escutar em 0.0.0.0

# Node deve escutar apenas no loopback
ss -tlnp | grep 127.0.0.1:3001

# Firewall
ufw status
```

---

## URLs de acesso após deploy

| URL | Acesso |
|-----|--------|
| `https://demo.saude-plus.pt/cmp` | Chat público quando `publicChat=true` |
| `https://demo.saude-plus.pt/cmp?key=csp_live_...` | Chat semi-privado quando o tenant usa `secretHash` |
| `https://demo.saude-plus.pt/cmp/admin` | Admin (requer password) |

---

## Actualizações do código

> ⚠️ **REGRA CRÍTICA — `config.json` do tenant NUNCA pode ser uploaded localmente**
> O VPS tem `secretHash` e `roleSecretHashes` ausentes no repositório local.
> Fazer upload de `configs/<slug>/config.json` local **destrói as credenciais de produção**.
>
> Para alterar config de tenant: fazer SSH e editar directamente com `nano`, ou
> descarregar do VPS → editar → re-upload. Ver `AGENTS.md` para comandos exactos.

### Checklist pré-deploy (executar sempre antes de qualquer deploy)

```bash
# 1. config.json local sem secretHash
node -e "const c=JSON.parse(require('fs').readFileSync('configs/cmp/config.json','utf8'));if(c.secretHash){console.error('❌ secretHash presente — NÃO fazer deploy!');process.exit(1);}console.log('✅ config.json seguro');"

# 2. Testes do servidor verdes
cd server && npx vitest run
# Esperado antes de produção: suite completa verde (contagem canónica em docs/project-context.md; confirmado 2026-07-29: 51 ficheiros, 974 testes, 0 falhas)

# 3. TypeScript sem erros
cd server && npx tsc --noEmit && cd ../client && npx tsc --noEmit

# 4. JWT secrets no VPS configurados e não são os valores default
ssh -p <VPS_SSH_PORT> root@<VPS_IP> "grep -E 'JWT_(ACCESS|REFRESH)_SECRET' /home/deploy/demo-engine/.env | wc -l"
# Esperado: 2 (ambas as variáveis definidas com 64 chars cada — openssl rand -hex 32)
```

> **Nota:** Este guia usa `git pull` no VPS para actualizações. Alternativa: build local + SCP (ver `AGENTS.md` para o workflow actual).

```bash
cd /var/www/demo-engine
git pull

# Rebuild servidor
cd server && npm ci --omit=dev && npm run build && cd ..

# Rebuild cliente
cd client && npm ci && npm run build && cd ..
```

```bash
# OBRIGATÓRIO após SCP do client — sem este passo o Nginx retorna HTTP 500
ssh -p <VPS_SSH_PORT> root@<VPS_IP> \
  "chmod -R 755 /home/deploy/demo-engine/client/dist && \
   chown -R www-data:www-data /home/deploy/demo-engine/client/dist"
```
> **Porquê é obrigatório:** SCP envia ficheiros com owner `root`. O Nginx corre como `www-data`
> e retorna `Permission denied` (HTTP 500) se não tiver permissão de leitura.

> ⚠️ **Armadilha conhecida (já aconteceu 3× — ver `AGENTS.md`, Incidente 3):** `scp -r dist` para
> um `client/dist` remoto que **já existe** não sobrescreve — cria `client/dist/dist/` aninhado e
> o deploy "corre sem erro" sem actualizar nada. Depois de qualquer SCP do client, confirmar por
> SSH que não existe uma pasta `dist` dentro do destino (`ls -la .../client/dist/`) e validar com
> `curl` que o bundle (`assets/index-*.js`) mudou de facto antes de considerar o deploy concluído.

```bash
# Reiniciar processo Node.js
pm2 reload demo-engine

# Recarregar Nginx (se mudou nginx.conf)
nginx -t && systemctl reload nginx
```

---

## Checklist de segurança

### Servidor
- [x] UFW activo: só portas 22, 80, 443 abertas
- [x] Fail2ban activo (protecção SSH)
- [x] MongoDB só escuta em 127.0.0.1
- [x] MongoDB com autenticação activada
- [x] SSH com key-based auth (desactivar password auth em `/etc/ssh/sshd_config`: `PasswordAuthentication no`)

### Aplicação
- [x] `NODE_ENV=production` (sem stack traces nos erros)
- [x] JWT secrets únicos e gerados com `openssl rand -hex 32`
- [x] Chat protegido com `secretHash` (chave demo)
- [x] Chat público, quando activo por tenant, usa `POST /api/auth/public-token/:tenant` com `scope: public_chat`
- [x] Admin protegido com `roleSecretHashes.knowledge_manager` (password separada)
- [x] Demo users (tenant_editor) não acedem a rotas admin (requireRole knowledge_manager)
- [x] CORS restrito ao domínio de produção
- [x] Helmet.js activo para CSP e hardening aplicacional; headers de edge normalizados no Nginx
- [x] Rate limiting: 5 req/15min em /auth, 60 req/min em /chat, 120 req/min geral (incluindo `/health`)
- [x] Body limit 1 MB por request
- [x] Validação Zod em todos os inputs de API
- [x] Content scanner para prompt injection em documentos

### Nginx
- [x] HTTPS com TLS 1.2/1.3 (Let's Encrypt)
- [x] HSTS com preload (63 dias)
- [x] Cabeçalhos de segurança adicionais
- [x] Rate limiting na camada Nginx (complementar ao Express)
- [x] Ficheiros sensíveis bloqueados (.env, .git, .ts, config.json)
- [x] Gzip activo
- [x] Cache longo para assets imutáveis (JS/CSS com hash)

### Manutenção
- [ ] Backups MongoDB configurados (mongodump cron diário)
- [ ] Monitoração de logs: `pm2 logs demo-engine --lines 100`
- [ ] Renovação automática SSL: `certbot renew --dry-run`
- [ ] Actualizações de segurança do SO: `apt upgrade` mensal

---

## Rotação de chave demo

Quando precisar de alterar a chave de demonstração (ex: fim de ciclo de demos):

```bash
cd /var/www/demo-engine
NODE_ENV=production npx tsx server/scripts/create-secret.ts cmp --rotate
# --rotate também revoga todos os tokens activos
pm2 reload demo-engine
```

O novo URL de demo será partilhado com os novos clientes.

---

## Google Calendar por profissional — preparação de OAuth

> **Estado:** a implementação existe no código e os testes focados passam. Esta secção é uma
> preparação controlada; o Google OAuth, o callback, o keyring e o fluxo real ainda não estão
> configurados nem validados em produção.

### Pré-condições

- O tenant configurado tem `timezone` IANA válido.
- Todos os profissionais a ligar existem no catálogo operacional e estão activos.
- O Nginx serve HTTPS e encaminha `/integrations/google-calendar/callback`.
- Existe uma conta Google Cloud para criar um OAuth 2.0 Web Application client.
- Os testes de calendário focados passam na worktree candidata.

### Configuração Google

Configure no OAuth client:

- Authorized redirect URI exacta:
  `https://<public-host>/integrations/google-calendar/callback`
- Scopes solicitados pelo servidor:
  `openid`
  `email`
  `https://www.googleapis.com/auth/calendar.events`

O servidor implementado usa Authorization Code + PKCE, state com TTL de 10 minutos e um
refresh token por profissional. Não usa OAuth sem PKCE nem Service Account/domain-wide
delegation.

No servidor, defina apenas os nomes abaixo em `.env` ou no mecanismo seguro de secrets:

```dotenv
GOOGLE_CALENDAR_CLIENT_ID=<oauth-web-client-id>
GOOGLE_CALENDAR_CLIENT_SECRET=<oauth-web-client-secret>
GOOGLE_CALENDAR_REDIRECT_URI=https://<public-host>/integrations/google-calendar/callback
GOOGLE_CALENDAR_ENCRYPTION_KEYS={"v1":"<base64-32-byte-key>"}
GOOGLE_CALENDAR_ENCRYPTION_PRIMARY_KEY_ID=v1
```

NUNCA adicionar IDs, client secrets ou chaves reais ao Git ou aos ficheiros `.env.example`.
NUNCA reutilizar uma JWT secret, Stripe secret ou outra chave como chave AES.

Gerar uma chave AES-256 (32 bytes) sem imprimir o resultado num ficheiro versionado:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Gerar um objeto JSON de keyring inicial:

```bash
node -e "const c=require('crypto'); console.log(JSON.stringify({v1:c.randomBytes(32).toString('base64')}))"
```

`GOOGLE_CALENDAR_ENCRYPTION_KEYS` aceita um JSON com vários IDs. Cada ID pode conter só
letras, números, `.`, `_` ou `-` e cada valor deve ser canonical base64 de exactamente
32 bytes.

Exemplo seguro de formato, não de chave real:

```json
{
  "v1": "<base64-de-32-bytes>",
  "v2": "<outra-base64-de-32-bytes>"
}
```

### Rotação do keyring

1. Gerar uma nova chave com o comando acima.
2. Adicionar a nova chave ao JSON existente e manter todas as chaves antigas.
3. Mudar `GOOGLE_CALENDAR_ENCRYPTION_PRIMARY_KEY_ID` para o novo ID.
4. Reiniciar o servidor.
5. Verificar novas ligações: os novos refresh tokens devem cifrar com o novo ID.
6. Remover uma chave antiga só depois de confirmar que nenhum refresh token ainda a usa.

Não existe migração automática nem re-encriptação automática. Uma chave antiga só pode ser
removida depois de migrar/reautorizar todos os profissionais afectados ou apagar
definitivamente as ligações antigas. Perder uma chave usada por uma ligação torna esse refresh
token ilegível e exige nova autorização desse profissional.

### Enablement do tenant

Por omissão, os eventos usam `Consulta` e não incluem nome/telefone na descrição.
Para um tenant que tenha aprovado explicitamente a inclusão desses dados:

```json
{
  "googleCalendar": {
    "includePatientDetailsInDescription": true
  }
}
```

O default efectivo é `false`: omitir o campo ou usar `false` não inclui nome/telefone.
`timezone` do tenant continua obrigatório para o fluxo OAuth e sincronização.

### Rotas e fluxo de verificação

```bash
# 1. Através do painel admin autenticado, iniciar:
curl -X POST \
  -H "Authorization: Bearer <admin-access-token>" \
  "https://<public-host>/admin/<tenant>/calendar/professionals/<professionalId>/connect"
```

A resposta contém `authorizationUrl`. Abrir esse URL no browser, dar consentimento na conta
Google e aguardar o redirect.

Verificar estado:

```bash
curl \
  -H "Authorization: Bearer <admin-access-token>" \
  "https://<public-host>/admin/<tenant>/calendar/professionals/<professionalId>"
```

Resposta esperada para ligação: `data.connected=true` com email da conta e estado ligado.
O callback real é
`GET https://<public-host>/integrations/google-calendar/callback?code=<code>&state=<state>`;
não deve ser chamado manualmente: o callback válido é servido pelo fluxo OAuth.

Os erros redirecionam com 303 para
`/<tenant>/admin?googleCalendar=error&professionalId=<professionalId>`. Sucesso redireciona
para `/<tenant>/admin?googleCalendar=connected&professionalId=<professionalId>`.

Validação mínima antes de considerar a feature activa:

```bash
cd /var/www/demo-engine
npm --prefix server test
npm --prefix server run build
curl -fsS "https://<public-host>/api/health"
pm2 logs demo-engine --lines 100 --nostream | grep -i "calendar"
```

Confirmar manualmente:

- a ligação aparece no painel como connected;
- uma marcação cria um evento com título `Consulta`;
- sem opt-in, nome/telefone não aparecem no evento;
- cancelamento/movimento produz a operação Calendar esperada;
- falha controlada do Google não impede a criação da marcação MongoDB.

### Rollback

1. Remover/revogar o cliente OAuth no Google Cloud se a autorização não deve continuar.
2. Desligar os profissionais pela UI ou pela rota:

```bash
curl -X DELETE \
  -H "Authorization: Bearer <admin-access-token>" \
  "https://<public-host>/admin/<tenant>/calendar/professionals/<professionalId>"
```

3. Remover temporariamente as cinco variáveis Google do ambiente seguro.
4. Reiniciar o servidor:

```bash
pm2 reload demo-engine --update-env
pm2 status
curl -fsS "https://<public-host>/api/health"
```

Sem configuração, as rotas de ligação retornam `503 CALENDAR_NOT_CONFIGURED`; o worker entra
em espera por configuração. Os documentos MongoDB existentes podem ser mantidos, mas não serão
processados enquanto as variáveis estiverem ausentes.

## Estado actual do VPS (2026-07-14)

### Serviços em execução
```bash
# PM2
pm2 status
# demo-engine   │ online │ 0 restarts
# pm2-health    │ cron (watchdog)

# Health check
curl https://demo.quantumtechwld.com/api/health
# → {"status":"ok","services":{"db":"connected"}}
```

### Rede e headers activos
- Node.js de produção escuta em `127.0.0.1:3001` atrás do Nginx.
- A normalização de headers de browser no edge já está activa no Nginx.
- O Helmet na app Node continua responsável por CSP e hardening aplicacional sem duplicar headers canónicos do edge.

### Variáveis de ambiente configuradas
```bash
NODE_ENV=production
NOTIFICATIONS_ENABLED=true        # SMS activos
OTP_ENABLED=true                  # Verificação obrigatória para marcação
TWILIO_ACCOUNT_SID=ACc64379...    # Conta Twilio paga
TWILIO_AUTH_TOKEN=...             # Novo token (regenerado 2026-07-12)
TWILIO_SMS_FROM=+13502210335      # Número Twilio (E.164)
TWILIO_VERIFY_SERVICE_SID=VA10c883...  # Serviço Verify para OTP
# — Stripe (pagamento) — necessário quando qualquer tenant tiver payment.enabled=true
# STRIPE_SECRET_KEY=sk_live_...       # Chave Stripe (sk_test_... em sandbox)
# STRIPE_WEBHOOK_SECRET=whsec_...     # Segredo de assinatura do webhook Stripe
# APP_BASE_URL=https://demo.quantumtechwld.com  # URL base para success_url/cancel_url do checkout
```

### URLs de produção
| URL | Acesso |
|---|---|
| `https://demo.quantumtechwld.com/cmp` | Chat público quando `publicChat=true` |
| `https://demo.quantumtechwld.com/cmp?key=csp_live_3a025a4...` | Chat semi-privado quando o tenant usa `secretHash` |
| `https://demo.quantumtechwld.com/cmp/admin` | Admin (password separada) |
| `https://demo.quantumtechwld.com/api/health` | Health check |

### Twilio — configuração actual
- Conta: paga (sem restrições Trial)
- Geo permissions: Portugal (+351) activadas
- SMS de confirmação de consulta: funcionando ✅
- SMS de lembrete (proactivo): funcionando ✅
- OTP via Twilio Verify: funcionando ✅

### Comandos frequentes no VPS
```bash
ssh -p <VPS_SSH_PORT> root@<VPS_IP>

# Ver logs recentes
tail -f /var/log/demo-engine/access.log | grep -v "request completed"

# Recarregar servidor (graceful)
pm2 reload demo-engine --update-env

# Estado detalhado
pm2 show demo-engine

# Backup manual MongoDB
/usr/local/bin/demo-engine-backup.sh
```
