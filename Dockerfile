# Production container with Chromium + Node.js for Playwright & Lighthouse
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=8080 \
    REPORTS_DIR=/app/reports \
    CHROME_PATH=/usr/bin/chromium

# Install Chromium and system fonts required by Playwright & Lighthouse
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    fonts-liberation \
    fonts-noto-color-emoji \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY public ./public

RUN npm run build && npm prune --omit=dev && mkdir -p /app/reports

EXPOSE 8080
CMD ["node", "dist/server.js"]
