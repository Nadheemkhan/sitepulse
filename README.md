# SitePulse

Automated website auditing platform built with **Node.js, TypeScript, Playwright, axe-core, WAVE, and Lighthouse**. Includes both a **Web Dashboard** (with live SSE progress streaming, animated score rings, device-framed screenshots, and slide-over history) and a **CLI**, exporting standalone interactive **HTML** and **JSON** reports.

## What It Checks

1. **WCAG 2.2 Accessibility** — `axe-core` A/AA rules + WebAIM WAVE API (`WAVE_API_KEY`) with built-in Playwright DOM heuristic fallback.
2. **Responsive Viewport Testing** — Desktop (`1440×900`), Tablet (`768×1024`), and Mobile (`390×844`) captures with overflow, tap-target (WCAG 2.2 SC 2.5.8), tiny-text, and viewport-meta detection.
3. **Images & Media** — Intrinsic vs rendered dimensions, `width`/`height` (CLS), format detection (WebP/AVIF vs legacy JPEG/PNG/GIF), `alt` quality, `loading="lazy"`, file sizes, and inline `<svg>` titles.
4. **Broken Links & Network Failures** — Concurrent link checks (`HEAD` → `GET` fallback), redirects, failed browser requests, and console/page errors.
5. **Lighthouse Performance** — Performance, Accessibility, Best Practices, and SEO scores + Core Web Vitals (`FCP`, `LCP`, `CLS`, `TBT`, `Speed Index`, `TTI`, `TTFB`) and optimization opportunities.
6. **Basic SEO Checks** — Title/meta description lengths, canonical URL, `<html lang>`, robots indexability, heading outline & single `<h1>`, Open Graph, Twitter Card, favicon, JSON-LD, word count, `/robots.txt`, and `/sitemap.xml`.
7. **AI Explanations & Suggested Fixes** — Google Gemini (`GEMINI_API_KEY`, default `gemini-2.5-flash`) with a built-in deterministic remediation engine fallback and copy-pasteable code snippets.
8. **HTML & JSON Report Export** — Standalone single-file interactive HTML reports (printable to PDF, lightbox screenshot zoom, animated score gauges) and structured JSON exports saved to `./reports/`.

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
npm start
# or in dev mode:
npm run dev
```

### Run via CLI

```bash
npm run audit -- https://example.com --format both --out ./reports
```

Flags: `--format html|json|both`, `--out <dir>`, `--no-lighthouse`, `--no-ai`, `--no-viewports`, `--no-images`, `--no-links`, `--no-seo`, `--no-axe`, `--no-wave`, `--no-screenshots`, `--max-links <n>`, `--wave-key <key>`, `--gemini-key <key>`, `--timeout <ms>`.

## Environment Variables (Optional)

You can run SitePulse with **zero API keys** — both the built-in remediation engine and the Playwright DOM WAVE-style checks work automatically out of the box.

| Variable | Description | Free Option |
| --- | --- | --- |
| `PORT` | Server port (default `3000`; `8080` inside Docker) | — |
| `REPORTS_DIR` | Directory where `.html` / `.json` reports are stored (default `./reports`) | — |
| `GEMINI_API_KEY` | Enables live Google Gemini AI explanations and code fixes | Free tier via [Google AI Studio](https://aistudio.google.com/) (rate-limited Flash models) |
| `GEMINI_MODEL` | Gemini model name (default `gemini-2.5-flash`) | — |
| `WAVE_API_KEY` | Enables the official WebAIM WAVE API (`reporttype=4`, 3 credits/scan) | 100 free starter credits at [wave.webaim.org/api](https://wave.webaim.org/api/) |
| `CHROME_PATH` | Optional override for Chrome / Chromium executable path | — |

## Docker Deployment

This project runs headless Chromium (Playwright + Lighthouse), so deploy it to a container platform rather than static-only hosting:

```bash
docker build -t sitepulse .
docker run -p 8080:8080 \
  -e GEMINI_API_KEY=your_key_here \
  -e WAVE_API_KEY=your_key_here \
  sitepulse
```

Recommended hosts: **Google Cloud Run**, **Railway**, **Render**, or **Fly.io** (give the container at least **1–2 GB RAM** for Chromium + Lighthouse).
