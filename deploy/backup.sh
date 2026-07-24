#!/bin/bash
set -euo pipefail

# Ler password MongoDB do ficheiro de credenciais
APP_PASS=$(awk -F= '/^APP=/{print $2}' /root/.demo_engine_creds)

BACKUP_DIR=/var/backups/demo-engine
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
KEEP_DAYS=7

mkdir -p "$BACKUP_DIR"

mongodump \
  --uri="mongodb://demoengine:${APP_PASS}@127.0.0.1:27017/demo-engine?authSource=demo-engine" \
  --out="$BACKUP_DIR/dump_$TIMESTAMP" \
  --quiet 2>&1

tar -czf "$BACKUP_DIR/demo-engine_$TIMESTAMP.tar.gz" \
  -C "$BACKUP_DIR" "dump_$TIMESTAMP" --remove-files

# Manter só os últimos KEEP_DAYS backups
find "$BACKUP_DIR" -name 'demo-engine_*.tar.gz' -mtime +$KEEP_DAYS -delete

SIZE=$(du -sh "$BACKUP_DIR/demo-engine_$TIMESTAMP.tar.gz" | cut -f1)
echo "$(date '+%Y-%m-%d %H:%M:%S'): backup OK — $SIZE"
