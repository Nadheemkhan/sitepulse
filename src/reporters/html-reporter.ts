import type { AuditReport } from '../types.js';
import { safeHref } from '../utils/url.js';

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(obj: unknown): string {
  return JSON.stringify(obj)
    .replace(/&/g, '\\u0026')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function renderHtmlReport(report: AuditReport): string {
  const reportDataJson = safeJsonForScript(report);
  const ringCircumference = 2 * Math.PI * 33;
  const ringColor = report.overallScore === null ? '#94a3b8' : report.overallScore >= 85 ? '#10b981' : report.overallScore >= 60 ? '#f59e0b' : '#ef4444';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data:; base-uri 'none'; form-action 'none';" />
  <title>SitePulse Report — ${esc(report.pageTitle)}</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230F172A'/%3E%3Ccircle cx='14.5' cy='14.5' r='6.5' fill='none' stroke='%232DD4BF' stroke-width='2.4'/%3E%3Cpath d='M19.5 19.5L24 24' stroke='%232DD4BF' stroke-width='2.4' stroke-linecap='round'/%3E%3Cpath d='M12 14.7l1.8 1.8 3.6-3.8' fill='none' stroke='%23ffffff' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #f6f8fa;
      --surface: #ffffff;
      --surface-subtle: #f1f5f8;
      --border: #e4e9f0;
      --border-strong: #cdd6e1;
      --ink: #0f172a;
      --ink-secondary: #334155;
      --ink-muted: #5c6c80;
      --primary: #0f766e;
      --primary-hover: #0d625b;
      --primary-soft: #eefbf9;
      --primary-border: #a7e8df;
      --good: #047857;
      --good-bg: #ecfdf5;
      --good-bar: #10b981;
      --warn: #b45309;
      --warn-bg: #fffbeb;
      --warn-bar: #f59e0b;
      --bad: #b91c1c;
      --bad-bg: #fef2f2;
      --bad-bar: #ef4444;
      --info: #1d4ed8;
      --info-bg: #eff6ff;
      --radius: 12px;
      --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.04), 0 6px 18px rgba(15, 23, 42, 0.03);
      --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
    }
    *, *::before, *::after { box-sizing: border-box; }
    [hidden] { display: none !important; }
    body {
      margin: 0;
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
      background: var(--bg);
      color: var(--ink);
      font-size: 14px;
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    h1, h2, h3, h4 { font-family: 'Plus Jakarta Sans', 'Inter', sans-serif; }
    code, pre, .mono { font-family: 'JetBrains Mono', ui-monospace, monospace; }
    .tabular { font-variant-numeric: tabular-nums; }
    .ambient-wash {
      position: fixed;
      top: -120px; left: 50%; transform: translateX(-50%);
      width: 1080px; height: 420px;
      background:
        radial-gradient(ellipse 60% 55% at 25% 30%, rgba(20, 184, 166, 0.1), transparent 70%),
        radial-gradient(ellipse 50% 55% at 78% 20%, rgba(56, 189, 248, 0.08), transparent 70%);
      filter: blur(28px);
      pointer-events: none; z-index: 0;
    }
    @keyframes fadeSlideUp {
      from { opacity: 0; transform: translateY(12px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .enter { animation: fadeSlideUp 0.45s var(--ease-out) both; }
    .container { position: relative; z-index: 1; max-width: 1220px; margin: 0 auto; padding: 28px 20px 64px; }
    .header {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 26px 28px;
      box-shadow: var(--shadow-sm);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 22px;
    }
    .brand {
      display: inline-flex; align-items: center; gap: 9px;
      font-weight: 700; font-size: 12px; color: var(--primary);
      text-transform: uppercase; letter-spacing: 0.07em;
    }
    .url-title { margin: 8px 0 6px; font-size: clamp(20px, 3vw, 26px); font-weight: 800; letter-spacing: -0.025em; word-break: break-word; }
    .meta-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; font-size: 13px; color: var(--ink-muted); }
    .meta-row a { color: var(--primary); text-decoration: none; word-break: break-all; }
    .meta-row a:hover { text-decoration: underline; }
    .overall-box {
      display: flex; align-items: center; gap: 14px;
      background: var(--surface-subtle);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 10px 18px 10px 12px;
    }
    .ring-wrap { position: relative; width: 76px; height: 76px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
    .ring-svg { transform: rotate(-90deg); }
    .ring-track { fill: none; stroke: #dce3ec; stroke-width: 6.5; }
    .ring-fill {
      fill: none; stroke: ${ringColor}; stroke-width: 6.5; stroke-linecap: round;
      stroke-dasharray: ${ringCircumference.toFixed(2)};
      stroke-dashoffset: ${ringCircumference.toFixed(2)};
      transition: stroke-dashoffset 1s var(--ease-out);
    }
    .ring-val { position: absolute; font-family: 'Plus Jakarta Sans', sans-serif; font-size: 21px; font-weight: 800; }
    .btn-row { display: flex; gap: 8px; flex-wrap: wrap; }
    .action-btn {
      min-height: 38px; padding: 0 14px; border-radius: 9px;
      border: 1px solid var(--border-strong); background: var(--surface);
      font-family: inherit; font-size: 13px; font-weight: 600; cursor: pointer; color: var(--ink);
      transition: background 0.16s ease, transform 0.14s ease;
    }
    .action-btn:hover { background: var(--surface-subtle); transform: translateY(-1px); }
    .action-btn-primary { background: var(--primary); color: #fff; border-color: var(--primary); }
    .action-btn-primary:hover { background: var(--primary-hover); }
    .tabs {
      display: flex; gap: 6px; overflow-x: auto; margin: 22px 0 18px;
      padding-bottom: 12px; border-bottom: 1px solid var(--border);
      scrollbar-width: none;
    }
    .tabs::-webkit-scrollbar { display: none; }
    .tab-btn {
      flex: 0 0 auto; min-height: 36px; padding: 0 14px;
      border: 1px solid transparent; background: transparent; color: var(--ink-secondary);
      border-radius: 8px; font-family: inherit; font-size: 13px; font-weight: 600;
      cursor: pointer; transition: background 0.16s ease, color 0.16s ease;
    }
    .tab-btn:hover { background: #e8eef3; color: var(--ink); }
    .tab-btn.active { background: var(--ink); color: #fff; }
    .grid-scores { display: grid; grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); gap: 14px; margin-bottom: 18px; }
    .score-tile {
      background: var(--surface); border: 1px solid var(--border);
      border-radius: var(--radius); padding: 18px; box-shadow: var(--shadow-sm);
      animation: fadeSlideUp 0.45s var(--ease-out) both;
      animation-delay: var(--delay, 0ms);
    }
    .cat-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .cat-score-val { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 30px; font-weight: 800; letter-spacing: -0.03em; margin: 8px 0 10px; line-height: 1; }
    .bar-track { height: 6px; background: var(--surface-subtle); border-radius: 999px; overflow: hidden; }
    .bar-fill { height: 100%; width: 0%; border-radius: 999px; transition: width 0.85s var(--ease-out); }
    .card {
      background: var(--surface); border: 1px solid var(--border);
      border-radius: var(--radius); padding: 22px 24px; box-shadow: var(--shadow-sm);
      margin-bottom: 18px;
    }
    .card h2, .card h3 { margin: 0 0 12px; font-size: 16.5px; font-weight: 700; letter-spacing: -0.015em; }
    .badge {
      display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px;
      font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;
    }
    .badge-good, .badge-pass { background: var(--good-bg); color: var(--good); }
    .badge-warn, .badge-moderate, .badge-needs-work { background: var(--warn-bg); color: var(--warn); }
    .badge-bad, .badge-critical, .badge-serious, .badge-fail, .badge-poor { background: var(--bad-bg); color: var(--bad); }
    .badge-minor, .badge-info, .badge-skipped { background: var(--info-bg); color: var(--info); }
    .priority-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
    .priority-item { display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border-radius: 8px; background: var(--surface-subtle); font-size: 13.5px; }
    .priority-num { flex-shrink: 0; width: 22px; height: 22px; border-radius: 6px; background: var(--ink); color: #fff; font-size: 11.5px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; margin-top: 1px; }
    .issue-item { border: 1px solid var(--border); border-radius: 10px; padding: 15px 17px; margin-bottom: 11px; background: var(--surface); }
    .issue-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
    .issue-title { font-weight: 700; font-size: 14.5px; color: var(--ink); }
    .issue-desc { font-size: 13.5px; color: var(--ink-secondary); margin: 7px 0 0; }
    .fix-callout { margin-top: 10px; padding: 10px 12px; border-radius: 8px; background: var(--surface-subtle); font-size: 13px; color: var(--ink-secondary); }
    .code-wrap { margin-top: 10px; position: relative; }
    pre.code { background: #0f172a; color: #e2e8f0; padding: 13px 15px; border-radius: 9px; font-size: 12px; overflow-x: auto; margin: 0; line-height: 1.55; }
    .copy-btn {
      position: absolute; top: 8px; right: 8px;
      background: #1e293b; color: #f8fafc; border: 1px solid #334155; border-radius: 6px;
      padding: 4px 10px; font-family: inherit; font-size: 11px; font-weight: 600; cursor: pointer;
    }
    .copy-btn:hover { background: #334155; }
    .copy-btn.copied { background: var(--good); border-color: var(--good); }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { font-weight: 700; color: var(--ink-secondary); background: var(--surface-subtle); font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.04em; white-space: nowrap; }
    tbody tr:last-child td { border-bottom: 0; }
    .table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 9px; }
    .vp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 16px; }
    .device-frame { margin-top: 10px; border: 1px solid var(--border-strong); border-radius: 10px; overflow: hidden; cursor: zoom-in; background: #fff; }
    .device-chrome { display: flex; align-items: center; gap: 6px; padding: 7px 10px; background: #e9eef4; border-bottom: 1px solid var(--border-strong); }
    .device-dot { width: 7px; height: 7px; border-radius: 50%; background: #cbd5e1; }
    .device-pill { width: 42px; height: 5px; border-radius: 999px; background: #cbd5e1; margin: 0 auto; }
    .vp-shot { width: 100%; display: block; }
    .note { background: var(--primary-soft); border: 1px solid var(--primary-border); color: #115e59; padding: 10px 14px; border-radius: 9px; font-size: 13px; margin-bottom: 14px; }
    .note-warn { background: var(--warn-bg); border-color: #fde68a; color: #92400e; }
    .detail-panel { margin-top: 12px; border: 1px solid var(--border); border-radius: 9px; background: var(--surface-subtle); padding: 10px 14px; }
    .detail-panel summary { cursor: pointer; font-weight: 600; font-size: 13px; color: var(--ink); }
    .detail-list { margin: 8px 0 0; padding-left: 18px; color: var(--ink-secondary); font-size: 12.5px; display: grid; gap: 4px; }
    .vp-reason { font-size: 11.5px; color: var(--ink-muted); margin: 3px 0 4px; }
    .metrics-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
    .metric-box { border: 1px solid var(--border); border-radius: 9px; padding: 12px 14px; background: var(--surface-subtle); }
    .metric-label { font-size: 11px; text-transform: uppercase; color: var(--ink-muted); font-weight: 700; letter-spacing: 0.04em; }
    .metric-val { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 22px; font-weight: 700; margin-top: 4px; }
    .serp-box { border: 1px solid var(--border); border-radius: 10px; padding: 16px 18px; max-width: 640px; margin-bottom: 16px; }
    .serp-url { font-size: 12px; color: var(--good); }
    .serp-title { font-size: 18px; color: #1a0dab; font-weight: 500; margin: 2px 0 4px; }
    .serp-desc { font-size: 13px; color: var(--ink-secondary); margin: 0; }
    .lightbox {
      position: fixed; inset: 0; z-index: 80; display: flex; align-items: center; justify-content: center; padding: 20px;
      background: rgba(15, 23, 42, 0.72); backdrop-filter: blur(4px);
    }
    .lightbox img { max-width: 94vw; max-height: 88vh; border-radius: 8px; border: 1px solid rgba(255,255,255,0.2); box-shadow: 0 24px 60px rgba(0,0,0,0.4); }
    .toast {
      position: fixed; bottom: 22px; left: 50%; transform: translateX(-50%) translateY(18px);
      background: var(--ink); color: #fff; padding: 9px 16px; border-radius: 999px;
      font-size: 13px; font-weight: 500; opacity: 0; pointer-events: none; z-index: 90;
      transition: opacity 0.2s ease, transform 0.25s var(--ease-out);
    }
    .toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }
    .report-footer { text-align: center; font-size: 12px; color: var(--ink-muted); margin-top: 28px; }
    .print-section { display: none; }
    @media print {
      .ambient-wash, .tabs, .btn-row, .copy-btn, .toast, .lightbox { display: none !important; }
      body { background: #fff; }
      .container { padding: 0; max-width: none; }
      .card, .header, .score-tile { box-shadow: none; break-inside: avoid; }
      #reportRoot { display: none !important; }
      .print-section { display: block !important; }
      .bar-fill { width: var(--print-w, 0%) !important; }
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }
    }
  </style>
</head>
<body>
  <div class="ambient-wash" aria-hidden="true"></div>
  <div class="container">
    <header class="header enter">
      <div>
        <div class="brand">
          <svg width="20" height="20" viewBox="0 0 32 32" fill="none" aria-hidden="true">
            <rect width="32" height="32" rx="8" fill="#0F172A" />
            <circle cx="14.5" cy="14.5" r="6.5" stroke="#2DD4BF" stroke-width="2.4" />
            <path d="M19.5 19.5L24 24" stroke="#2DD4BF" stroke-width="2.4" stroke-linecap="round" />
            <path d="M12 14.7L13.8 16.5L17.4 12.7" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>SitePulse · Standalone Report</span>
        </div>
        <h1 class="url-title">${esc(report.pageTitle || report.url)}</h1>
        <div class="meta-row">
          <a href="${esc(safeHref(report.url))}" target="_blank" rel="noopener noreferrer" class="mono">${esc(report.url)}</a>
          <span>·</span>
          <span>${esc(new Date(report.completedAt).toLocaleString())}</span>
          <span>·</span>
          <span class="tabular">${(report.durationMs / 1000).toFixed(1)}s</span>
          <span>·</span>
          <span class="tabular">${report.summary.totalIssues} issue(s) (${report.summary.criticalIssues} critical)</span>
          ${report.scanConfig ? `<span>·</span><span>WCAG ${esc(report.scanConfig.wcagVersion)} ${esc(report.scanConfig.wcagLevel)} · ${esc(report.scanConfig.viewportMode)}</span>` : ''}
        </div>
      </div>

      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
        <div class="overall-box">
          <div class="ring-wrap">
            <svg class="ring-svg" viewBox="0 0 80 80" width="76" height="76" aria-hidden="true">
              <circle class="ring-track" cx="40" cy="40" r="33" />
              <circle class="ring-fill" id="overallRing" cx="40" cy="40" r="33" />
            </svg>
            <span class="ring-val tabular" id="overallScoreNum">0</span>
          </div>
          <div>
            <div style="font-size:11px;color:var(--ink-muted);font-weight:700;text-transform:uppercase;letter-spacing:0.06em;">Grade</div>
            <div style="font-family:'Plus Jakarta Sans',sans-serif;font-size:28px;font-weight:800;line-height:1.1;">${esc(report.overallGrade)}</div>
          </div>
        </div>
        <div class="btn-row">
          <button class="action-btn" onclick="window.print()">Print / PDF</button>
          <button class="action-btn" id="downloadCsvBtn">Download CSV</button>
          <button class="action-btn action-btn-primary" id="downloadJsonBtn">Download JSON</button>
        </div>
      </div>
    </header>

    <nav class="tabs" id="tabNav" aria-label="Report sections"></nav>
    <main id="reportRoot"></main>
    <div id="printRoot" class="print-section"></div>
    <footer class="report-footer">Generated by <strong>SitePulse</strong> · Scores are proprietary quality indicators (not WCAG certification) · axe-core · Optional WAVE · Lighthouse</footer>
  </div>

  <div id="lightbox" class="lightbox" hidden onclick="this.hidden=true"><img id="lightboxImg" src="" alt="Expanded viewport capture" /></div>
  <div id="toast" class="toast" role="status"></div>

  <script>
    const REPORT = ${reportDataJson};
    const CIRC = ${ringCircumference.toFixed(4)};
    const CATEGORY_LABELS = {
      accessibility: 'Accessibility Compliance',
      viewports: 'Responsive & Visual Quality',
      viewport: 'Responsive & Visual Quality',
      images: 'Media & Asset Quality',
      links: 'Link Integrity & Network Health',
      network: 'Link Integrity & Network Health',
      seo: 'SEO Essentials',
      performance: 'Performance & Core Web Vitals',
    };
    const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    const safeHref = (raw) => {
      const str = String(raw ?? '').trim();
      if (!str) return '#';
      if (str.startsWith('#')) return str;
      try {
        const u = new URL(str);
        return (u.protocol === 'http:' || u.protocol === 'https:') ? u.toString() : '#';
      } catch {
        return '#';
      }
    };
    const formatEngineSource = (raw) => {
      const norm = String(raw || '').toLowerCase();
      if (norm === 'wave-api') return 'WebAIM WAVE API';
      if (norm === 'wave-heuristic-fallback' || norm === 'wave-heuristic') return 'SitePulse Supplemental Accessibility Checks';
      if (norm === 'axe' || norm === 'axe-core') return 'axe-core';
      if (norm === 'lighthouse') return 'Lighthouse';
      return raw || 'SitePulse';
    };
    const scoreColor = (s) => s === null ? 'var(--ink-muted)' : s >= 85 ? 'var(--good)' : s >= 60 ? 'var(--warn)' : 'var(--bad)';
    const barColor = (s) => s === null ? '#cbd5e1' : s >= 85 ? 'var(--good-bar)' : s >= 60 ? 'var(--warn-bar)' : 'var(--bad-bar)';
    const badgeClass = (sev) => ({critical:'badge-critical',serious:'badge-serious',moderate:'badge-moderate',minor:'badge-minor',info:'badge-info',informational:'badge-info',pass:'badge-pass',warn:'badge-warn',warning:'badge-warn',error:'badge-fail',fail:'badge-fail',opportunity:'badge-info',good:'badge-good','needs-work':'badge-needs-work',poor:'badge-poor',skipped:'badge-skipped',unavailable:'badge-skipped'}[String(sev||'').toLowerCase()] || 'badge-info');

    // Animate overall ring and score count-up
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (REPORT.overallScore !== null && Number.isFinite(REPORT.overallScore)) {
        document.getElementById('overallRing').style.strokeDashoffset = String(CIRC * (1 - REPORT.overallScore / 100));
      }
    }));
    (function countUp() {
      const node = document.getElementById('overallScoreNum');
      if (REPORT.overallScore === null || !Number.isFinite(REPORT.overallScore)) {
        node.textContent = 'N/A';
        return;
      }
      const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduce) { node.textContent = String(REPORT.overallScore); return; }
      const start = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - start) / 850);
        node.textContent = String(Math.round(REPORT.overallScore * (1 - Math.pow(1 - t, 3))));
        if (t < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    })();

    const toastEl = document.getElementById('toast');
    let toastTimer;
    const showToast = (msg) => {
      toastEl.textContent = msg;
      toastEl.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1800);
    };

    document.getElementById('downloadJsonBtn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(REPORT, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = REPORT.id + '.json';
      a.click();
    });

    document.getElementById('downloadCsvBtn').addEventListener('click', () => {
      const cell = (v) => {
        let s = String(v ?? '');
        if (/^[=+\\-@\\t\\r]/.test(s)) s = "'" + s;
        return '"' + s.replace(/"/g, '""') + '"';
      };
      const engineParts = [];
      if (REPORT.engineVersions) {
        engineParts.push('sitepulse=' + REPORT.engineVersions.sitepulse, 'node=' + REPORT.engineVersions.node);
        if (REPORT.engineVersions.axeCore) engineParts.push('axe-core=' + REPORT.engineVersions.axeCore);
        if (REPORT.engineVersions.lighthouse) engineParts.push('lighthouse=' + REPORT.engineVersions.lighthouse);
        if (REPORT.engineVersions.wave) engineParts.push('wave=' + REPORT.engineVersions.wave);
      }
      const catsSummary = (REPORT.categoryScores || []).map(c => c.label + ': ' + (c.score === null ? (c.status === 'unavailable' ? 'N/A' : 'Skipped') : c.score)).join('; ');
      const vpSummary = (REPORT.viewports?.viewports || []).map(v => v.label + ' [' + v.width + 'x' + v.height + ']').join('; ');
      const errSummary = (REPORT.errors || []).map(e => e.module + ': ' + e.message).join(' | ');
      const meta = [REPORT.id, REPORT.finalUrl || REPORT.url, REPORT.completedAt || REPORT.startedAt || '', REPORT.scanConfig?.wcagVersion || REPORT.accessibility?.axe?.wcagVersion || '', REPORT.scanConfig?.wcagLevel || REPORT.accessibility?.axe?.conformanceLevel || '', REPORT.scanConfig?.viewportMode || REPORT.viewports?.mode || '', vpSummary, catsSummary, engineParts.join('; ')];
      const headers = ['Report ID','Scanned URL','Scan Timestamp','WCAG Version','WCAG Level','Testing Mode','Viewports Tested','Audit Categories','Engine Versions','Finding ID','Category','Severity','Status','Confidence','Rule ID','Engine Source','Title','Description','Selector','Evidence','WCAG Criteria','Viewport','Affected Nodes','Requires Manual Review','Suggested Fix','Scan Errors'];
      const rows = [headers.map(cell).join(',')];
      const findings = REPORT.findings || [];
      if (findings.length) {
        for (const f of findings) {
          const src = (f.sources?.length ? f.sources : [f.source]).map(formatEngineSource).join('; ');
          rows.push([...meta, f.id, CATEGORY_LABELS[f.category] || f.category, f.severity, f.status, f.confidence, f.ruleId, src, f.title, f.description, f.selector || '', f.evidence || '', (f.wcagCriteria || []).join('; '), f.viewport || '', f.affectedNodesCount ?? '', f.requiresManualReview ? 'Yes' : 'No', f.recommendation, errSummary].map(cell).join(','));
        }
      } else {
        rows.push([...meta, '', '', 'Informational', errSummary ? 'Unverified' : 'Passed', 'High', errSummary ? 'scan-errors' : 'no-findings', 'SitePulse', errSummary ? 'Scan completed with partial module error(s)' : 'No findings recorded', '', '', '', '', '', 0, 'Yes', '', errSummary].map(cell).join(','));
      }
      const blob = new Blob([rows.join('\\r\\n') + '\\r\\n'], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = REPORT.id + '.csv';
      a.click();
    });

    const tabs = [
      { id: 'overview', label: 'Overview' },
      { id: 'a11y', label: 'Accessibility Compliance' },
      { id: 'viewports', label: 'Responsive & Visual Quality' },
      { id: 'images', label: 'Media & Asset Quality' },
      { id: 'links', label: 'Link Integrity & Network Health' },
      { id: 'seo', label: 'SEO Essentials' },
      { id: 'performance', label: 'Performance & Core Web Vitals' },
      { id: 'ai', label: 'Smart Remediation' },
    ];

    function renderOverview() {
      const cats = REPORT.categoryScores.map((c, i) => \`
        <div class="score-tile" style="--delay:\${i * 50}ms">
          <div class="cat-top">
            <span style="font-size:12px;color:var(--ink-muted);font-weight:600;">\${esc(c.label)}</span>
            <span class="badge \${badgeClass(c.status)}">\${c.score === null ? (c.status === 'unavailable' ? 'N/A' : 'Skip') : esc(c.grade)}</span>
          </div>
          <div class="cat-score-val tabular" style="color:\${scoreColor(c.score)}">\${c.score === null ? '—' : c.score}</div>
          <div class="bar-track"><div class="bar-fill" data-w="\${c.score ?? 0}" style="--print-w:\${c.score ?? 0}%;background:\${barColor(c.score)};"></div></div>
        </div>
      \`).join('');
      const ai = REPORT.aiRemediation;
      const aiLabel = (p, m) => p === 'azure-openai' ? 'Azure OpenAI' + (m ? ' (' + esc(m) + ')' : '') : p === 'gemini' ? 'Gemini AI' : 'Built-in Engine';
      const summary = ai ? \`
        <div class="card">
          <div class="issue-head" style="margin-bottom:10px;">
            <h2 style="margin:0;">Executive Summary</h2>
            <span class="badge \${ai.provider !== 'built-in-engine' ? 'badge-good' : 'badge-info'}">\${aiLabel(ai.provider, ai.model)}</span>
          </div>
          <p style="margin:0 0 14px;color:var(--ink-secondary);">\${esc(ai.executiveSummary)}</p>
          \${ai.topPriorities?.length ? '<ol class="priority-list">' + ai.topPriorities.map((p, i) => '<li class="priority-item"><span class="priority-num tabular">' + (i + 1) + '</span><span>' + esc(p) + '</span></li>').join('') + '</ol>' : ''}
        </div>\` : '';
      const errorsBlock = (REPORT.isPartial || REPORT.incompleteCategories?.length || REPORT.errors?.length) ? \`
        <div class="card" style="border-color:#fde68a;background:#fffbeb;">
          <h3 style="color:#92400e;">\${REPORT.isPartial ? 'Partial Audit Report — Some checks did not finish' : 'Partial Scan Errors (' + (REPORT.errors?.length || 0) + ')'}</h3>
          \${REPORT.incompleteCategories?.length ? '<p style="margin:0 0 8px;color:#92400e;font-size:13px;"><strong>Incomplete categories (score N/A, not fabricated):</strong> ' + REPORT.incompleteCategories.map(c => esc(c)).join(', ') + '</p>' : ''}
          \${REPORT.errors?.length ? '<ul class="detail-list">' + REPORT.errors.map(e => '<li><strong>' + esc(e.module) + ':</strong> ' + esc(e.message) + '</li>').join('') + '</ul>' : ''}
        </div>\` : '';
      const ev = REPORT.engineVersions;
      const durations = REPORT.categoryDurationsMs ? Object.entries(REPORT.categoryDurationsMs) : [];
      const engineMeta = (ev || REPORT.scanConfig || durations.length) ? \`
        <div class="card">
          <h3>Scan Metadata &amp; Engine Versions</h3>
          <div class="metrics-grid" style="margin-bottom:\${durations.length ? '12px' : '0'};">
            \${REPORT.scanConfig ? '<div class="metric-box"><div class="metric-label">WCAG Target</div><div class="metric-val" style="font-size:16px;">' + esc(REPORT.scanConfig.wcagVersion + ' ' + REPORT.scanConfig.wcagLevel) + '</div></div>' : ''}
            \${REPORT.scanConfig ? '<div class="metric-box"><div class="metric-label">Responsive Mode</div><div class="metric-val" style="font-size:16px;">' + esc(REPORT.scanConfig.viewportMode) + '</div></div>' : ''}
            \${ev?.axeCore ? '<div class="metric-box"><div class="metric-label">axe-core</div><div class="metric-val mono" style="font-size:15px;">v' + esc(ev.axeCore) + '</div></div>' : ''}
            \${ev?.wave ? '<div class="metric-box"><div class="metric-label">Supplemental A11y</div><div class="metric-val" style="font-size:13px;">' + esc(ev.wave) + '</div></div>' : ''}
            \${ev?.lighthouse ? '<div class="metric-box"><div class="metric-label">Lighthouse</div><div class="metric-val mono" style="font-size:15px;">v' + esc(ev.lighthouse) + '</div></div>' : ''}
            \${ev?.sitepulse ? '<div class="metric-box"><div class="metric-label">SitePulse</div><div class="metric-val mono" style="font-size:15px;">v' + esc(ev.sitepulse) + '</div></div>' : ''}
          </div>
          \${durations.length ? '<div style="font-size:12px;color:var(--ink-muted);"><strong>Stage durations:</strong> ' + durations.map(([k, ms]) => esc(k) + ' ' + (ms / 1000).toFixed(2) + 's').join(' · ') + '</div>' : ''}
        </div>\` : '';
      return '<div class="grid-scores">' + cats + '</div>' + errorsBlock + summary +
        '<div class="card"><h3>Issue Severity Breakdown</h3><div class="metrics-grid">' +
        ['critical','serious','moderate','minor'].map(k => \`<div class="metric-box"><div class="metric-label">\${k}</div><div class="metric-val tabular">\${REPORT.summary[k + 'Issues']}</div></div>\`).join('') +
        '</div></div>' + engineMeta;
    }

    function renderA11y() {
      const axe = REPORT.accessibility?.axe;
      const wave = REPORT.accessibility?.wave;
      let html = '';
      if (axe) {
        const bpList = Array.isArray(axe.bestPracticeViolations) ? axe.bestPracticeViolations : [];
        const std = axe.standard || (axe.wcagVersion && axe.conformanceLevel ? 'WCAG ' + axe.wcagVersion + ' ' + axe.conformanceLevel : 'WCAG 2.2 AA');
        html += \`<div class="card"><div class="issue-head" style="margin-bottom:10px;"><h2 style="margin:0;">Accessibility Compliance · axe-core (\${esc(std)})</h2><span class="badge \${badgeClass(axe.score>=85?'good':axe.score>=60?'warn':'bad')}">\${axe.score}/100</span></div>
          <p style="font-size:13px;color:var(--ink-muted);margin-top:0;">\${axe.axeVersion ? 'axe-core v' + esc(axe.axeVersion) + ' · ' : ''}\${axe.violationCount} automated WCAG violation rule(s) (\${axe.totalAffectedNodes} affected node(s)) · \${axe.passesCount} passed · \${axe.incompleteCount} incomplete\${bpList.length ? ' · ' + bpList.length + ' separate best-practice rule(s)' : ''}</p>
          \${axe.complianceDisclaimer ? '<div class="note note-warn">' + esc(axe.complianceDisclaimer) + '</div>' : ''}
          \${axe.tagsUsed?.length ? '<div style="font-size:12px;color:var(--ink-muted);margin-bottom:10px;">Active WCAG tags: ' + axe.tagsUsed.map(t => '<span class="badge badge-info mono" style="margin-right:4px;text-transform:none;">' + esc(t) + '</span>').join('') + '</div>' : ''}
          \${axe.unsupportedTagNotes?.length ? '<div class="note">' + axe.unsupportedTagNotes.map(n => '<div>' + esc(n) + '</div>').join('') + '</div>' : ''}
          \${axe.excludedObsoleteCriteria?.length ? '<div class="note"><strong>Excluded obsolete SC 4.1.1 rule(s):</strong> ' + axe.excludedObsoleteCriteria.map(id => '<span class="mono">' + esc(id) + '</span>').join(', ') + ' (removed in WCAG 2.2)</div>' : ''}
          \${axe.violations.length === 0 ? '<div class="note">Zero automated axe-core WCAG violations found. Manual review is still required for full conformance.</div>' : axe.violations.map(v => \`
            <div class="issue-item">
              <div class="issue-head">
                <div class="issue-title">\${esc(v.help)} <span class="mono" style="font-size:12px;font-weight:500;color:var(--ink-muted);">(\${esc(v.id)})</span></div>
                <div style="display:flex;gap:6px;"><span class="badge \${badgeClass(v.impact)}">\${esc(v.impact)}</span> <span class="badge badge-info">\${v.nodeCount} node(s)</span></div>
              </div>
              <div class="issue-desc">\${esc(v.description)}</div>
              <div style="font-size:12px;color:var(--ink-muted);margin-top:6px;">\${v.wcagCriteria.map(c => '<span class="mono" style="margin-right:8px;">' + esc(c) + '</span>').join('')}</div>
              \${v.nodes[0]?.html ? '<div class="code-wrap"><pre class="code">' + esc(v.nodes[0].html) + '</pre></div>' : ''}
            </div>\`).join('')}
          \${axe.manualVerificationRequirements?.length ? '<details class="detail-panel"><summary>Manual Verification Requirements (' + axe.manualVerificationRequirements.length + ')</summary><ul class="detail-list">' + axe.manualVerificationRequirements.map(m => '<li>' + esc(m) + '</li>').join('') + '</ul></details>' : ''}
          \${axe.untestedSuccessCriteria?.length ? '<details class="detail-panel"><summary>Untested Success Criteria (' + axe.untestedSuccessCriteria.length + ')</summary><ul class="detail-list">' + axe.untestedSuccessCriteria.map(m => '<li>' + esc(m) + '</li>').join('') + '</ul></details>' : ''}
        </div>\`;
        if (bpList.length > 0) {
          html += \`<div class="card"><div class="issue-head" style="margin-bottom:8px;"><h2 style="margin:0;">Best-Practice Rules (Separate from WCAG Conformance)</h2><span class="badge badge-info">\${bpList.length} rule(s)</span></div>
            <p style="font-size:12.5px;color:var(--ink-muted);margin-top:0;">Rules tagged <span class="mono">best-practice</span> do not affect WCAG violation counts or conformance score.</p>
            \${bpList.map(v => \`<div class="issue-item"><div class="issue-head"><div class="issue-title">\${esc(v.help)} <span class="mono" style="font-size:12px;font-weight:500;color:var(--ink-muted);">(\${esc(v.id)})</span></div><div style="display:flex;gap:6px;"><span class="badge badge-info">Best practice</span><span class="badge \${badgeClass(v.impact)}">\${esc(v.impact)}</span><span class="badge badge-info">\${v.nodeCount} node(s)</span></div></div><div class="issue-desc">\${esc(v.description)}</div>\${v.nodes[0]?.html ? '<div class="code-wrap"><pre class="code">' + esc(v.nodes[0].html) + '</pre></div>' : ''}</div>\`).join('')}
          </div>\`;
        }
      }
      if (wave) {
        const waveLabel = wave.label || (wave.source === 'wave-api' ? 'WebAIM WAVE API' : 'SitePulse Supplemental Accessibility Checks');
        const isOfficial = wave.source === 'wave-api';
        html += \`<div class="card"><div class="issue-head" style="margin-bottom:10px;"><div><h2 style="margin:0;">\${esc(waveLabel)}</h2><div style="font-size:12px;color:var(--ink-muted);margin-top:2px;">\${isOfficial ? 'Official WebAIM WAVE API response.' : 'Custom DOM heuristic checks — NOT official WebAIM WAVE results.'}</div></div><span class="badge \${badgeClass(wave.score>=85?'good':wave.score>=60?'warn':'bad')}">\${wave.score}/100</span></div>
          \${wave.note ? '<div class="note">' + esc(wave.note) + '</div>' : ''}
          <div class="metrics-grid" style="margin-bottom:14px;">
            \${Object.entries(wave.summary).map(([k,val]) => \`<div class="metric-box"><div class="metric-label">\${esc(k)}</div><div class="metric-val tabular">\${val}</div></div>\`).join('')}
          </div>
          <div class="table-wrap"><table><thead><tr><th>Category</th><th>Rule</th><th>Count</th><th>WCAG</th></tr></thead><tbody>
            \${wave.items.map(i => \`<tr><td><span class="badge \${badgeClass(i.category==='error'?'bad':i.category==='contrast'||i.category==='alert'?'warn':'good')}">\${esc(i.category)}</span></td><td><strong>\${esc(i.description)}</strong>\${i.details ? '<div style="font-size:12px;color:var(--ink-muted);">'+esc(i.details)+'</div>' : ''}</td><td class="tabular">\${i.count}</td><td class="mono" style="font-size:12px;">\${esc(i.wcagHint || '—')}</td></tr>\`).join('')}
          </tbody></table></div>
        </div>\`;
      }
      return html || '<div class="card">Accessibility scan was skipped.</div>';
    }

    function renderViewports() {
      const vp = REPORT.viewports;
      if (!vp) return '<div class="card">Responsive &amp; Visual Quality testing was skipped.</div>';
      const modeLabel = vp.mode === 'device' ? 'Device Simulation' : vp.mode === 'custom' ? 'Custom Viewport' : vp.mode === 'smart' ? 'Smart Scan' : 'Fixed Viewports (Legacy)';
      return \`<div class="card"><h2>Responsive &amp; Visual Quality · \${esc(modeLabel)} (click any screenshot to zoom)</h2>
        <div class="note">
          \${vp.breakpointDiscoveryNote ? '<div>' + esc(vp.breakpointDiscoveryNote) + '</div>' : 'Testing discrete breakpoints complements — and does not replace — checking fluid behavior between breakpoints.'}
          \${vp.discoveredBreakpoints?.length ? '<div style="margin-top:4px;"><strong>Discovered CSS breakpoints:</strong> ' + vp.discoveredBreakpoints.map(bp => '<span class="mono" style="margin-right:6px;">' + bp + 'px</span>').join('') + '</div>' : ''}
          <div style="margin-top:4px;">Dashed <strong>red</strong> outlines mark overflowing elements; dotted <strong>amber</strong> outlines mark tap targets under 24×24px.</div>
        </div>
        <div class="vp-grid">
          \${vp.viewports.map(v => {
            const chrome = v.isMobile
              ? '<div class="device-chrome"><span class="device-pill"></span><span class="mono" style="margin-left:auto;font-size:10px;color:var(--ink-muted);">' + v.width + '×' + v.height + '</span></div>'
              : '<div class="device-chrome"><span class="device-dot"></span><span class="device-dot"></span><span class="device-dot"></span><span class="mono" style="margin-left:auto;font-size:10px;color:var(--ink-muted);">' + v.width + '×' + v.height + '</span></div>';
            const shot = v.annotatedScreenshotBase64 || v.screenshotBase64;
            return \`<div class="issue-item" style="margin:0;">
              <div class="issue-head">
                <strong>\${esc(v.label)}</strong>
                <span class="badge \${badgeClass(v.score>=85?'good':v.score>=60?'warn':'bad')}">\${v.score}/100</span>
              </div>
              \${v.selectionReason ? '<div class="vp-reason">' + esc(v.selectionReason) + '</div>' : ''}
              <div style="display:flex;flex-wrap:wrap;gap:2px 10px;font-size:12px;color:var(--ink-muted);margin-top:4px;">
                <span style="white-space:nowrap;">Overflow: <strong>\${v.hasHorizontalOverflow ? v.overflowPx + 'px' : 'None'}</strong></span>
                <span style="white-space:nowrap;">Small targets: <strong>\${v.smallTapTargetsCount}</strong></span>
                <span style="white-space:nowrap;">Small text: <strong>\${v.smallTextElementsCount}</strong></span>\${v.textClippingCount ? '<span style="white-space:nowrap;">Clipping: <strong>' + v.textClippingCount + '</strong></span>' : ''}\${v.overlapCount ? '<span style="white-space:nowrap;">Overlap: <strong>' + v.overlapCount + '</strong></span>' : ''}\${v.fixedObstructionCount ? '<span style="white-space:nowrap;">Fixed: <strong>' + v.fixedObstructionCount + '</strong></span>' : ''}
              </div>
              \${shot ? \`<div class="device-frame" data-zoom="1">\${chrome}<img class="vp-shot" src="data:image/jpeg;base64,\${shot}" alt="\${esc(v.label)} screenshot" /></div>\` : ''}
              \${v.issues.map(i => {
                const dims = i.viewportWidth && i.viewportHeight ? i.viewportWidth + '×' + i.viewportHeight : v.width + '×' + v.height;
                const st = i.status === 'Needs Review' ? '<span class="badge badge-warn">Needs Review</span> ' : '';
                const prefix = /^\\[\\d+[×x]\\d+\\]/.test(i.message) ? '' : '<span class="mono" style="color:var(--ink-muted);font-size:11px;">[' + dims + ']</span> ';
                return \`<div style="font-size:12px;margin-top:8px;">\${st}<span class="badge \${badgeClass(i.severity)}">\${esc(i.severity)}</span> \${prefix}\${esc(i.message)}</div>\`;
              }).join('')}
            </div>\`;
          }).join('')}
        </div></div>\`;
    }

    function renderImages() {
      const im = REPORT.images;
      if (!im) return '<div class="card">Media &amp; Asset Quality audit was skipped.</div>';
      const isLegacyImages = im.loadedCount === undefined;
      const imgStatusBadge = (st) => st === 'Confirmed Broken' || st === 'Legacy: Not Loaded' ? 'badge-bad' : st === 'Loaded' ? 'badge-pass' : 'badge-warn';
      const videos = im.videos || [];
      const audios = im.audios || [];
      return \`<div class="card"><h2>Media &amp; Asset Quality (\${im.totalImages} img\${im.pictureCount ? ', ' + im.pictureCount + ' picture' : ''}\${im.videoCount ? ', ' + im.videoCount + ' video' : ''}\${im.audioCount ? ', ' + im.audioCount + ' audio' : ''})</h2>
        <div class="metrics-grid" style="margin-bottom:16px;">
          <div class="metric-box"><div class="metric-label">Total Size</div><div class="metric-val tabular">\${esc(im.totalSizeFormatted)}</div></div>
          <div class="metric-box"><div class="metric-label">Missing Alt</div><div class="metric-val tabular">\${im.missingAltCount}</div></div>
          <div class="metric-box"><div class="metric-label">\${isLegacyImages ? 'Broken (Legacy)' : 'Confirmed Broken'}</div><div class="metric-val tabular">\${im.brokenCount}</div></div>
          <div class="metric-box"><div class="metric-label">Inline SVG / Video / Audio</div><div class="metric-val tabular" style="font-size:16px;">\${im.inlineSvgCount} / \${im.videoCount ?? 0} / \${im.audioCount ?? 0}</div></div>
        </div>
        \${im.images.length === 0 ? '<div class="note">No &lt;img&gt; elements found on this page.</div>' : \`
        <div class="table-wrap"><table><thead><tr><th>Source</th><th>Load Status</th><th>Format / Size</th><th>Natural / Rendered</th><th>Alt</th><th>Issues</th></tr></thead><tbody>
          \${im.images.map(img => {
            const st = img.loadStatus || (img.isLoaded ? 'Loaded' : 'Legacy: Not Loaded');
            return \`<tr>
            <td class="mono" style="font-size:11px;max-width:240px;word-break:break-all;">\${esc(img.src)}\${img.evidence ? '<div style="font-family:Inter,sans-serif;color:var(--ink-muted);margin-top:2px;">'+esc(img.evidence)+'</div>' : ''}</td>
            <td><span class="badge \${imgStatusBadge(st)}">\${esc(st)}</span></td>
            <td class="tabular"><span class="badge badge-info">\${esc(img.format)}</span><div style="margin-top:2px;font-size:12px;">\${esc(img.fileSizeFormatted)}</div></td>
            <td class="mono tabular" style="font-size:12px;">\${img.naturalWidth}×\${img.naturalHeight} / \${img.renderedWidth}×\${img.renderedHeight}</td>
            <td><span class="badge \${img.altStatus==='missing'?'badge-bad':img.altStatus==='empty'?'badge-warn':'badge-pass'}">\${esc(img.altStatus)}</span></td>
            <td style="font-size:12px;">\${img.issues.filter(x=>x.severity!=='info').map(x=>esc(x.message)).join('<br/>') || '<span style="color:var(--good);font-weight:600;">OK</span>'}</td>
          </tr>\`;
          }).join('')}
        </tbody></table></div>\`}
        \${videos.length ? '<h3 style="margin-top:16px;">Video Elements (' + videos.length + ')</h3><div class="table-wrap"><table><thead><tr><th>Selector</th><th>Status</th><th>Captions</th><th>Issues</th></tr></thead><tbody>' + videos.map(v => \`<tr><td class="mono">\${esc(v.selector)}</td><td><span class="badge \${badgeClass(v.loadStatus==='Confirmed Broken'?'fail':v.loadStatus==='Loaded'?'pass':'warn')}">\${esc(v.loadStatus)}</span></td><td>\${v.hasCaptionTrack ? v.captionTrackCount + ' track(s) (verify accuracy)' : 'None detected'}</td><td style="font-size:12px;">\${v.issues.map(i => esc(i.message)).join('<br/>') || 'OK'}</td></tr>\`).join('') + '</tbody></table></div>' : ''}
        \${audios.length ? '<h3 style="margin-top:16px;">Audio Elements (' + audios.length + ')</h3><div class="table-wrap"><table><thead><tr><th>Selector</th><th>Status</th><th>Transcript</th><th>Issues</th></tr></thead><tbody>' + audios.map(a => \`<tr><td class="mono">\${esc(a.selector)}</td><td><span class="badge \${badgeClass(a.loadStatus==='Confirmed Broken'?'fail':a.loadStatus==='Loaded'?'pass':'warn')}">\${esc(a.loadStatus)}</span></td><td>\${esc(a.transcriptStatus)}</td><td style="font-size:12px;">\${a.issues.map(i => esc(i.message)).join('<br/>')}</td></tr>\`).join('') + '</tbody></table></div>' : ''}
      </div>\`;
    }

    function renderLinks() {
      const ln = REPORT.linksNetwork;
      if (!ln) return '<div class="card">Link Integrity &amp; Network Health audit was skipped.</div>';
      const isLegacyLinks = ln.workingLinksCount === undefined;
      const inferLegacyLinkCls = (l) => {
        if (l.classification) return l.classification;
        if (l.status === 404 || l.status === 410) return 'Confirmed Broken';
        if (l.status === 401 || l.status === 403 || l.status === 451) return 'Access Restricted';
        if (l.status === 429) return 'Rate Limited';
        if (l.ok) return l.redirected ? 'Redirected' : 'Working';
        return 'Unverified';
      };
      const linkBadge = (cls) => {
        if (cls === 'Confirmed Broken') return 'badge-bad';
        if (cls === 'Working') return 'badge-pass';
        if (cls === 'Redirected') return 'badge-warn';
        return 'badge-info';
      };
      return \`<div class="card"><h2>Link Integrity &amp; Network Health</h2>
        <div class="metrics-grid" style="margin-bottom:16px;">
          <div class="metric-box"><div class="metric-label">Checked</div><div class="metric-val tabular">\${ln.linksChecked}/\${ln.totalLinksFound}</div></div>
          <div class="metric-box"><div class="metric-label">\${isLegacyLinks ? 'Broken (Legacy)' : 'Confirmed Broken'}</div><div class="metric-val tabular">\${ln.brokenLinksCount}</div></div>
          <div class="metric-box"><div class="metric-label">Restricted / Rate Ltd</div><div class="metric-val tabular" style="font-size:18px;">\${isLegacyLinks ? '—' : ((ln.accessRestrictedLinksCount ?? 0) + ' / ' + (ln.rateLimitedLinksCount ?? 0))}</div></div>
          <div class="metric-box"><div class="metric-label">Timed Out / Unv.</div><div class="metric-val tabular" style="font-size:18px;">\${isLegacyLinks ? '—' : ((ln.timedOutLinksCount ?? 0) + ' / ' + ((ln.unverifiedLinksCount ?? 0) + (ln.networkErrorLinksCount ?? 0)))}</div></div>
        </div>
        \${ln.excludedByLimitCount ? '<div class="note">' + ln.excludedByLimitCount + ' link(s) excluded by the configured scan limit (maxLinks).</div>' : ''}
        \${ln.failedRequests.length ? '<h3>Failed Network Requests</h3><div class="table-wrap" style="margin-bottom:16px;"><table><thead><tr><th>Method</th><th>Status</th><th>Type</th><th>URL</th></tr></thead><tbody>' + ln.failedRequests.map(r => \`<tr><td class="mono">\${esc(r.method)}</td><td><span class="badge \${r.status===404||r.status===410?'badge-bad':'badge-warn'}">\${esc(r.status ?? r.errorText)}</span></td><td>\${esc(r.resourceType)}</td><td class="mono" style="font-size:11px;word-break:break-all;">\${esc(r.url)}</td></tr>\`).join('') + '</tbody></table></div>' : ''}
        <h3>Checked Links</h3>
        <div class="table-wrap"><table><thead><tr><th>Classification</th><th>Code</th><th>Link Text</th><th>URL</th><th>Time</th></tr></thead><tbody>
          \${ln.links.map(l => {
            const cls = inferLegacyLinkCls(l);
            return \`<tr><td><span class="badge \${linkBadge(cls)}">\${esc(cls)}</span></td><td class="tabular">\${esc(l.status ?? '—')}</td><td>\${esc(l.text)}</td><td class="mono" style="font-size:11px;word-break:break-all;">\${esc(l.url)}\${l.evidence ? '<div style="font-family:Inter,sans-serif;color:var(--ink-muted);margin-top:2px;">'+esc(l.evidence)+'</div>' : ''}</td><td class="tabular">\${l.responseTimeMs !== null ? l.responseTimeMs + 'ms' : '—'}</td></tr>\`;
          }).join('')}
        </tbody></table></div>
      </div>\`;
    }

    function renderPerformance() {
      const lh = REPORT.lighthouse;
      if (!lh) return '<div class="card">Performance &amp; Core Web Vitals (Lighthouse) was skipped or unavailable.</div>';
      return \`<div class="card"><h2>Performance &amp; Core Web Vitals</h2>
        <div class="grid-scores" style="margin-bottom:16px;">
          \${[['Performance', lh.scores.performance],['Accessibility', lh.scores.accessibility],['Best Practices', lh.scores.bestPractices],['SEO', lh.scores.seo]].map(([lbl,val], i) => \`<div class="score-tile" style="--delay:\${i*50}ms"><div class="cat-top"><span style="font-size:12px;color:var(--ink-muted);font-weight:600;">\${lbl}</span></div><div class="cat-score-val tabular" style="color:\${scoreColor(val)}">\${val ?? '—'}</div><div class="bar-track"><div class="bar-fill" data-w="\${val ?? 0}" style="--print-w:\${val ?? 0}%;background:\${barColor(val)};"></div></div></div>\`).join('')}
        </div>
        <h3>Core Web Vitals &amp; Metrics</h3>
        <div class="metrics-grid" style="margin-bottom:16px;">
          \${lh.metrics.map(m => \`<div class="metric-box"><div class="metric-label">\${esc(m.title)}</div><div class="metric-val tabular" style="font-size:19px;">\${esc(m.displayValue)}</div></div>\`).join('')}
        </div>
        \${lh.opportunities.length ? '<h3>Top Opportunities</h3>' + lh.opportunities.map(o => \`<div class="issue-item"><div class="issue-head"><div class="issue-title">\${esc(o.title)}</div><span class="badge badge-warn">\${esc(o.displayValue || 'Opportunity')}</span></div><div class="issue-desc">\${esc(o.description)}</div></div>\`).join('') : '<div class="note">No major Lighthouse optimization opportunities flagged.</div>'}
      </div>\`;
    }

    function renderSeo() {
      const seo = REPORT.seo;
      if (!seo) return '<div class="card">SEO Essentials audit was skipped.</div>';
      const classify = (c) => c.classification || (c.status === 'fail' ? 'error' : c.status === 'warn' ? 'warning' : 'pass');
      const clsLabel = (cls) => cls === 'error' ? 'Technical Error' : cls === 'warning' ? 'Warning' : cls === 'opportunity' ? 'Opportunity' : 'Passed';
      return \`<div class="card"><div class="issue-head" style="margin-bottom:12px;"><h2 style="margin:0;">SEO Essentials</h2><span class="badge \${badgeClass(seo.score>=85?'good':seo.score>=60?'warn':'bad')}">\${seo.score}/100</span></div>
        <div class="serp-box"><div class="serp-url mono">\${esc(REPORT.finalUrl)}</div><div class="serp-title">\${esc(seo.title || 'Missing <title> tag')}</div><p class="serp-desc">\${esc(seo.metaDescription || 'No meta description provided.')}</p></div>
        <div class="table-wrap"><table><thead><tr><th>Classification</th><th>Check</th><th>Detected Value</th><th>Recommendation</th></tr></thead><tbody>
          \${seo.checks.map(c => {
            const cls = classify(c);
            return \`<tr><td><span class="badge \${badgeClass(cls)}">\${esc(clsLabel(cls))}</span></td><td><strong>\${esc(c.label)}</strong></td><td style="font-size:12px;max-width:280px;word-break:break-word;">\${esc(c.value || '—')}</td><td style="font-size:12px;color:var(--ink-secondary);">\${esc(c.recommendation)}</td></tr>\`;
          }).join('')}
        </tbody></table></div>
      </div>\`;
    }

    function renderAi() {
      const ai = REPORT.aiRemediation;
      if (!ai) return '<div class="card">Smart Remediation was skipped.</div>';
      const isAi = ai.provider !== 'built-in-engine';
      const aiLabel = (p, m) => p === 'azure-openai' ? 'AI-Assisted · Azure OpenAI' + (m ? ' (' + esc(m) + ')' : '') : p === 'gemini' ? 'AI-Assisted · Gemini (' + esc(m) + ')' : 'Rule-Based Engine';
      return \`<div class="card"><div class="issue-head" style="margin-bottom:10px;"><h2 style="margin:0;">Smart Remediation</h2><span class="badge badge-info">\${aiLabel(ai.provider, ai.model)}</span></div>
        \${ai.note ? '<div class="note">' + esc(ai.note) + '</div>' : ''}
        \${isAi ? '<div class="note note-warn">All AI-Assisted code recommendations must be reviewed by a developer before applying to production.</div>' : ''}
        <p style="color:var(--ink-secondary);margin-top:0;">\${esc(ai.executiveSummary)}</p>
        \${ai.fixes.map((f, idx) => {
          const origin = f.label || (isAi ? 'AI-Assisted' : 'Rule-Based');
          return \`
          <div class="issue-item">
            <div class="issue-head">
              <div class="issue-title">\${esc(f.title)}</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;"><span class="badge badge-info">\${esc(origin)}</span>\${f.needsReview ? '<span class="badge badge-warn">Needs review</span>' : ''}<span class="badge \${badgeClass(f.severity)}">\${esc(f.severity)}</span>\${f.status ? '<span class="badge ' + badgeClass(f.status) + '">' + esc(f.status) + '</span>' : ''}\${f.confidence ? '<span class="badge badge-info">' + esc(f.confidence) + ' conf.</span>' : ''}</div>
            </div>
            <div style="font-size:12px;color:var(--ink-muted);margin-top:4px;">\${esc(CATEGORY_LABELS[f.category] || f.category)} · \${esc(f.source)}\${f.wcagOrStandard ? ' · ' + esc(f.wcagOrStandard) : ''}</div>
            \${f.selector ? '<div style="font-size:12px;margin-top:4px;"><strong>Selector:</strong> <span class="mono">' + esc(f.selector) + '</span></div>' : ''}
            \${f.evidence ? '<div style="font-size:12px;margin-top:2px;"><strong>Evidence:</strong> <span class="mono">' + esc(f.evidence) + '</span></div>' : ''}
            <p class="issue-desc"><strong>Why it matters:</strong> \${esc(f.explanation)} \${esc(f.impact)}</p>
            <div class="fix-callout"><strong>Suggested fix:</strong> \${esc(f.suggestedFix)}\${f.reviewReason ? '<div style="margin-top:6px;font-size:12px;color:var(--warn);"><strong>Review note:</strong> ' + esc(f.reviewReason) + '</div>' : ''}\${f.verificationInstructions ? '<div style="margin-top:6px;font-size:12px;"><strong>Verification:</strong> ' + esc(f.verificationInstructions) + '</div>' : ''}</div>
            \${f.codeSnippet ? \`<div class="code-wrap"><button class="copy-btn" data-copy="\${idx}">Copy Code</button><pre class="code" id="snip-\${idx}">\${esc(f.codeSnippet)}</pre></div>\` : ''}
            \${f.drupalTwigSnippet ? \`<div style="margin-top:8px;"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--ink-muted);margin-bottom:4px;">Drupal Twig Example</div><div class="code-wrap"><button class="copy-btn" data-copy="twig-\${idx}">Copy Code</button><pre class="code" id="snip-twig-\${idx}">\${esc(f.drupalTwigSnippet)}</pre></div></div>\` : ''}
          </div>\`;
        }).join('')}
      </div>\`;
    }

    const renderers = { overview: renderOverview, a11y: renderA11y, viewports: renderViewports, images: renderImages, links: renderLinks, performance: renderPerformance, seo: renderSeo, ai: renderAi };
    const nav = document.getElementById('tabNav');
    const root = document.getElementById('reportRoot');
    document.getElementById('printRoot').innerHTML = tabs.map(t => renderers[t.id]()).join('');

    function selectTab(id) {
      nav.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === id));
      root.innerHTML = '<div class="enter">' + renderers[id]() + '</div>';
      requestAnimationFrame(() => root.querySelectorAll('[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; }));
      root.querySelectorAll('.copy-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const text = document.getElementById('snip-' + btn.dataset.copy).textContent;
          navigator.clipboard?.writeText(text);
          btn.textContent = 'Copied ✓';
          btn.classList.add('copied');
          showToast('Snippet copied to clipboard');
          setTimeout(() => { btn.textContent = 'Copy Code'; btn.classList.remove('copied'); }, 1500);
        });
      });
      root.querySelectorAll('[data-zoom]').forEach(frame => {
        frame.addEventListener('click', () => {
          const img = frame.querySelector('img');
          document.getElementById('lightboxImg').src = img.src;
          document.getElementById('lightbox').hidden = false;
        });
      });
    }

    nav.innerHTML = tabs.map(t => \`<button class="tab-btn" data-tab="\${t.id}">\${esc(t.label)}</button>\`).join('');
    nav.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => selectTab(btn.dataset.tab)));
    selectTab('overview');
  </script>
</body>
</html>`;
}
