# Changelog

All notable enhancements to **SitePulse** are documented in this file.

## [1.4.0] — Public Release Hardening, Reporting & Deployment (Phase 4)
- **URL & Browser SSRF Hardening:** Expanded private/reserved IP blocking (RFC1918, loopback, link-local, NAT64, IPv4-mapped IPv6, cloud metadata, internal suffixes, single-label hosts, unsafe schemes, embedded credentials). Added `safeFetch()` with connect-time DNS validation against DNS rebinding, manual redirect validation, and response-size caps across image metadata, link checks, and SEO checks. Added `createIsolatedAuditContext()` (`acceptDownloads: false`, `permissions: []`, strict TLS by default, `context.route` subresource checks) and pre-launch validation for Lighthouse and optional WAVE API calls.
- **Private-by-Default Reports:** Minted 192-bit random access tokens stored only as SHA-256 hashes in `.meta.json` sidecars (`0600` atomic writes in `0700` dir). Disabled public history listing (`GET /api/audits` returns `403` unless `ENABLE_PUBLIC_HISTORY=true` or `ADMIN_API_TOKEN` matches) and legacy tokenless reads (`404` unless `ALLOW_LEGACY_PUBLIC_REPORTS=true`). Added revocable read-only share links (`POST /api/audits/:id/share`), owner deletion (`DELETE /api/audits/:id`), configurable retention (default `24h`), and `10 MB` cap with progressive screenshot shedding.
- **Capacity, Queue & Cancellation:** Added job queueing (`MAX_CONCURRENT_AUDITS=2`, `MAX_QUEUED_AUDITS=5`), `MAX_LINKS_PER_SCAN=50`, `MAX_SCAN_DURATION_MS=90000`, `POST /api/jobs/:jobId/cancel` with linked `AbortController` cleanup, SSE heartbeats and disconnect handling, strict HTTP security headers, same-origin CORS default, structured JSON logging, and graceful `SIGTERM`/`SIGINT` shutdown.
- **Hardened Exports & Performance:** Enriched 26-column CSV export with scan metadata, engine attribution, suggested fixes, scan errors, and formula-injection neutralization. Added strict CSP header/meta, hardened JSON script escaping, single-quote escaping, and `safeHref()` in standalone HTML reports. Added Smart Scan breakpoint reuse (saving one Chromium navigation), bounded JPEG screenshots, real stage-based progress (`completedStages`/`totalStages`), `categoryDurationsMs`, `engineVersions`, and `scanConfig`.
- **Deployment Preparation:** Hardened multi-stage non-root [Dockerfile](./Dockerfile) (`uid=1001`, `HEALTHCHECK`, Node heap cap), tightened `.dockerignore`, updated `.env.example`, and added [DEPLOYMENT.md](./DEPLOYMENT.md).

## [1.3.0] — Standardized Categories, Dashboard & Smart Remediation (Phase 3)
- Standardized audit category labels across configuration, dashboard tabs, score cards, progress, CLI, and HTML/JSON/CSV exports (`Accessibility Compliance`, `Responsive & Visual Quality`, `Media & Asset Quality`, `Link Integrity & Network Health`, `SEO Essentials`, `Performance & Core Web Vitals`, and `Smart Remediation`).
- Extended media auditing for `<picture>`/`srcset`, inline SVG, `<video>` caption tracks, and `<audio>` transcript review flags.
- Reclassified SEO checks into technical errors, warnings, opportunities, and passed checks without rigid length or multi-H1 penalties.
- Upgraded Smart Remediation with evidence-based Rule-Based and optional AI-Assisted entries, HTML/CSS/JS/Drupal Twig snippets, manual review notes, and guardrails (no fabricated alt text, no auto lazy-loading LCP images, no `overflow-x: hidden` masking).
- Added category toggles (Performance off by default), multi-facet filters, live search, expandable findings, Copy Code buttons, non-color severity symbols, keyboard-accessible tablist, dialog focus trapping, and CSV export.

## [1.2.0] — Configurable WCAG Standards & Adaptive Responsive Testing (Phase 2)
- Added selectable WCAG version (`2.0`, `2.1`, `2.2`) and conformance level (`A`, `AA`, `AAA`, default `2.2 AA`) mapped strictly to real `axe-core` tags with SC 4.1.1 removal handling and separated `best-practice` rules.
- Distinguished optional `WebAIM WAVE API` results from `SitePulse Supplemental Accessibility Checks` heuristics.
- Added selectable responsive testing modes (`smart` CSS media-query breakpoint discovery capped at 8 viewports, `device` Playwright presets, and `custom` viewport dimensions/orientation), overlapping/clipping/fixed-obstruction checks, and CLI flags (`--wcag-version`, `--wcag-level`, `--viewport-mode`, `--viewport-width`, `--viewport-height`).

## [1.1.0] — Evidence-Based Accuracy, Classification & Scoring (Phase 1)
- Replaced binary image/link failure checks with 6 evidence-based image statuses and 9 link statuses (only confirmed failures count toward broken counts).
- Introduced shared normalized findings model with cross-engine deduplication separating rule counts from affected DOM node counts.
- Updated scoring to exclude unverified/timed-out/restricted checks from failure penalties, return `N/A` for unavailable categories, and mark SitePulse scores as proprietary quality indicators (not WCAG certification).
