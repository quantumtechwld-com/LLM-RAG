# Ingestão de documentos de um tenant

## Quando usar
Sempre que editar, adicionar ou remover ficheiros em `configs/<slug>/docs/`.

> ⚠️ O script `ingest-docs.ts` **adiciona** chunks — não apaga os existentes. Apagar antes de re-ingerir é obrigatório para evitar duplicados.

---

## Dev local (sem Docker)

```bash
# 1. Apagar chunks antigos do namespace
mongosh demo-engine --eval "db.chunks.deleteMany({namespace:'<slug>'})"
# → deleted: N

# 2. Re-ingerir os documentos
cd server
NODE_ENV=development npx tsx --env-file=../.env --tsconfig tsconfig.json scripts/ingest-docs.ts <slug>

# 3. Reiniciar servidor (só necessário se o config.json também foi alterado)
# Ctrl+C no terminal do servidor e npm run dev:server novamente
```

## Dev local (com Docker Compose)

```bash
# 1. Apagar chunks antigos
docker exec demo-engine-mongodb-1 mongosh demo-engine --eval "db.chunks.deleteMany({namespace:'<slug>'})"

# 2. Re-ingerir
docker exec -w /app/server demo-engine-server-1 \
  npx tsx --env-file=../.env --tsconfig tsconfig.json scripts/ingest-docs.ts <slug>

# 3. Reiniciar servidor (só se config.json mudou)
docker restart demo-engine-server-1
```

## VPS (produção)

```bash
ssh -p <VPS_SSH_PORT> root@<VPS_IP>

# 1. Apagar chunks antigos
mongosh demo-engine --eval "db.chunks.deleteMany({namespace:'cmp'})"

# 2. Re-ingerir (requer OPENAI_API_KEY no .env do VPS)
cd /home/deploy/demo-engine/server
NODE_ENV=production npx tsx --env-file=../.env --tsconfig tsconfig.json scripts/ingest-docs.ts cmp

# 3. Recarregar servidor (se config.json mudou)
pm2 reload demo-engine
```

---

## Exemplo completo — tenant cmp (local dev)

```bash
mongosh demo-engine --eval "db.chunks.deleteMany({namespace:'cmp'})"

cd server
NODE_ENV=development npx tsx --env-file=../.env --tsconfig tsconfig.json scripts/ingest-docs.ts cmp
```

## Verificar resultado

```bash
# Contar chunks no namespace
mongosh demo-engine --eval "db.chunks.countDocuments({namespace:'cmp'})"
# → 29  (exemplo para o tenant cmp)

# Ver as fontes ingeridas
mongosh demo-engine --eval "db.chunks.distinct('metadata.source', {namespace:'cmp'})"
```

---

## Notas importantes

- O script lê todos os ficheiros `.md` e `.txt` em `configs/<slug>/docs/`
- Cada ficheiro é dividido em chunks (paragraph-aware, ~1500 chars, 150 overlap)
- Os embeddings são gerados via OpenAI API (`text-embedding-3-small`) — requer `OPENAI_API_KEY` válida
- Chunks criados pelo Admin via upload ficam com `status: 'draft'` — não são apagados por este script
- Para documentos geridos pelo Admin (upload/aprovação), usar a UI em `/:tenant/admin` → Base de Conhecimento

