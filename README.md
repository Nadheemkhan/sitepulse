# SitePulse

Automated website auditing platform built with **Node.js, TypeScript, Playwright, axe-core, optional WebAIM WAVE API, and Lighthouse**. Includes both an accessible **Web Dashboard** (live stage-based SSE progress, cancellation, filters, search, expandable findings, defect-highlighted screenshots, private browser history) and a **CLI**, exporting standalone **HTML**, **JSON**, and **CSV** reports.

## Audit Categories

1. **Accessibility Compliance** — Configurable **WCAG 2.0 / 2.1 / 2.2** (`A`, `AA`, `AAA`; default `2.2 AA`) mapped to real `axe-core` tags, SC 4.1.1 handling, separate `best-practice` rules, plus optional **WebAIM WAVE API** (`WAVE_API_KEY`) or clearly labeled **SitePulse Supplemental Accessibility Checks**.
2. **Responsive & Visual Quality** — Three selectable modes: **Smart Scan** (inspects accessible CSS media queries, caps at 8 viewports), **Device Simulation** (Playwright device descriptors), and **Custom Viewport**, with clean/annotated/full-page screenshots and overflow/clipping/overlap/tap-target checks.
3. **Media & Asset Quality** — Images, `<picture>`/`srcset`, inline SVG, `<video>` caption tracks, and `<audio>` transcript review flags with evidence-based statuses (`Loaded`, `Confirmed Broken`, `Pending`, `Lazy Loading Not Triggered`, `Access Blocked`, `Unverified`).
4. **Link Integrity & Network Health** — Evidence-based link classification (`Working`, `Confirmed Broken`, `Redirected`, `Access Restricted`, `Rate Limited`, `Timed Out`, `Network Error`, `Unverified`, `Skipped`) with HEAD-to-GET fallback, manual SSRF-validated redirects, fragment validation, and scan-limit reporting.
5. **SEO Essentials** — Technical errors, warnings, opportunities, and passed checks across title, meta description, heading outline, canonical, robots, language, viewport, social metadata, JSON-LD, `robots.txt`, and `sitemap.xml`.
6. **Performance & Core Web Vitals** — Optional Lighthouse audits (disabled by default in the dashboard for fast scans) with Core Web Vitals and opportunities.
7. **Smart Remediation** — Evidence-based **Rule-Based** (zero-key default) and optional **AI-Assisted** (Azure OpenAI / Gemini) fixes with HTML, CSS, JavaScript, and Drupal Twig snippets marked for developer review.

> **Disclaimer:** SitePulse scores are proprietary quality indicators, **not** WCAG certification. Automated tools detect only a subset of accessibility issues and never replace manual keyboard, screen reader, and cognitive testing.

## Local Setup

```bash
git clone https://github.com/Nadheemkhan/sitepulse.git
cd sitepulse
npm install
cp .env.example .env
npm run build
```

> **Browser note:** SitePulse uses `playwright-core` and auto-detects installed Chrome/Chromium. If none is installed, run `npx playwright-core install chromium`.

### Web Dashboard

```bash
# Set ALLOW_PRIVATE_URLS=true in .env only for local dev against localhost targets
npm start
# or dev mode:
npm run dev
```

### CLI

```bash
npm run audit -- https://example.com --format all --out ./reports \
  --wcag-version 2.2 --wcag-level AA --viewport-mode smart
```

Key flags: `--format html|json|csv|both|all`, `--out <dir>`, `--wcag-version 2.0|2.1|2.2`, `--wcag-level A|AA|AAA`, `--viewport-mode smart|device|custom`, `--viewport-width <px>`, `--viewport-height <px>`, `--viewport-orientation portrait|landscape`, `--max-links <n>` (default `50`), `--max-duration <ms>` (default `90000`), `--no-lighthouse`, `--no-ai`, `--no-viewports`, `--no-images`, `--no-links`, `--no-seo`, `--no-axe`, `--no-wave`, `--no-screenshots`, `--wave-key <key>`, `--gemini-key <key>`, `--timeout <ms>`, `--block-private`.

## Security & Privacy Highlights

- **Defense-in-depth SSRF protection** — Blocks loopback, RFC1918, link-local, NAT64, cloud metadata (`169.254.169.254`), internal/single-label hostnames, unsafe schemes, and embedded credentials. Node HTTP calls use `safeFetch()` with connect-time DNS validation against DNS rebinding; Playwright contexts enforce isolated permissions and `context.route` subresource checks.
- **Private-by-default reports** — Each report gets a 192-bit random access token (only its SHA-256 hash is stored in `.meta.json`), non-enumerable history (`GET /api/audits` disabled unless `ENABLE_PUBLIC_HISTORY=true` or `ADMIN_API_TOKEN`), optional revocable read-only share links, delete control, `10 MB` size cap (graceful screenshot shedding), and automatic **24-hour** expiration.
- **Capacity & cancellation** — Defaults to `2` concurrent audits/worker, queue limit `5`, `50` links/scan, `8` adaptive viewports/scan, `90s` max scan duration, `10` starts/IP/60s, live scan cancellation, SSE heartbeats, and graceful `SIGTERM`/`SIGINT` shutdown.
- **Hardened exports** — Strict CSP on standalone HTML reports, `safeHref` & JSON script escaping, and formula-injection-neutralized CSV exports with full scan metadata and engine attribution.

## Deployment

See [DEPLOYMENT.md](./DEPLOYMENT.md) for Docker build instructions, Node.js `>=22.19.0` & Chromium requirements, environment variables, CPU/RAM/storage sizing, egress firewalling (including the Lighthouse caveat), Google Cloud Run / Azure Container Apps / Render / Railway notes, and the public-release readiness checklist.

See [CHANGELOG.md](./CHANGELOG.md) for the summary of all completed enhancements across Phases 1–4 (`v1.1.0`–`v1.4.0`).
