const STAGES = [
  { id: 'page-load', label: 'Page load' },
  { id: 'accessibility-axe', label: 'axe-core WCAG 2.2' },
  { id: 'accessibility-wave', label: 'WAVE scan' },
  { id: 'images', label: 'Images & media' },
  { id: 'links-network', label: 'Links & network' },
  { id: 'seo', label: 'Basic SEO' },
  { id: 'viewports', label: 'Viewports (3)' },
  { id: 'lighthouse', label: 'Lighthouse' },
  { id: 'ai-remediation', label: 'AI fixes' },
];

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'accessibility', label: 'Accessibility' },
  { id: 'viewports', label: 'Viewports' },
  { id: 'images', label: 'Images' },
  { id: 'links', label: 'Links & Network' },
  { id: 'performance', label: 'Lighthouse' },
  { id: 'seo', label: 'SEO' },
  { id: 'ai', label: 'AI Fixes' },
];

const RING_CIRCUMFERENCE = 2 * Math.PI * 33; // ~207.345

const state = {
  report: null,
  activeTab: 'overview',
  a11yFilter: 'all',
  aiFilter: 'all',
  vpMode: 'annotated',
  eventSource: null,
  stageStatuses: {},
  history: [],
  toastTimer: null,
};

const el = (id) => document.getElementById(id);

const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const prefersReducedMotion = () =>
  window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const scoreColor = (score) => {
  if (score === null || score === undefined) return 'var(--ink-muted)';
  if (score >= 85) return 'var(--good)';
  if (score >= 60) return 'var(--warn)';
  return 'var(--bad)';
};

const barColor = (score) => {
  if (score === null || score === undefined) return '#cbd5e1';
  if (score >= 85) return 'var(--good-bar)';
  if (score >= 60) return 'var(--warn-bar)';
  return 'var(--bad-bar)';
};

const badgeCls = (key) => {
  const map = {
    good: 'badge-good',
    pass: 'badge-pass',
    'needs-work': 'badge-needs-work',
    warn: 'badge-warn',
    moderate: 'badge-moderate',
    poor: 'badge-poor',
    fail: 'badge-fail',
    critical: 'badge-critical',
    serious: 'badge-serious',
    minor: 'badge-minor',
    info: 'badge-info',
    skipped: 'badge-skipped',
  };
  return map[key] || 'badge-info';
};

function showToast(message) {
  const toast = el('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('show');
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
}

function animateNumber(node, target, durationMs = 750) {
  if (!node) return;
  if (prefersReducedMotion() || !Number.isFinite(target)) {
    node.textContent = String(target);
    return;
  }
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / durationMs);
    const eased = 1 - Math.pow(1 - t, 3);
    node.textContent = String(Math.round(target * eased));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

async function init() {
  bindEvents();
  await Promise.all([loadHealth(), loadHistory()]);
}

function bindEvents() {
  el('toggleOptionsBtn').addEventListener('click', () => {
    const panel = el('advancedOptions');
    const isOpen = panel.getAttribute('data-open') === 'true';
    const next = !isOpen;
    panel.setAttribute('data-open', String(next));
    panel.setAttribute('aria-hidden', String(!next));
    el('toggleOptionsBtn').setAttribute('aria-expanded', String(next));
  });

  el('auditForm').addEventListener('submit', onSubmitAudit);
  el('openHistoryBtn').addEventListener('click', () => toggleDrawer(true));
  el('closeHistoryBtn').addEventListener('click', () => toggleDrawer(false));
  el('drawerBackdrop').addEventListener('click', () => toggleDrawer(false));

  el('lightboxCloseBtn').addEventListener('click', closeLightbox);
  el('lightboxCloseBackdrop').addEventListener('click', closeLightbox);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeLightbox();
      toggleDrawer(false);
    }
  });
}

function toggleDrawer(open) {
  const drawer = el('historyDrawer');
  const backdrop = el('drawerBackdrop');
  el('openHistoryBtn').setAttribute('aria-expanded', String(open));
  drawer.setAttribute('aria-hidden', String(!open));

  if (open) {
    backdrop.hidden = false;
    requestAnimationFrame(() => {
      backdrop.setAttribute('data-open', 'true');
      drawer.setAttribute('data-open', 'true');
    });
    loadHistory();
  } else {
    backdrop.setAttribute('data-open', 'false');
    drawer.setAttribute('data-open', 'false');
    setTimeout(() => {
      if (backdrop.getAttribute('data-open') === 'false') backdrop.hidden = true;
    }, 260);
  }
}

function openLightbox(src, title) {
  el('lightboxImg').src = src;
  el('lightboxTitle').textContent = title || 'Viewport Screenshot';
  el('lightbox').hidden = false;
}

function closeLightbox() {
  if (!el('lightbox').hidden) {
    el('lightbox').hidden = true;
    el('lightboxImg').src = '';
  }
}

async function loadHealth() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    const wave = el('chipWave');
    const ai = el('chipAi');
    if (data.integrations?.waveConfigured) {
      wave.innerHTML = '<span class="status-dot"></span><span>WAVE: Official API</span>';
      wave.className = 'chip chip-active';
    } else {
      wave.innerHTML = '<span class="status-dot"></span><span>WAVE: Heuristic Mode</span>';
      wave.className = 'chip chip-fallback';
    }
    if (data.integrations?.azureOpenAiConfigured) {
      ai.innerHTML = `<span class="status-dot"></span><span>AI: Azure (${esc(data.integrations.azureDeployment)})</span>`;
      ai.className = 'chip chip-active';
    } else if (data.integrations?.geminiConfigured) {
      ai.innerHTML = `<span class="status-dot"></span><span>AI: Gemini (${esc(data.integrations.geminiModel)})</span>`;
      ai.className = 'chip chip-active';
    } else {
      ai.innerHTML = '<span class="status-dot"></span><span>AI: Built-in Engine</span>';
      ai.className = 'chip chip-fallback';
    }
  } catch {
    el('chipWave').innerHTML = '<span class="status-dot"></span><span>WAVE: Offline</span>';
    el('chipAi').innerHTML = '<span class="status-dot"></span><span>AI: Offline</span>';
  }
}

async function loadHistory() {
  try {
    const res = await fetch('/api/audits');
    const data = await res.json();
    state.history = data.audits || [];
    el('historyCount').textContent = String(state.history.length);
    const list = el('historyList');
    if (state.history.length === 0) {
      list.innerHTML = '<p style="color:var(--ink-muted);font-size:13px;">No saved audits yet. Run your first scan above.</p>';
      return;
    }
    list.innerHTML = state.history
      .map(
        (item) => `
        <button type="button" class="history-item" data-report-id="${esc(item.id)}">
          <div class="history-top">
            <span class="history-title">${esc(item.pageTitle || item.url)}</span>
            <span class="badge ${badgeCls(item.overallScore >= 85 ? 'good' : item.overallScore >= 60 ? 'warn' : 'bad')}">${item.overallScore} · ${esc(item.overallGrade)}</span>
          </div>
          <div class="history-meta mono">${esc(item.url)}</div>
          <div class="history-meta">${new Date(item.completedAt).toLocaleString()} · ${item.totalIssues} issue(s)</div>
        </button>`
      )
      .join('');
    list.querySelectorAll('[data-report-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        toggleDrawer(false);
        openReportById(btn.dataset.reportId);
      });
    });
  } catch {
    el('historyList').innerHTML = '<p style="color:var(--bad);font-size:13px;">Failed to load history.</p>';
  }
}

async function openReportById(id) {
  try {
    const res = await fetch(`/api/audits/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error('Report not found');
    const report = await res.json();
    showReport(report);
  } catch (err) {
    el('formError').textContent = err.message || 'Unable to load report.';
  }
}

async function onSubmitAudit(event) {
  event.preventDefault();
  el('formError').textContent = '';

  const rawUrl = el('urlInput').value.trim();
  if (!rawUrl) {
    el('formError').textContent = 'Please enter a URL to audit.';
    return;
  }

  const payload = {
    url: rawUrl,
    skipLighthouse: !el('optLighthouse').checked,
    skipViewports: !el('optViewports').checked,
    skipImages: !el('optImages').checked,
    skipLinks: !el('optLinks').checked,
    skipSeo: !el('optSeo').checked,
    skipAi: !el('optAi').checked,
    maxLinks: Number(el('optMaxLinks').value) || 40,
  };

  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }

  const btn = el('startAuditBtn');
  btn.disabled = true;
  btn.querySelector('.btn-label').textContent = 'Scanning…';
  el('emptyState').hidden = true;
  el('reportSection').hidden = true;
  el('progressSection').hidden = false;
  el('launcherSection').classList.add('compact');
  el('progressUrl').textContent = rawUrl;
  el('progressMessage').textContent = 'Starting audit job…';
  updateProgressBar(2);
  state.stageStatuses = {};
  renderStages();

  try {
    const res = await fetch('/api/audits', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not start audit.');

    el('progressUrl').textContent = data.url;
    const es = new EventSource(data.streamUrl);
    state.eventSource = es;

    es.addEventListener('progress', (e) => {
      const ev = JSON.parse(e.data);
      updateProgressBar(ev.progress);
      el('progressMessage').textContent = ev.message;
      if (ev.module && ev.module !== 'orchestrator') {
        state.stageStatuses[ev.module] = ev.status;
        renderStages();
      }
    });

    es.addEventListener('done', async (e) => {
      es.close();
      state.eventSource = null;
      updateProgressBar(100);
      const doneData = JSON.parse(e.data);
      btn.disabled = false;
      btn.querySelector('.btn-label').textContent = 'Run Audit';
      showToast(`Audit complete — ${doneData.overallScore}/100 (${doneData.overallGrade})`);
      await loadHistory();
      await openReportById(doneData.reportId);
    });

    es.addEventListener('error', (e) => {
      let msg = 'Audit stream disconnected.';
      try {
        if (e.data) msg = JSON.parse(e.data).message || msg;
      } catch {
        // ignore
      }
      es.close();
      state.eventSource = null;
      el('formError').textContent = msg;
      btn.disabled = false;
      btn.querySelector('.btn-label').textContent = 'Run Audit';
    });
  } catch (err) {
    el('formError').textContent = err.message || 'Failed to launch audit.';
    el('progressSection').hidden = true;
    el('emptyState').hidden = false;
    el('launcherSection').classList.remove('compact');
    btn.disabled = false;
    btn.querySelector('.btn-label').textContent = 'Run Audit';
  }
}

function updateProgressBar(pct) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  el('progressFill').style.width = `${clamped}%`;
  el('progressPct').textContent = `${clamped}%`;
  el('progressBar').setAttribute('aria-valuenow', String(clamped));
}

function renderStages() {
  el('stageList').innerHTML = STAGES.map((stage) => {
    const status = state.stageStatuses[stage.id] || 'pending';
    const icon = status === 'completed' ? '✓' : status === 'running' ? '●' : status === 'failed' ? '✗' : status === 'skipped' ? '–' : '○';
    return `<li class="stage-item ${esc(status)}"><span class="stage-icon" aria-hidden="true">${icon}</span><span>${esc(stage.label)}</span></li>`;
  }).join('');
}

function showReport(report) {
  state.report = report;
  state.activeTab = 'overview';
  state.a11yFilter = 'all';
  state.aiFilter = 'all';

  el('launcherSection').classList.add('compact');
  el('progressSection').hidden = true;
  el('emptyState').hidden = true;
  el('reportSection').hidden = false;

  el('reportTitle').textContent = report.pageTitle || report.url;
  el('reportUrlLink').href = report.url;
  el('reportUrlLink').textContent = report.url;
  el('reportTimestamp').textContent = `Scanned ${new Date(report.completedAt).toLocaleString()}`;
  el('reportDuration').textContent = `${(report.durationMs / 1000).toFixed(1)}s`;
  el('overallIssuesText').textContent = `${report.summary.totalIssues} issue(s)`;

  // Animate overall SVG ring + count-up
  const circle = el('overallRingCircle');
  circle.style.strokeDasharray = String(RING_CIRCUMFERENCE);
  circle.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
  circle.style.stroke = barColor(report.overallScore);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const offset = RING_CIRCUMFERENCE * (1 - report.overallScore / 100);
      circle.style.strokeDashoffset = String(offset);
    });
  });
  animateNumber(el('overallScoreVal'), report.overallScore, 900);
  el('overallGradeVal').textContent = report.overallGrade;

  el('exportHtmlBtn').href = `/api/audits/${encodeURIComponent(report.id)}/export/html`;
  el('downloadHtmlBtn').href = `/api/audits/${encodeURIComponent(report.id)}/export/html?download=1`;
  el('exportJsonBtn').href = `/api/audits/${encodeURIComponent(report.id)}/export/json`;

  renderTabs();
  renderActiveTab();
}

function renderTabs() {
  const bar = el('reportTabs');
  bar.innerHTML = TABS.map(
    (t) => `<button type="button" role="tab" class="tab-btn" data-tab="${t.id}" aria-selected="${state.activeTab === t.id}">${esc(t.label)}</button>`
  ).join('');
  bar.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.activeTab === btn.dataset.tab) return;
      state.activeTab = btn.dataset.tab;
      renderTabs();
      renderActiveTab();
    });
  });
}

function renderActiveTab() {
  const container = el('tabContent');
  const r = state.report;
  if (!r) return;

  container.classList.remove('tab-panel-enter');
  void container.offsetWidth; // trigger reflow for clean re-animation
  container.classList.add('tab-panel-enter');

  switch (state.activeTab) {
    case 'overview':
      container.innerHTML = renderOverview(r);
      animateBars(container);
      break;
    case 'accessibility':
      container.innerHTML = renderAccessibility(r);
      bindA11yEvents();
      break;
    case 'viewports':
      container.innerHTML = renderViewports(r);
      bindViewportEvents();
      break;
    case 'images':
      container.innerHTML = renderImages(r);
      break;
    case 'links':
      container.innerHTML = renderLinks(r);
      break;
    case 'performance':
      container.innerHTML = renderPerformance(r);
      animateBars(container);
      break;
    case 'seo':
      container.innerHTML = renderSeo(r);
      break;
    case 'ai':
      container.innerHTML = renderAiFixes(r);
      bindAiEvents();
      break;
  }

  bindCopyButtons(container);
}

function animateBars(root) {
  requestAnimationFrame(() => {
    root.querySelectorAll('[data-bar-pct]').forEach((bar) => {
      bar.style.width = `${bar.dataset.barPct}%`;
    });
  });
}

function renderOverview(r) {
  const scoreCards = r.categoryScores
    .map(
      (c, i) => `
      <div class="score-tile" style="--delay:${i * 55}ms">
        <div class="score-tile-top">
          <span class="score-tile-label">${esc(c.label)}</span>
          <span class="badge ${badgeCls(c.status)}">${c.score === null ? 'Skip' : esc(c.grade)}</span>
        </div>
        <div class="score-tile-val tabular" style="color:${scoreColor(c.score)}">${c.score === null ? '—' : c.score}</div>
        <div class="mini-bar-track">
          <div class="mini-bar-fill" data-bar-pct="${c.score ?? 0}" style="background:${barColor(c.score)};"></div>
        </div>
      </div>`
    )
    .join('');

  const ai = r.aiRemediation;
  const aiLabel = (p, m) => p === 'azure-openai' ? `Azure OpenAI${m ? ` (${esc(m)})` : ''}` : p === 'gemini' ? `Gemini (${esc(m)})` : 'Built-in Engine';
  const aiSummaryCard = ai
    ? `
      <div class="card">
        <div class="issue-top" style="margin-bottom:10px;">
          <h3 class="section-title" style="margin:0;">Executive Summary</h3>
          <span class="badge ${ai.provider !== 'built-in-engine' ? 'badge-good' : 'badge-info'}">${aiLabel(ai.provider, ai.model)}</span>
        </div>
        <p style="margin:0 0 14px;color:var(--ink-secondary);font-size:14px;">${esc(ai.executiveSummary)}</p>
        ${ai.topPriorities?.length ? `<ol class="priority-list">${ai.topPriorities.map((p, i) => `<li class="priority-item"><span class="priority-num tabular">${i + 1}</span><span>${esc(p)}</span></li>`).join('')}</ol>` : ''}
      </div>`
    : '';

  return `
    <div class="score-grid">${scoreCards}</div>
    ${aiSummaryCard}
    <div class="card">
      <h3 class="section-title">Issue Severity Breakdown</h3>
      <div class="metrics-row" style="margin-bottom:0;">
        <div class="metric-box"><div class="metric-label">Total Findings</div><div class="metric-value tabular">${r.summary.totalIssues}</div></div>
        <div class="metric-box"><div class="metric-label">Critical</div><div class="metric-value tabular" style="color:${r.summary.criticalIssues ? 'var(--bad)' : 'var(--good)'}">${r.summary.criticalIssues}</div></div>
        <div class="metric-box"><div class="metric-label">Serious</div><div class="metric-value tabular" style="color:${r.summary.seriousIssues ? 'var(--bad)' : 'var(--good)'}">${r.summary.seriousIssues}</div></div>
        <div class="metric-box"><div class="metric-label">Moderate</div><div class="metric-value tabular" style="color:${r.summary.moderateIssues ? 'var(--warn)' : 'var(--good)'}">${r.summary.moderateIssues}</div></div>
        <div class="metric-box"><div class="metric-label">Minor / Alerts</div><div class="metric-value tabular">${r.summary.minorIssues}</div></div>
        <div class="metric-box"><div class="metric-label">HTTP Status</div><div class="metric-value tabular">${r.summary.httpStatus ?? '—'}</div></div>
      </div>
    </div>`;
}

function renderAccessibility(r) {
  const axe = r.accessibility?.axe;
  const wave = r.accessibility?.wave;
  let html = '';

  if (axe) {
    const filtered = state.a11yFilter === 'all' ? axe.violations : axe.violations.filter((v) => v.impact === state.a11yFilter);
    html += `
      <div class="card">
        <div class="issue-top" style="margin-bottom:10px;">
          <div>
            <h3 class="section-title" style="margin:0;">axe-core · WCAG 2.2 (A/AA)</h3>
            <p class="issue-meta" style="margin:2px 0 0;">${axe.violationCount} rule(s) failed · ${axe.totalAffectedNodes} node(s) · ${axe.passesCount} passed · ${axe.incompleteCount} incomplete</p>
          </div>
          <span class="badge ${badgeCls(axe.score >= 85 ? 'good' : axe.score >= 60 ? 'warn' : 'bad')}">${axe.score}/100</span>
        </div>

        <div class="filter-row" role="group" aria-label="Filter violations by impact">
          ${['all', 'critical', 'serious', 'moderate', 'minor']
            .map((lvl) => `<button type="button" class="pill-btn ${state.a11yFilter === lvl ? 'active' : ''}" data-a11y-filter="${lvl}">${lvl === 'all' ? `All (${axe.violationCount})` : `${lvl} (${axe.impactCounts[lvl]})`}</button>`)
            .join('')}
        </div>

        ${filtered.length === 0 ? '<div class="notice">No violations match this filter.</div>' : filtered.map((v) => `
          <div class="issue-card">
            <div class="issue-top">
              <div class="issue-title">${esc(v.help)} <span class="mono" style="font-size:12px;font-weight:500;color:var(--ink-muted);">(${esc(v.id)})</span></div>
              <div style="display:flex;gap:6px;"><span class="badge ${badgeCls(v.impact)}">${esc(v.impact)}</span><span class="badge badge-info">${v.nodeCount} node(s)</span></div>
            </div>
            <p class="issue-body">${esc(v.description)}</p>
            <div class="issue-meta">${v.wcagCriteria.map((c) => `<span class="mono" style="margin-right:8px;">${esc(c)}</span>`).join('')} · <a href="${esc(v.helpUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--primary);">Rule docs</a></div>
            ${v.nodes[0]?.html ? `<div class="code-wrap"><pre class="code">${esc(v.nodes[0].html)}</pre></div>` : ''}
          </div>`).join('')}
      </div>`;
  }

  if (wave) {
    html += `
      <div class="card">
        <div class="issue-top" style="margin-bottom:10px;">
          <h3 class="section-title" style="margin:0;">WAVE Accessibility Scan</h3>
          <span class="badge ${badgeCls(wave.score >= 85 ? 'good' : wave.score >= 60 ? 'warn' : 'bad')}">${wave.score}/100</span>
        </div>
        ${wave.note ? `<div class="notice">${esc(wave.note)}</div>` : ''}
        <div class="metrics-row">
          ${Object.entries(wave.summary)
            .map(([k, v]) => `<div class="metric-box"><div class="metric-label">${esc(k)}</div><div class="metric-value tabular">${v}</div></div>`)
            .join('')}
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Category</th><th>Rule</th><th>Count</th><th>WCAG</th></tr></thead>
            <tbody>
              ${wave.items
                .map(
                  (item) => `
                  <tr>
                    <td><span class="badge ${badgeCls(item.category === 'error' ? 'bad' : item.category === 'contrast' || item.category === 'alert' ? 'warn' : 'good')}">${esc(item.category)}</span></td>
                    <td><strong>${esc(item.description)}</strong>${item.details ? `<div class="issue-meta">${esc(item.details)}</div>` : ''}${item.selectors?.length ? `<div class="issue-meta mono">${esc(item.selectors.join(', '))}</div>` : ''}</td>
                    <td class="tabular">${item.count}</td>
                    <td class="mono" style="font-size:12px;">${esc(item.wcagHint || '—')}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  return html || '<div class="card">Accessibility checks were skipped.</div>';
}

function bindA11yEvents() {
  document.querySelectorAll('[data-a11y-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.a11yFilter = btn.dataset.a11yFilter;
      renderActiveTab();
    });
  });
}

function renderViewports(r) {
  const vp = r.viewports;
  if (!vp) return '<div class="card">Viewport testing was skipped.</div>';
  const hasAnnotated = vp.viewports.some((v) => Boolean(v.annotatedScreenshotBase64));
  return `
    <div class="card">
      <div class="issue-top" style="margin-bottom:12px;">
        <div>
          <h3 class="section-title" style="margin:0;">Desktop, Tablet &amp; Mobile UI</h3>
          <p class="issue-meta" style="margin:2px 0 0;">Viewport meta: <span class="mono">${esc(vp.viewportMetaContent || 'Missing')}</span> · Click any preview to zoom</p>
        </div>
        <div class="filter-row" style="margin:0;">
          ${hasAnnotated ? `<button type="button" class="pill-btn ${state.vpMode === 'annotated' ? 'active' : ''}" data-vp-mode="annotated">Highlight defects</button>` : ''}
          <button type="button" class="pill-btn ${state.vpMode === 'fold' || (!hasAnnotated && state.vpMode === 'annotated') ? 'active' : ''}" data-vp-mode="fold">Clean capture</button>
          <button type="button" class="pill-btn ${state.vpMode === 'full' ? 'active' : ''}" data-vp-mode="full">Full page</button>
        </div>
      </div>
      <div class="notice">Testing fixed breakpoints (1440px, 768px, 375px) complements — and does not replace — checking fluid behavior between breakpoints.${hasAnnotated ? ' Dashed <strong>red</strong> outlines mark overflowing elements; dotted <strong>amber</strong> outlines mark tap targets under 24×24px.' : ''}</div>
      <div class="vp-grid">
        ${vp.viewports
          .map((v) => {
            const shot =
              state.vpMode === 'annotated' && v.annotatedScreenshotBase64
                ? v.annotatedScreenshotBase64
                : state.vpMode === 'full' && v.fullPageScreenshotBase64
                  ? v.fullPageScreenshotBase64
                  : v.screenshotBase64;
            const chrome = v.name === 'mobile'
              ? '<div class="device-chrome"><span class="device-pill"></span></div>'
              : `<div class="device-chrome"><span class="device-dot"></span><span class="device-dot"></span><span class="device-dot"></span><span class="device-label-tiny mono">${v.width}×${v.height}</span></div>`;
            return `
              <div class="vp-card">
                <div class="issue-top">
                  <strong>${esc(v.label)}</strong>
                  <span class="badge ${badgeCls(v.score >= 85 ? 'good' : v.score >= 60 ? 'warn' : 'bad')}">${v.score}/100</span>
                </div>
                <div class="issue-meta">
                  Overflow: <strong>${v.hasHorizontalOverflow ? `${v.overflowPx}px` : 'None'}</strong> ·
                  Small targets: <strong>${v.smallTapTargetsCount}</strong> ·
                  Small text: <strong>${v.smallTextElementsCount}</strong>
                </div>
                ${shot ? `<div class="device-frame" data-zoom-label="${esc(v.label)}" role="button" tabindex="0" aria-label="Zoom ${esc(v.label)} screenshot">${chrome}<div class="device-screen"><img src="data:image/jpeg;base64,${shot}" alt="${esc(v.label)} screenshot" /></div></div>` : '<p class="issue-meta">No screenshot captured.</p>'}
                ${v.issues.length ? `<div style="margin-top:10px;">${v.issues.map((i) => `<div style="font-size:12px;margin-top:6px;"><span class="badge ${badgeCls(i.severity)}">${esc(i.severity)}</span> ${esc(i.message)}</div>`).join('')}</div>` : '<div style="font-size:12px;color:var(--good);margin-top:10px;font-weight:600;">No layout issues detected.</div>'}
              </div>`;
          })
          .join('')}
      </div>
    </div>`;
}

function bindViewportEvents() {
  document.querySelectorAll('[data-vp-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.vpMode = btn.dataset.vpMode;
      renderActiveTab();
    });
  });
  document.querySelectorAll('[data-zoom-label]').forEach((frame) => {
    const open = () => {
      const img = frame.querySelector('img');
      if (img) openLightbox(img.src, frame.dataset.zoomLabel);
    };
    frame.addEventListener('click', open);
    frame.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  });
}

function renderImages(r) {
  const im = r.images;
  if (!im) return '<div class="card">Image audit was skipped.</div>';
  const breakdown = Object.entries(im.formatBreakdown).map(([fmt, count]) => `<span class="badge badge-info">${esc(fmt)}: ${count}</span>`).join(' ');
  return `
    <div class="card">
      <h3 class="section-title">Images &amp; Media Audit (${im.totalImages})</h3>
      <div class="metrics-row">
        <div class="metric-box"><div class="metric-label">Total Weight</div><div class="metric-value tabular">${esc(im.totalSizeFormatted)}</div></div>
        <div class="metric-box"><div class="metric-label">Missing Alt</div><div class="metric-value tabular" style="color:${im.missingAltCount ? 'var(--bad)' : 'var(--good)'}">${im.missingAltCount}</div></div>
        <div class="metric-box"><div class="metric-label">Broken</div><div class="metric-value tabular" style="color:${im.brokenCount ? 'var(--bad)' : 'var(--good)'}">${im.brokenCount}</div></div>
        <div class="metric-box"><div class="metric-label">Missing Dims</div><div class="metric-value tabular">${im.missingDimensionsCount}</div></div>
        <div class="metric-box"><div class="metric-label">Legacy Format</div><div class="metric-value tabular">${im.legacyFormatCount}</div></div>
        <div class="metric-box"><div class="metric-label">Heavy (&gt;250KB)</div><div class="metric-value tabular">${im.largeFileCount}</div></div>
      </div>
      ${breakdown ? `<div style="margin-bottom:14px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;"><span style="font-size:12px;color:var(--ink-muted);font-weight:600;">Formats:</span> ${breakdown}</div>` : ''}
      ${im.images.length === 0 ? '<div class="notice">No &lt;img&gt; elements found on this page.</div>' : `
        <div class="table-wrap">
          <table>
            <thead><tr><th>Image Source</th><th>Format</th><th>Size</th><th>Natural / Rendered</th><th>Alt Status</th><th>Findings</th></tr></thead>
            <tbody>
              ${im.images
                .map(
                  (img) => `
                  <tr>
                    <td class="cell-url mono">${esc(img.src)}${img.alt ? `<div style="font-family:Inter,sans-serif;color:var(--ink-muted);margin-top:2px;">alt: "${esc(img.alt)}"</div>` : ''}</td>
                    <td><span class="badge badge-info">${esc(img.format)}</span></td>
                    <td class="tabular">${esc(img.fileSizeFormatted)}</td>
                    <td class="mono tabular" style="font-size:12px;">${img.naturalWidth}×${img.naturalHeight} / ${img.renderedWidth}×${img.renderedHeight}</td>
                    <td><span class="badge ${img.altStatus === 'missing' ? 'badge-bad' : img.altStatus === 'empty' ? 'badge-warn' : 'badge-pass'}">${esc(img.altStatus)}</span></td>
                    <td style="font-size:12px;">${img.issues.filter((x) => x.severity !== 'info').map((x) => `<div style="margin-bottom:3px;"><span class="badge ${badgeCls(x.severity)}">${esc(x.severity)}</span> ${esc(x.message)}</div>`).join('') || '<span style="color:var(--good);font-weight:600;">OK</span>'}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`}
    </div>`;
}

function renderLinks(r) {
  const ln = r.linksNetwork;
  if (!ln) return '<div class="card">Links &amp; network checks were skipped.</div>';
  return `
    <div class="card">
      <h3 class="section-title">Broken Links &amp; Failed Network Requests</h3>
      <div class="metrics-row">
        <div class="metric-box"><div class="metric-label">Links Checked</div><div class="metric-value tabular">${ln.linksChecked} / ${ln.totalLinksFound}</div></div>
        <div class="metric-box"><div class="metric-label">Broken Links</div><div class="metric-value tabular" style="color:${ln.brokenLinksCount ? 'var(--bad)' : 'var(--good)'}">${ln.brokenLinksCount}</div></div>
        <div class="metric-box"><div class="metric-label">Redirects</div><div class="metric-value tabular">${ln.redirectedLinksCount}</div></div>
        <div class="metric-box"><div class="metric-label">Failed Reqs</div><div class="metric-value tabular" style="color:${ln.failedRequestsCount ? 'var(--bad)' : 'var(--good)'}">${ln.failedRequestsCount}</div></div>
        <div class="metric-box"><div class="metric-label">Console Errors</div><div class="metric-value tabular">${ln.consoleErrorsCount}</div></div>
      </div>

      ${ln.failedRequests.length ? `
        <h4 class="section-title" style="font-size:14.5px;">Failed Network Requests</h4>
        <div class="table-wrap" style="margin-bottom:18px;">
          <table>
            <thead><tr><th>Method</th><th>Status</th><th>Resource</th><th>URL</th></tr></thead>
            <tbody>
              ${ln.failedRequests.map((req) => `<tr><td class="mono">${esc(req.method)}</td><td><span class="badge badge-bad">${esc(req.status ?? req.errorText)}</span></td><td>${esc(req.resourceType)}</td><td class="cell-url mono">${esc(req.url)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>` : ''}

      <h4 class="section-title" style="font-size:14.5px;">Crawled Hyperlinks</h4>
      ${ln.links.length === 0 ? '<p class="issue-meta">No HTTP(S) hyperlinks found on the page.</p>' : `
        <div class="table-wrap">
          <table>
            <thead><tr><th>Status</th><th>Anchor Text</th><th>Destination</th><th>Time</th></tr></thead>
            <tbody>
              ${ln.links
                .map(
                  (l) => `
                  <tr>
                    <td><span class="badge ${l.ok ? (l.redirected ? 'badge-warn' : 'badge-pass') : 'badge-bad'}">${esc(l.status ?? l.error ?? 'ERR')}</span></td>
                    <td>${esc(l.text)}</td>
                    <td class="cell-url mono">${esc(l.url)}${l.redirected && l.finalUrl ? `<div style="color:var(--ink-muted);">→ ${esc(l.finalUrl)}</div>` : ''}</td>
                    <td class="tabular">${l.responseTimeMs !== null ? `${l.responseTimeMs}ms` : '—'}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`}

      ${ln.consoleErrors.length ? `
        <h4 class="section-title" style="font-size:14.5px;margin-top:18px;">Console Errors</h4>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Type</th><th>Message</th></tr></thead>
            <tbody>${ln.consoleErrors.map((c) => `<tr><td><span class="badge badge-bad">${esc(c.type)}</span></td><td class="mono" style="font-size:12px;">${esc(c.text)}</td></tr>`).join('')}</tbody>
          </table>
        </div>` : ''}
    </div>`;
}

function renderPerformance(r) {
  const lh = r.lighthouse;
  if (!lh) return '<div class="card">Lighthouse audit was skipped or unavailable on this run.</div>';
  return `
    <div class="card">
      <h3 class="section-title">Lighthouse Audit Scores</h3>
      <div class="score-grid">
        ${[
          ['Performance', lh.scores.performance],
          ['Accessibility', lh.scores.accessibility],
          ['Best Practices', lh.scores.bestPractices],
          ['SEO', lh.scores.seo],
        ]
          .map(
            ([label, score], i) => `
            <div class="score-tile" style="--delay:${i * 55}ms">
              <div class="score-tile-top">
                <span class="score-tile-label">${label}</span>
                <span class="badge ${badgeCls(score === null ? 'skipped' : score >= 90 ? 'good' : score >= 50 ? 'warn' : 'bad')}">${score === null ? 'N/A' : score >= 90 ? 'Fast' : score >= 50 ? 'Fair' : 'Poor'}</span>
              </div>
              <div class="score-tile-val tabular" style="color:${scoreColor(score)}">${score ?? '—'}</div>
              <div class="mini-bar-track"><div class="mini-bar-fill" data-bar-pct="${score ?? 0}" style="background:${barColor(score)};"></div></div>
            </div>`
          )
          .join('')}
      </div>

      <h4 class="section-title" style="font-size:14.5px;">Core Web Vitals &amp; Timing Metrics</h4>
      <div class="metrics-row">
        ${lh.metrics
          .map(
            (m) => `
            <div class="metric-box">
              <div class="metric-label">${esc(m.title)}</div>
              <div class="metric-value tabular" style="font-size:19px;color:${scoreColor(m.score)}">${esc(m.displayValue)}</div>
            </div>`
          )
          .join('')}
      </div>

      <h4 class="section-title" style="font-size:14.5px;">Optimization Opportunities</h4>
      ${lh.opportunities.length === 0 ? '<div class="notice">No significant Lighthouse optimization opportunities flagged.</div>' : lh.opportunities.map((o) => `
        <div class="issue-card">
          <div class="issue-top">
            <div class="issue-title">${esc(o.title)}</div>
            <span class="badge badge-warn">${esc(o.displayValue || (o.savingsMs ? `~${o.savingsMs}ms` : 'Opportunity'))}</span>
          </div>
          <p class="issue-body">${esc(o.description)}</p>
        </div>`).join('')}
    </div>`;
}

function renderSeo(r) {
  const seo = r.seo;
  if (!seo) return '<div class="card">SEO audit was skipped.</div>';
  return `
    <div class="card">
      <div class="issue-top" style="margin-bottom:14px;">
        <h3 class="section-title" style="margin:0;">Basic SEO Checks</h3>
        <span class="badge ${badgeCls(seo.score >= 85 ? 'good' : seo.score >= 60 ? 'warn' : 'bad')}">${seo.score}/100</span>
      </div>

      <div class="serp-box">
        <div class="serp-url mono">${esc(r.finalUrl)}</div>
        <div class="serp-title">${esc(seo.title || 'Missing <title> tag')}</div>
        <p class="serp-desc">${esc(seo.metaDescription || 'No meta description provided. Search engines will pull a snippet from visible body text.')}</p>
      </div>

      <div class="table-wrap">
        <table>
          <thead><tr><th>Status</th><th>Check</th><th>Value</th><th>Recommendation</th></tr></thead>
          <tbody>
            ${seo.checks
              .map(
                (c) => `
                <tr>
                  <td><span class="badge ${badgeCls(c.status)}">${esc(c.status)}</span></td>
                  <td><strong>${esc(c.label)}</strong></td>
                  <td class="cell-url">${esc(c.value || '—')}</td>
                  <td style="font-size:12px;color:var(--ink-secondary);">${esc(c.recommendation)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>`;
}

function renderAiFixes(r) {
  const ai = r.aiRemediation;
  if (!ai) return '<div class="card">AI remediation was skipped.</div>';
  const aiLabel = (p, m) => p === 'azure-openai' ? `Azure OpenAI${m ? ` (${esc(m)})` : ''}` : p === 'gemini' ? `Gemini (${esc(m)})` : 'Built-in Engine';
  const categories = ['all', 'accessibility', 'viewport', 'images', 'links', 'performance', 'seo'];
  const filtered = state.aiFilter === 'all' ? ai.fixes : ai.fixes.filter((f) => f.category === state.aiFilter);

  return `
    <div class="card">
      <div class="issue-top" style="margin-bottom:10px;">
        <h3 class="section-title" style="margin:0;">AI-Generated Explanations &amp; Fixes</h3>
        <span class="badge ${ai.provider !== 'built-in-engine' ? 'badge-good' : 'badge-info'}">${aiLabel(ai.provider, ai.model)}</span>
      </div>
      ${ai.note ? `<div class="notice">${esc(ai.note)}</div>` : ''}
      <p style="color:var(--ink-secondary);margin-top:0;">${esc(ai.executiveSummary)}</p>

      <div class="filter-row" role="group" aria-label="Filter fixes by category">
        ${categories
          .map((cat) => `<button type="button" class="pill-btn ${state.aiFilter === cat ? 'active' : ''}" data-ai-filter="${cat}">${cat}</button>`)
          .join('')}
      </div>

      ${filtered.length === 0 ? '<div class="notice">No remediation items in this category.</div>' : filtered.map((f, idx) => `
        <div class="issue-card">
          <div class="issue-top">
            <div class="issue-title">${esc(f.title)}</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">${f.needsReview ? '<span class="badge badge-warn">Needs review</span>' : ''}<span class="badge ${badgeCls(f.severity)}">${esc(f.severity)}</span><span class="badge badge-info">${esc(f.category)}</span></div>
          </div>
          <div class="issue-meta">Source: ${esc(f.source)}${f.wcagOrStandard ? ` · ${esc(f.wcagOrStandard)}` : ''}${f.selector ? ` · <span class="mono">${esc(f.selector)}</span>` : ''}</div>
          <p class="issue-body"><strong>Why it matters:</strong> ${esc(f.explanation)} ${esc(f.impact)}</p>
          <div class="fix-callout"><strong>Suggested fix:</strong> ${esc(f.suggestedFix)}${f.reviewReason ? `<div style="margin-top:6px;font-size:12px;color:var(--warn);"><strong>Review note:</strong> ${esc(f.reviewReason)}</div>` : ''}</div>
          ${f.codeSnippet ? `
            <div class="code-wrap">
              <button type="button" class="copy-btn" data-copy-target="fix-code-${idx}">Copy</button>
              <pre class="code" id="fix-code-${idx}">${esc(f.codeSnippet)}</pre>
            </div>` : ''}
        </div>`).join('')}
    </div>`;
}

function bindAiEvents() {
  document.querySelectorAll('[data-ai-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.aiFilter = btn.dataset.aiFilter;
      renderActiveTab();
    });
  });
}

function bindCopyButtons(root) {
  root.querySelectorAll('[data-copy-target]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = document.getElementById(btn.dataset.copyTarget);
      if (!target) return;
      try {
        await navigator.clipboard.writeText(target.textContent || '');
        btn.textContent = 'Copied ✓';
        btn.classList.add('copied');
        showToast('Code snippet copied to clipboard');
        setTimeout(() => {
          btn.textContent = 'Copy';
          btn.classList.remove('copied');
        }, 1600);
      } catch {
        showToast('Unable to copy automatically');
      }
    });
  });
}

init();
