# Build context must be the repo root so the shared/ directory is accessible.
# docker build -f server/Dockerfile .

# ── Stage 1: install all dependencies ────────────────────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app
COPY server/package*.json ./server/
RUN cd server && npm ci --include=dev

# ── Stage 2: compile TypeScript ───────────────────────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/server/node_modules ./server/node_modules
COPY shared/ ./shared/
COPY server/src/ ./server/src/
COPY server/tsconfig.json ./server/tsconfig.json
COPY server/package*.json ./server/
RUN cd server && npm run build

# ── Stage 3: production image ─────────────────────────────────────────────────
FROM node:20-alpine AS production
WORKDIR /app

# Non-root user — never run Node.js as root in production
RUN addgroup -g 1001 -S nodejs && adduser -S nodeapp -u 1001

# Copy only production dependencies and compiled output
COPY server/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/server/dist ./dist
COPY configs/ ./configs/

USER nodeapp

EXPOSE 3001

# Lightweight health check using wget (available in alpine)
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3001/health || exit 1

CMD ["node", "dist/server.js"]
