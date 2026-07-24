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
    \"subject\": \"[demo-engine] Sistema de alertas activo\",
    \"text\": \"Monitorizacao configurada com sucesso.\\n\\nVoce recebera emails neste endereco quando:\\n\\n1. CRASH: pm2-health detecta que o processo caiu ou reiniciou em excesso\\n2. MONGODB EM BAIXO: watchdog retorna 503 no health check (cada 5 min)\\n3. API INACESSIVEL: watchdog nao consegue contactar o servidor (cada 5 min)\\n4. DISCO CHEIO > 85%: watchdog faz limpeza automatica e alerta\\n5. SSL PRESTES A EXPIRAR < 14 dias: watchdog forca renovacao e alerta\\n6. RESTARTS EXCESSIVOS: mais de 3 restarts em 5 minutos\\n\\nAcoes automaticas de recuperacao estao activas para todos os cenarios.\\n\\nServidor: demo.quantumtechwld.com\\nData: $(date)\"
  }"
echo ""
echo "Email enviado."
