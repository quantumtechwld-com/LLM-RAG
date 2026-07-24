#!/bin/bash
# Adicionar security headers ao config HTTPS do demo-engine
CONF="/etc/nginx/sites-available/demo.quantumtechwld.com"

# Verificar se já tem HSTS
if grep -q "Strict-Transport-Security" "$CONF"; then
    echo "Headers já presentes"
else
    sed -i '/listen 443/a\    add_header Strict-Transport-Security "max-age=63072000; includeSubDomains; preload" always;\n    add_header X-Content-Type-Options "nosniff" always;\n    add_header X-Frame-Options "SAMEORIGIN" always;\n    add_header Referrer-Policy "strict-origin-when-cross-origin" always;' "$CONF"
    echo "Headers adicionados"
fi

nginx -t && systemctl reload nginx && echo "Nginx recarregado OK"
