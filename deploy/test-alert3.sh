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
  -d "{\"from\":\"$FROM_EMAIL\",\"to\":[\"$ALERT_EMAIL\"],\"subject\":\"[demo-engine] Alertas configurados\",\"text\":\"Alertas configurados com sucesso.\\n\\nRecebers emails neste endereco quando:\\n- Processo demo-engine cair (pm2-health)\\n- MongoDB em baixo (watchdog)\\n- API inacessivel (watchdog)\\n- Disco > 85% (watchdog)\\n- SSL < 14 dias (watchdog)\\n- Restarts excessivos (watchdog)\\n\\nServidor: demo.quantumtechwld.com\"}"
echo "Resultado: $?"
