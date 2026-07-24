#!/bin/bash
# =============================================================================
# Demo Engine — Watchdog com notificações por email
# Cron: */5 * * * * /usr/local/bin/demo-engine-watchdog.sh >> /var/log/demo-engine/watchdog.log 2>&1
# =============================================================================
set -euo pipefail

HEALTH_URL="https://demo.quantumtechwld.com/api/health"
DISK_THRESHOLD=85
SSL_WARN_DAYS=14
DOMAIN="demo.quantumtechwld.com"
WATCHDOG_ENV_FILE="${WATCHDOG_ENV_FILE:-/etc/demo-engine/watchdog.env}"

if [ -f "$WATCHDOG_ENV_FILE" ]; then
    # shellcheck disable=SC1090
    . "$WATCHDOG_ENV_FILE"
fi

RESEND_API_KEY="${RESEND_API_KEY:-}"
ALERT_EMAIL="${ALERT_EMAIL:-}"
FROM_EMAIL="${FROM_EMAIL:-noreply@quantumtechwld.com}"

ts() { date '+%Y-%m-%d %H:%M:%S'; }

# Envia email via Resend API
send_alert() {
    local subject="$1"
    local body="$2"

    if [ -z "$RESEND_API_KEY" ] || [ -z "$ALERT_EMAIL" ]; then
        echo "$(ts) [WARN] Alerta nao enviado: RESEND_API_KEY/ALERT_EMAIL nao configurados"
        return 0
    fi

    curl -s -X POST https://api.resend.com/emails \
        -H "Authorization: Bearer $RESEND_API_KEY" \
        -H "Content-Type: application/json" \
        -d "{\"from\":\"$FROM_EMAIL\",\"to\":[\"$ALERT_EMAIL\"],\"subject\":\"[demo-engine] $subject\",\"text\":\"$body\nTimestamp: $(ts)\nServidor: $DOMAIN\"}" \
        > /dev/null 2>&1
}

# ── 1. API Health check ──────────────────────────────────────────────────────
HTTP_CODE=$(curl -s -o /tmp/health_resp.json -w '%{http_code}' --max-time 10 "$HEALTH_URL" 2>/dev/null || echo "000")

if [ "$HTTP_CODE" = "200" ]; then
    DB_STATUS=$(python3 -c "import json; d=json.load(open('/tmp/health_resp.json')); print(d.get('services',{}).get('db','?'))" 2>/dev/null || echo "?")
    echo "$(ts) [OK] API healthy | DB: $DB_STATUS"
elif [ "$HTTP_CODE" = "503" ]; then
    echo "$(ts) [ALERTA] API degradada — MongoDB em baixo"
    send_alert "ALERTA: MongoDB em baixo" "O endpoint /health retornou 503 (MongoDB desligado). A tentar auto-recuperacao: systemctl restart mongod."
    systemctl restart mongod 2>/dev/null && sleep 5 && pm2 reload demo-engine 2>/dev/null \
        && echo "$(ts) [AUTO-RECOVER] MongoDB + demo-engine reiniciados" \
        || echo "$(ts) [FALHA] Auto-recuperacao falhou"
else
    echo "$(ts) [ALERTA] API nao responde | HTTP: $HTTP_CODE"
    send_alert "ALERTA: API inacessivel (HTTP $HTTP_CODE)" "O endpoint /health nao respondeu (codigo $HTTP_CODE). A tentar pm2 reload demo-engine."
    pm2 reload demo-engine 2>/dev/null && echo "$(ts) [AUTO-RECOVER] demo-engine recarregado"
fi

# ── 2. MongoDB processo ──────────────────────────────────────────────────────
if ! systemctl is-active --quiet mongod; then
    echo "$(ts) [ALERTA] MongoDB parado"
    send_alert "ALERTA: MongoDB parado" "O servico mongod nao esta activo. A tentar systemctl start mongod."
    systemctl start mongod && echo "$(ts) [AUTO-RECOVER] MongoDB iniciado"
fi

# ── 3. Disco ─────────────────────────────────────────────────────────────────
DISK_USAGE=$(df / | awk 'NR==2{print $5}' | tr -d '%')
if [ "$DISK_USAGE" -gt "$DISK_THRESHOLD" ]; then
    echo "$(ts) [ALERTA] Disco: ${DISK_USAGE}%"
    send_alert "ALERTA: Disco a ${DISK_USAGE}%" "Disco a ${DISK_USAGE}% (limite: ${DISK_THRESHOLD}%). A limpar backups antigos e logs PM2."
    find /var/backups/demo-engine -name '*.tar.gz' -mtime +3 -delete 2>/dev/null || true
    pm2 flush demo-engine 2>/dev/null || true
    echo "$(ts) [INFO] Limpeza. Disco: $(df / | awk 'NR==2{print $5}')"
else
    echo "$(ts) [OK] Disco: ${DISK_USAGE}%"
fi

# ── 4. SSL expiry ────────────────────────────────────────────────────────────
SSL_EXPIRY=$(echo | openssl s_client -connect "${DOMAIN}:443" -servername "$DOMAIN" 2>/dev/null \
    | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2 || echo "")

if [ -n "$SSL_EXPIRY" ]; then
    EXPIRY_EPOCH=$(date -d "$SSL_EXPIRY" +%s 2>/dev/null || echo "0")
    NOW_EPOCH=$(date +%s)
    DAYS_LEFT=$(( (EXPIRY_EPOCH - NOW_EPOCH) / 86400 ))
    if [ "$DAYS_LEFT" -lt "$SSL_WARN_DAYS" ]; then
        echo "$(ts) [ALERTA] SSL expira em ${DAYS_LEFT} dias"
        send_alert "ALERTA: SSL expira em ${DAYS_LEFT} dias" "Certificado SSL de $DOMAIN expira em ${DAYS_LEFT} dias ($SSL_EXPIRY). A forcar renovacao com certbot."
        certbot renew --quiet --deploy-hook "systemctl reload nginx" 2>/dev/null \
            && echo "$(ts) [AUTO-RECOVER] SSL renovado" \
            || echo "$(ts) [FALHA] Renovacao SSL falhou"
    else
        echo "$(ts) [OK] SSL: ${DAYS_LEFT} dias restantes"
    fi
fi

# ── 5. PM2 restarts excessivos ───────────────────────────────────────────────
DEMO_STATUS=$(pm2 jlist 2>/dev/null | python3 -c "
import json,sys
try:
    procs = json.load(sys.stdin)
    for p in procs:
        if p.get('name') == 'demo-engine':
            print(p.get('pm2_env',{}).get('status','?'))
except: print('?')
" 2>/dev/null || echo "?")

if [ "$DEMO_STATUS" != "online" ]; then
    echo "$(ts) [ALERTA] demo-engine status: $DEMO_STATUS"
    send_alert "ALERTA: demo-engine $DEMO_STATUS" "Processo demo-engine nao esta online (status: $DEMO_STATUS). A tentar reiniciar."
    pm2 start /home/deploy/demo-engine/deploy/ecosystem.config.cjs --env production 2>/dev/null
else
    RESTARTS=$(pm2 jlist 2>/dev/null | python3 -c "
import json,sys
try:
    procs = json.load(sys.stdin)
    for p in procs:
        if p.get('name') == 'demo-engine':
            print(p.get('pm2_env',{}).get('restart_time',0))
except: print(0)
" 2>/dev/null || echo "0")
    LAST_FILE="/tmp/demo_engine_last_restarts"
    LAST=$(cat "$LAST_FILE" 2>/dev/null || echo "0")
    echo "$RESTARTS" > "$LAST_FILE"
    DIFF=$(( RESTARTS - LAST ))
    if [ "$DIFF" -gt 3 ] && [ "$LAST" != "0" ]; then
        echo "$(ts) [ALERTA] $DIFF restarts em 5 min (total: $RESTARTS)"
        send_alert "AVISO: $DIFF restarts em 5 minutos" "demo-engine reiniciou $DIFF vezes nos ultimos 5 minutos (total: $RESTARTS). Verifique: pm2 logs demo-engine"
    else
        echo "$(ts) [OK] demo-engine online | restarts: $RESTARTS"
    fi
fi
