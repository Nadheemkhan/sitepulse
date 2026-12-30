# Multi-stage hardened container for SitePulse (Node.js 22 + Chromium for Playwright & Lighthouse)
FROM node:22-bookworm-slim AS builder

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=1024" \
    PORT=8080 \
    REPORTS_DIR=/app/reports \
    CHROME_PATH=/usr/bin/chromium \
    ALLOW_PRIVATE_URLS=false \
    ENABLE_PUBLIC_HISTORY=false \
    ALLOW_LEGACY_PUBLIC_REPORTS=false \
    REPORT_RETENTION_HOURS=24 \
    MAX_REPORT_BYTES=10485760 \
    MAX_CONCURRENT_AUDITS=2 \
    MAX_QUEUED_AUDITS=5 \
    MAX_LINKS_PER_SCAN=50 \
    MAX_SCAN_DURATION_MS=180000 \
    RATE_LIMIT_WINDOW_MS=60000 \
    RATE_LIMIT_MAX_REQUESTS=10

# Install Chromium and minimal runtime fonts/certs; create non-root user
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    fonts-liberation \
    fonts-noto-color-emoji \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system --gid 1001 sitepulse \
  && useradd --system --uid 1001 --gid sitepulse --home-dir /app --shell /usr/sbin/nologin sitepulse

WORKDIR /app

COPY --from=builder --chown=sitepulse:sitepulse /app/node_modules ./node_modules
COPY --from=builder --chown=sitepulse:sitepulse /app/dist ./dist
COPY --chown=sitepulse:sitepulse package.json ./package.json
COPY --chown=sitepulse:sitepulse public ./public

RUN mkdir -p /app/reports && chown sitepulse:sitepulse /app/reports && chmod 0700 /app/reports

USER sitepulse

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server.js"]
