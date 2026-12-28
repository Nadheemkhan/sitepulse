# SitePulse

Automated website auditing platform built with **Node.js, TypeScript, Playwright, axe-core, WAVE, and Lighthouse**. Includes both a **Web Dashboard** (with live SSE progress streaming, animated score rings, defect-highlighted device-framed screenshots, and slide-over history) and a **CLI**, exporting standalone interactive **HTML** and **JSON** reports.

## What It Checks

1. **WCAG 2.2 Accessibility** — `axe-core` A/AA rules + WebAIM WAVE API (`WAVE_API_KEY`) with built-in Playwright DOM heuristic fallback.
2. **Responsive Viewport Testing** — Desktop (`1440×900`), Tablet (`768×1024`), and Mobile (`375×812`) captures with overflow, tap-target (WCAG 2.2 SC 2.5.8), tiny-text, and viewport-meta detection — plus optional **annotated defect-highlight screenshots** outlining overflowing elements (red dashed) and small tap targets (amber dotted).
3. **Images & Media** — Intrinsic vs rendered dimensions, `width`/`height` (CLS), format detection (WebP/AVIF vs legacy JPEG/PNG/GIF), `alt` quality, `loading="lazy"`, file sizes, and inline `<svg>` titles.
4. **Broken Links & Network Failures** — Concurrent link checks (`HEAD` → `GET` fallback), redirects, failed browser requests, and console/page errors.
5. **Lighthouse Performance** — Performance, Accessibility, Best Practices, and SEO scores + Core Web Vitals (`FCP`, `LCP`, `CLS`, `TBT`, `Speed Index`, `TTI`, `TTFB`) and optimization opportunities.
6. **Basic SEO Checks** — Title/meta description lengths, canonical URL, `<html lang>`, robots indexability, heading outline & single `<h1>`, Open Graph, Twitter Card, favicon, JSON-LD, word count, `/robots.txt`, and `/sitemap.xml`.
7. **AI Explanations & Suggested Fixes** — Supports **Azure OpenAI**, **Google Gemini** (`gemini-2.5-flash`), or the **zero-key built-in remediation engine**. Context-dependent fixes (e.g., `aria-label`, `alt` text, overflow container rules) are marked **Needs Review**, and horizontal overflow fixes use `min-width: 0` / `max-width: 100%` instead of masking bugs with `overflow-x: hidden`.
8. **HTML & JSON Report Export** — Standalone single-file interactive HTML reports (printable to PDF, lightbox screenshot zoom, annotated defect toggle, animated score gauges) and structured JSON exports saved to `./reports/`.

## Local Setup

```bash
git clone https://github.com/Nadheemkhan/sitepulse.git
cd sitepulse
npm install
cp .env.example .env
npm run build
```

> **Browser note:** SitePulse uses `playwright-core` and auto-detects installed Google Chrome. If Chrome is not installed on your machine, run `npx playwright-core install chromium` once.

### Run the Web Dashboard

```bash
# For local testing against localhost URLs, set ALLOW_PRIVATE_URLS=true in .env
npm start
# or in dev mode:
npm run dev
```

### Run via CLI

```bash
npm run audit -- https://example.com --format both --out ./reports
```

Flags: `--format html|json|both`, `--out <dir>`, `--no-lighthouse`, `--no-ai`, `--no-viewports`, `--no-images`, `--no-links`, `--no-seo`, `--no-axe`, `--no-wave`, `--no-screenshots`, `--max-links <n>`, `--wave-key <key>`, `--gemini-key <key>`, `--timeout <ms>`, `--block-private`.

## Security & Capacity Controls

Built in for safer public deployments:
- **SSRF protection** — Blocks loopback (`localhost`, `127.0.0.1`, `::1`), RFC1918 private ranges, link-local, cloud metadata (`169.254.169.254`), embedded URL credentials, and domains whose DNS resolves to private IPs (enabled by default in server mode; CLI allows local URLs unless `--block-private` is passed).
- **Host allowlist (`ALLOWED_HOSTS`)** — Optional comma-separated list (supports wildcard subdomains like `*.example.com`).
- **Concurrency cap & rate limiting** — Defaults to max `2` concurrent audits and `10` requests per `60s` per IP (`429` with `Retry-After`).

## Environment Variables (Optional)

You can run SitePulse with **zero API keys** — both the built-in remediation engine and the Playwright DOM WAVE-style checks work automatically out of the box.

| Variable | Description | Default / Free Option |
| --- | --- | --- |
| `PORT` | Server port | `3000` (`8080` in Docker) |
| `REPORTS_DIR` | Directory for `.html` / `.json` reports | `./reports` |
| `ALLOW_PRIVATE_URLS` | Allow scanning local/private IPs in server mode | `false` |
| `ALLOWED_HOSTS` | Optional host allowlist (comma-separated) | Empty (any public host) |
| `MAX_CONCURRENT_AUDITS` | Max simultaneous Playwright/Lighthouse jobs | `2` |
| `RATE_LIMIT_MAX_REQUESTS` | Max audit starts per IP per window | `10` |
| `RATE_LIMIT_WINDOW_MS` | Rate limit window in milliseconds | `60000` |
| `AZURE_OPENAI_ENDPOINT` | Enterprise Azure OpenAI endpoint URL | Optional (takes priority if all 3 set) |
| `AZURE_OPENAI_API_KEY` | Azure OpenAI API key | Optional |
| `AZURE_OPENAI_DEPLOYMENT` | Azure OpenAI deployment name | Optional |
| `AZURE_OPENAI_API_VERSION` | Azure OpenAI API version | `2024-10-21` |
| `GEMINI_API_KEY` | Enables live Google Gemini AI fixes | Free tier via [Google AI Studio](https://aistudio.google.com/) |
| `GEMINI_MODEL` | Gemini model name | `gemini-2.5-flash` |
| `WAVE_API_KEY` | Official WebAIM WAVE API (`reporttype=4`, 3 credits/scan) | 100 free starter credits at [wave.webaim.org/api](https://wave.webaim.org/api/) |
| `CHROME_PATH` | Optional override for Chrome / Chromium executable path | Auto-detected |

## Docker Deployment

This project runs headless Chromium (Playwright + Lighthouse), so deploy it to a container platform rather than static-only hosting:

```bash
docker build -t sitepulse .
docker run -p 8080:8080 \
  -e MAX_CONCURRENT_AUDITS=2 \
  -e GEMINI_API_KEY=your_key_here \
  sitepulse
```

Recommended hosts: **Google Cloud Run**, **Railway**, **Render**, or **Fly.io** (give the container at least **1–2 GB RAM** for Chromium + Lighthouse).
