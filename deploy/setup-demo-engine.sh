#!/bin/bash
# =============================================================================
# setup-demo-engine.sh — Deploy demo-engine no VPS HostGator (Ubuntu 22.04)
# Pré-requisito: ficheiros do projecto já copiados para /home/deploy/demo-engine
#
# Executar como root:  bash /home/deploy/demo-engine/deploy/setup-demo-engine.sh
# =============================================================================
set -euo pipefail

APP_USER="deploy"
APP_DIR="/home/deploy/demo-engine"
LOGS_DIR="/home/deploy/logs"
DOMAIN="demo.quantumtechwld.com"
EMAIL_CERTBOT="contato@quantumtechwld.com"
NGINX_CONF="/etc/nginx/sites-available/$DOMAIN"

echo ""
echo "======================================================================"
echo "  Demo Engine — Setup VPS"
echo "======================================================================"

# ─── 1. MongoDB ─────────────────────────────────────────────────────────────
echo ""
echo ">>> [1/8] MongoDB..."

if ! command -v mongod &>/dev/null; then
    echo "    Instalando MongoDB 7.0..."
    curl -fsSL https://www.mongodb.org/static/pgp/server-7.0.asc \
        | gpg -o /usr/share/keyrings/mongodb-server-7.0.gpg --dearmor

    echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-7.0.gpg ] \
https://repo.mongodb.org/apt/ubuntu jammy/mongodb-org/7.0 multiverse" \
        | tee /etc/apt/sources.list.d/mongodb-org-7.0.list

    apt-get update -q
    apt-get install -y mongodb-org
    systemctl enable mongod
    systemctl start mongod
    sleep 3
    echo "    MongoDB $(mongod --version | head -1) instalado."
else
    echo "    MongoDB já instalado — verificando estado..."
    systemctl start mongod 2>/dev/null || true
fi

# Configurar autenticação (só se ainda não estiver configurado)
if ! mongosh --quiet --eval "db.adminCommand('ping')" admin 2>/dev/null | grep -q ok; then
    echo "    ERRO: MongoDB não responde."
    exit 1
fi

# Verificar se autenticação já está activa
MONGO_AUTH=$(grep -E "^\s*authorization:" /etc/mongod.conf 2>/dev/null || echo "")
if [ -z "$MONGO_AUTH" ]; then
    echo "    Gerando passwords MongoDB..."
    DB_ADMIN_PASS=$(openssl rand -hex 20)
    DB_APP_PASS=$(openssl rand -hex 20)

    mongosh --quiet << MONGOEOF
use admin
db.createUser({
  user: 'mongoAdmin',
  pwd: '$DB_ADMIN_PASS',
  roles: [{ role: 'userAdminAnyDatabase', db: 'admin' }]
})
use demo-engine
db.createUser({
  user: 'demoengine',
  pwd: '$DB_APP_PASS',
  roles: [{ role: 'readWrite', db: 'demo-engine' }]
})
MONGOEOF

    # Activar auth + bind só ao localhost
    cat >> /etc/mongod.conf << MONGOCONF

security:
  authorization: enabled

net:
  bindIp: 127.0.0.1
MONGOCONF

    systemctl restart mongod
    sleep 2

    echo ""
    echo "    ╔══════════════════════════════════════════════════════════════╗"
    echo "    ║  GUARDAR ESTAS CREDENCIAIS DO MONGODB (não voltam a aparecer)"
    echo "    ║  Admin:  mongoAdmin / $DB_ADMIN_PASS"
    echo "    ║  App:    demoengine / $DB_APP_PASS"
    echo "    ╚══════════════════════════════════════════════════════════════╝"
    echo ""

    # Guardar temporariamente no .env para o passo seguinte
    echo "MONGODB_APP_PASS=$DB_APP_PASS" > /tmp/mongo_creds.tmp
else
    echo "    Autenticação MongoDB já configurada."
    DB_APP_PASS=$(grep MONGODB_APP_PASS /tmp/mongo_creds.tmp 2>/dev/null | cut -d= -f2 || echo "")
    if [ -z "$DB_APP_PASS" ]; then
        echo ""
        echo "    ⚠  Não foi possível recuperar a password MongoDB do ficheiro temp."
        echo "    ⚠  Edite manualmente /home/deploy/demo-engine/.env após o setup."
    fi
fi

# ─── 2. Node modules + Build ─────────────────────────────────────────────────
echo ""
echo ">>> [2/8] Instalando dependências e compilando..."

cd "$APP_DIR"

# Servidor
echo "    → server npm ci..."
cd "$APP_DIR/server"
npm ci --omit=dev --prefer-offline 2>&1 | tail -3
npm run build 2>&1 | tail -5

# Cliente
echo "    → client npm ci + vite build..."
cd "$APP_DIR/client"
npm ci --prefer-offline 2>&1 | tail -3
npm run build 2>&1 | tail -5

cd "$APP_DIR"

# ─── 3. Ficheiro .env ────────────────────────────────────────────────────────
echo ""
echo ">>> [3/8] Gerando .env de produção..."

JWT_ACCESS=$(openssl rand -hex 32)
JWT_REFRESH=$(openssl rand -hex 32)
DB_APP_PASS_ENV=${DB_APP_PASS:-"VER_MONGODB_SETUP_MANUAL"}

cat > "$APP_DIR/.env" << ENV
NODE_ENV=production
PORT=3001
HOST=127.0.0.1
MONGODB_URI=mongodb://demoengine:${DB_APP_PASS_ENV}@127.0.0.1:27017/demo-engine?authSource=demo-engine
OPENAI_API_KEY=SUBSTITUIR_COM_API_KEY_OPENAI
OPENAI_EMBEDDING_MODEL=text-embedding-3-small
OPENAI_CHAT_MODEL=gpt-4o-mini
CORS_ORIGIN=https://${DOMAIN}
CONFIGS_DIR=${APP_DIR}/configs
JWT_ACCESS_SECRET=${JWT_ACCESS}
JWT_REFRESH_SECRET=${JWT_REFRESH}
JWT_ACCESS_EXPIRES_IN=15m
JWT_REFRESH_EXPIRES_IN=7d
MONGODB_VECTOR_INDEX=
NOTIFICATIONS_ENABLED=false
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_SMS_FROM=
ENV

chmod 600 "$APP_DIR/.env"
chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
echo "    .env criado (600 — só o dono pode ler)."
echo ""
echo "    ⚠  EDITAR OBRIGATÓRIO: OPENAI_API_KEY em $APP_DIR/.env"

WATCHDOG_DIR="/etc/demo-engine"
WATCHDOG_ENV_FILE="$WATCHDOG_DIR/watchdog.env"
mkdir -p "$WATCHDOG_DIR"

if [ ! -f "$WATCHDOG_ENV_FILE" ]; then
    cat > "$WATCHDOG_ENV_FILE" << WATCHDOGENV
RESEND_API_KEY=
ALERT_EMAIL=
FROM_EMAIL=noreply@${DOMAIN}
WATCHDOGENV
    chmod 600 "$WATCHDOG_ENV_FILE"
    echo "    watchdog.env criado em $WATCHDOG_ENV_FILE (preencher antes de activar alertas email)."
else
    chmod 600 "$WATCHDOG_ENV_FILE"
fi

# ─── 4. Directório de logs ────────────────────────────────────────────────────
echo ""
echo ">>> [4/8] Directórios de logs..."
mkdir -p "$LOGS_DIR"
chown -R "$APP_USER:$APP_USER" "$LOGS_DIR"
mkdir -p /var/log/demo-engine
chown -R "$APP_USER:$APP_USER" /var/log/demo-engine

# ─── 5. Nginx ─────────────────────────────────────────────────────────────────
echo ""
echo ">>> [5/8] Configurando Nginx..."

# Adicionar zone de rate-limit ao nginx.conf principal (se não existir)
if ! grep -q "zone=demo_api" /etc/nginx/nginx.conf; then
    sed -i '/http {/a\\n\t# Rate limit — demo-engine\n\tlimit_req_zone $binary_remote_addr zone=demo_api:10m rate=30r/m;' \
        /etc/nginx/nginx.conf
    echo "    Zone demo_api adicionada ao nginx.conf."
fi

# Desactivar server_tokens (esconder versão nginx)
if ! grep -q "server_tokens off" /etc/nginx/nginx.conf; then
    sed -i '/http {/a\\tserver_tokens off;' /etc/nginx/nginx.conf
fi

# Copiar config do site a partir da baseline versionada
sed \
    -e "s|demo.quantumtechwld.com|$DOMAIN|g" \
    -e "s|/home/deploy/demo-engine|$APP_DIR|g" \
    deploy/nginx.conf > "$NGINX_CONF"

ln -sf "$NGINX_CONF" "/etc/nginx/sites-enabled/$DOMAIN"
nginx -t && systemctl reload nginx
echo "    Nginx baseline configurado para $DOMAIN."

# ─── 6. SSL (Let's Encrypt) ──────────────────────────────────────────────────
echo ""
echo ">>> [6/8] Certificado SSL (Let's Encrypt)..."

if ! command -v certbot &>/dev/null; then
    apt-get install -y certbot python3-certbot-nginx
fi

certbot --nginx \
    -d "$DOMAIN" \
    --non-interactive \
    --agree-tos \
    --email "$EMAIL_CERTBOT" \
    --redirect

echo "    SSL configurado. Renovação automática activa."

# ─── 7. Fail2ban — jail para API ─────────────────────────────────────────────
echo ""
echo ">>> [7/8] Fail2ban — protecção extra..."

cat > /etc/fail2ban/jail.d/demo-engine.conf << F2B
[nginx-demo-engine-auth]
enabled  = true
port     = http,https
filter   = nginx-demo-engine-auth
logpath  = /var/log/nginx/demo-engine.access.log
maxretry = 10
findtime = 300
bantime  = 3600

[nginx-http-auth]
enabled = true
F2B

cat > /etc/fail2ban/filter.d/nginx-demo-engine-auth.conf << F2BFILTER
[Definition]
failregex = ^<HOST> .* "POST /api/auth/login .* 40[01]
ignoreregex =
F2BFILTER

systemctl reload fail2ban 2>/dev/null || systemctl restart fail2ban
echo "    Fail2ban: 10 tentativas falhadas em /api/auth/login → ban 1 hora."

# ─── 8. PM2 ──────────────────────────────────────────────────────────────────
echo ""
echo ">>> [8/8] PM2 — iniciar processo..."

# Garantir propriedade dos ficheiros
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

su -s /bin/bash "$APP_USER" -c "
cd $APP_DIR
pm2 start deploy/ecosystem.config.cjs --env production --name demo-engine 2>/dev/null \
  || pm2 reload deploy/ecosystem.config.cjs --env production
pm2 save
"

# ─── Resumo final ─────────────────────────────────────────────────────────────
echo ""
echo "======================================================================"
echo "  Setup concluído!"
echo ""
echo "  ⚠  PASSOS OBRIGATÓRIOS ANTES DE USAR:"
echo ""
echo "  1. Adicionar OPENAI_API_KEY:"
echo "     nano $APP_DIR/.env"
echo "     pm2 reload demo-engine"
echo ""
echo "  2. Configurar alertas operacionais (opcional mas recomendado):"
echo "     nano $WATCHDOG_ENV_FILE"
echo "     ← preencher RESEND_API_KEY e ALERT_EMAIL"
echo ""
echo "  3. Ingerir documentos RAG:"
echo "     su - deploy"
echo "     cd $APP_DIR"
echo "     NODE_ENV=production node server/dist/scripts/ingest-docs.js cmp"
echo ""
echo "  4. Gerar chave de acesso ao chat (demo key):"
echo "     NODE_ENV=production npx tsx server/scripts/create-secret.ts cmp"
echo "     ← GUARDAR a chave gerada: é o ?key= do URL de demo"
echo ""
echo "  5. Gerar password do admin e adicionar ao config:"
echo "     node -e \"const b=require('bcryptjs');b.hash('SUA_PASS_ADMIN',12).then(h=>console.log(h))\""
echo "     nano $APP_DIR/configs/cmp/config.json"
echo "     ← Adicionar em roleSecretHashes.knowledge_manager"
echo "     pm2 reload demo-engine"
echo ""
echo "  URL demo: https://$DOMAIN/cmp?key=<chave_gerada>"
echo "  URL admin: https://$DOMAIN/cmp/admin"
echo "======================================================================"
