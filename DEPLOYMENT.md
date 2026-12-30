# SitePulse Deployment Guide

SitePulse runs headless Chromium (Playwright + Lighthouse), so **static-only hosting is not sufficient**. Deploy it to a container platform with sufficient CPU, memory, and outbound egress controls.

> **Do not deploy directly to the public internet without completing the readiness checklist at the bottom of this document.**

---

## Runtime Requirements

| Requirement | Specification |
| --- | --- |
| **Node.js** | `>= 22.19.0` (`node:22-bookworm-slim` in `Dockerfile`) |
| **Browser** | Debian `chromium` package (`CHROME_PATH=/usr/bin/chromium`) with `fonts-liberation`, `fonts-noto-color-emoji`, and `ca-certificates` |
| **Memory** | **Minimum 2 GB RAM** (recommended **4 GB** if Lighthouse is enabled concurrently). `NODE_OPTIONS="--max-old-space-size=1024"` leaves room for Chromium subprocesses. |
| **CPU** | **Minimum 1 vCPU** (recommended **2 vCPU** for `MAX_CONCURRENT_AUDITS=2`) |
| **Storage** | Ephemeral or mounted writable directory at `/app/reports` (`0700` permissions, owned by UID `1001`). At `MAX_REPORT_BYTES=10 MB` and 24h retention, allocate at least **1–2 GB** ephemeral disk per worker. Note: multi-instance deployments need shared object storage or sticky routing so report downloads hit the worker that saved them. |
| **Process user** | Non-root `sitepulse` (`uid=1001`, `gid=1001`, `/usr/sbin/nologin`) |

---

## Environment Variables

Zero API keys are required for anonymous public scanning.

### Security & Network

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` (`8080` in Docker) | HTTP listen port |
| `ALLOW_PRIVATE_URLS` | `false` | **Must stay `false` in public deployments.** Blocks localhost, loopback, RFC1918, link-local, NAT64, cloud metadata (`169.254.169.254`), internal hostnames, single-label hosts, unsafe schemes, and embedded credentials. |
| `ALLOW_INSECURE_TLS` | `false` | **Must stay `false` in production.** Only opt in for local dev self-signed certificates. |
| `ALLOWED_HOSTS` | empty | Optional comma-separated target allowlist (supports `*.example.com`). Empty allows any public host. |
| `ALLOWED_ORIGINS` | empty | Optional comma-separated browser CORS origins. Empty restricts APIs to same-origin only. |
| `CHROME_PATH` | `/usr/bin/chromium` (Docker) | Optional Chromium executable path override. |

### Report Privacy & Retention

| Variable | Default | Description |
| --- | --- | --- |
| `REPORTS_DIR` | `./reports` (`/app/reports` in Docker) | Report storage directory (`0700`). |
| `ENABLE_PUBLIC_HISTORY` | `false` | Keep `false` so `GET /api/audits` cannot enumerate other users' scans. |
| `ALLOW_LEGACY_PUBLIC_REPORTS` | `false` | Keep `false` so legacy reports without `.meta.json` token hashes are not publicly readable. |
| `REPORT_RETENTION_HOURS` | `24` | Auto-expiration window. Expired reports are deleted both on access and by a 15-minute sweep. |
| `MAX_REPORT_BYTES` | `10485760` (10 MB) | Hard serialized report cap (progressively sheds full-page → annotated → fold screenshots before failing). |
| `ADMIN_API_TOKEN` | empty | Optional secret enabling admin access to `GET /api/audits` and support read/export. Store in a secret manager, never in git. |

### Concurrency, Queue & Rate Limits (Initial Targets — Benchmark Before Production)

| Variable | Default | Description |
| --- | --- | --- |
| `MAX_CONCURRENT_AUDITS` | `2` | Active scans per worker instance. |
| `MAX_QUEUED_AUDITS` | `5` | Additional waiting scans before returning `429 Retry-After: 5`. |
| `MAX_LINKS_PER_SCAN` | `50` | Maximum unique links validated per scan. |
| `MAX_SCAN_DURATION_MS` | `90000` | Hard wall-clock timeout per scan (90s). |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Per-IP rate-limit sliding window (60s). |
| `RATE_LIMIT_MAX_REQUESTS` | `10` | Maximum audit starts per IP per window (per worker; use an edge gateway/Redis for multi-instance). |

### Optional Integrations (Never Required)

| Variable | Default | Description |
| --- | --- | --- |
| `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT`, `AZURE_OPENAI_API_VERSION` | empty | Optional enterprise AI remediation (takes priority if endpoint/key/deployment are all set). |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | empty / `gemini-2.5-flash` | Optional Google Gemini AI remediation. |
| `WAVE_API_KEY` | empty | Optional official WebAIM WAVE API key. When omitted, `SitePulse Supplemental Accessibility Checks` run automatically. |

---

## Container Build & Local Smoke Test

```bash
docker build -t sitepulse:1.4.0 .
docker run --rm -p 8080:8080 \
  --memory=2g --cpus=2 \
  -e ALLOW_PRIVATE_URLS=false \
  -e ENABLE_PUBLIC_HISTORY=false \
  -e REPORT_RETENTION_HOURS=24 \
  sitepulse:1.4.0
```

Verify health:

```bash
curl -fsS http://127.0.0.1:8080/api/health
```

---

## Health Checks & Logging

- **Health endpoint:** `GET /api/health` returns `200 OK` with `ok: true`, version, capacity, privacy config, and integration booleans. It does **not** expose filesystem paths, Chrome binary paths, tokens, or API keys.
- **Shutdown:** Handles `SIGTERM` and `SIGINT`, stops accepting new jobs, aborts active Playwright/Lighthouse workers cleanly, cancels queued jobs, and exits within 10s.
- **Logging:** Emits single-line structured JSON logs to `stdout`/`stderr` (`ts`, `level`, `event`, `jobId`, `reportId`, `durationMs`, `sizeBytes`, `errorsCount`). Raw access tokens, share tokens, API keys, and local paths are never logged.

---

## Target Platform Notes

| Platform | Sizing & Configuration Notes |
| --- | --- |
| **Google Cloud Run** | Use **2 vCPU / 2–4 GiB RAM**, `--concurrency=10` (Node enforces `MAX_CONCURRENT_AUDITS=2`), request timeout `>= 120s`, `--min-instances=0` or `1`, **VPC Direct Egress firewall** blocking RFC1918/metadata/internal CIDRs. Mount secrets via Secret Manager. Note: multi-instance Cloud Run needs session affinity or external storage (GCS) for report persistence across instances. |
| **Azure Container Apps** | Allocate **2 vCPU / 4 GiB RAM**, HTTP ingress with request timeout `>= 120s`, restrict outbound egress via NSG / Azure Firewall to block internal VNets & IMDS (`169.254.169.254`). Store optional API keys in Container App Secrets / Key Vault. |
| **Render** | Standard or Pro Web Service (`>= 2 GB RAM`), Docker runtime, Health Check Path `/api/health`. Use a single instance if relying on local `/app/reports` disk, or attach shared object storage before horizontal scaling. |
| **Railway** | Docker deployment with `>= 2 GB RAM` limit, Health Check `/api/health`, set `PORT` dynamically (already read from `process.env.PORT`). |

---

## Defense-in-Depth Network Note (Important)

- **Node.js HTTP requests** (links, image metadata, SEO `robots.txt`/`sitemap.xml`) use `safeFetch()` with a connect-time DNS lookup validator blocking private/reserved IPs on every hop and preventing DNS rebinding.
- **Playwright Chromium** contexts use `createIsolatedAuditContext()` with `acceptDownloads: false`, `permissions: []`, strict TLS verification, and `context.route('**/*', ...)` validating every navigation, redirect, and subresource URL.
- **Known limitation — Lighthouse:** `runLighthouseAudit()` validates the target URL prior to launching Chrome, but Lighthouse spawns its own Chrome session without Playwright's `context.route` hook. In public multi-tenant deployments, enforce **container/VPC egress firewall rules** (blocking `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.169.254`, `fd00::/8`, `::1`, `127.0.0.0/8`) before enabling Lighthouse publicly.

---

## Public-Release Readiness Checklist

- [ ] `npm run typecheck`, `npm run build`, and `npm test` all pass.
- [ ] `docker build` succeeds and container runs as non-root `uid=1001` (`sitepulse`).
- [ ] Container/VPC outbound egress firewall blocks private, loopback, link-local, and cloud metadata ranges (required before enabling Lighthouse publicly).
- [ ] Reverse proxy / CDN configured in front of SitePulse with TLS, global rate limiting, bot/abuse mitigation, and SSE buffering disabled (`X-Accel-Buffering: no`).
- [ ] `ALLOW_PRIVATE_URLS=false`, `ALLOW_INSECURE_TLS=false`, `ENABLE_PUBLIC_HISTORY=false`, and `ALLOW_LEGACY_PUBLIC_REPORTS=false` verified in production env.
- [ ] `REPORT_RETENTION_HOURS` and disk quota verified under load; multi-instance deployments backed by shared storage or sticky routing.
- [ ] Optional secrets (`ADMIN_API_TOKEN`, `GEMINI_API_KEY`, `WAVE_API_KEY`, `AZURE_OPENAI_*`) injected via secret manager, never committed.
- [ ] Benchmark `MAX_CONCURRENT_AUDITS=2` and `MAX_SCAN_DURATION_MS=90000` with target pages for CPU/RAM headroom.
- [ ] Legal/acceptable-use notice and privacy policy published (stating 24h retention and no WAF bypass).
