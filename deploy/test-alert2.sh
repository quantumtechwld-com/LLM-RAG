#!/bin/bash
set -euo pipefail

WATCHDOG_ENV_FILE="${WATCHDOG_ENV_FILE:-/etc/demo-engine/watchdog.env}"

if [ -f "$WATCHDOG_ENV_FILE" ]; then
  # shellcheck disable=SC1090
  . "$WATCHDOG_ENV_FILE"
fi

: "${RESEND_API_KEY:?RESEND_API_KEY nao configurado. Defina em $WATCHDOG_ENV_FILE ou no ambiente.}"
: "${ALERT_EMAIL:?ALERT_EMAIL nao configurado. Defina em $WATCHDOG_ENV_FILE ou no ambiente.}"

FROM_EMAIL="${FROM_EMAIL:-noreply@quantumtechwld.com}"

curl -s -X POST https://api.resend.com/emails \
  -H "Authorization: Bearer $RESEND_API_KEY" \
  -H "Content-Type: application/json" \
  -d "{
    \"from\": \"$FROM_EMAIL\",
    \"to\": [\"$ALERT_EMAIL\"],
    \"subject\": \"[demo-engine] TESTE - Sistema de alertas\",
    \"html\": \"<h2>Sistema de alertas activo</h2><p>Se recebeste este email, os alertas estao a funcionar correctamente.</p><p><strong>O que monitoriza:</strong></p><ul><li>Crashes do servidor (pm2-health)</li><li>MongoDB em baixo (watchdog cada 5 min)</li><li>API inacessivel</li><li>Disco > 85%</li><li>SSL expira em menos de 14 dias</li><li>Restarts excessivos</li></ul><p><em>Servidor: demo.quantumtechwld.com</em></p>\"
  }"
echo ""
