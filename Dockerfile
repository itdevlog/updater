# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS builder
COPY . .
RUN npm run build

FROM base AS runner
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    MIGRATIONS_DIR=/app/drizzle

RUN groupadd --gid 1001 updater \
  && useradd --uid 1001 --gid updater --create-home --shell /usr/sbin/nologin updater \
  && mkdir -p /app/data /app/keys \
  && chown -R updater:updater /app

# Next.js standalone output: server.js plus the traced runtime node_modules.
COPY --from=builder --chown=updater:updater /app/.next/standalone ./
COPY --from=builder --chown=updater:updater /app/.next/static ./.next/static
COPY --from=builder --chown=updater:updater /app/drizzle ./drizzle

USER updater
EXPOSE 3000
VOLUME ["/app/data", "/app/keys"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "server.js"]
