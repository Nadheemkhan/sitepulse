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

const STAGES = [
  { id: 'page-load', label: 'Page load' },
  { id: 'accessibility-axe', label: 'Accessibility Compliance (axe)' },
  { id: 'accessibility-wave', label: 'Supplemental / WAVE' },
  { id: 'images', label: 'Media & Asset Quality' },
  { id: 'links-network', label: 'Link Integrity & Network Health' },
  { id: 'seo', label: 'SEO Essentials' },
  { id: 'viewports', label: 'Responsive & Visual Quality' },
  { id: 'lighthouse', label: 'Performance & Core Web Vitals' },
  { id: 'ai-remediation', label: 'Smart Remediation' },
];

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'accessibility', label: 'Accessibility Compliance' },
  { id: 'viewports', label: 'Responsive & Visual Quality' },
  { id: 'images', label: 'Media & Asset Quality' },
  { id: 'links', label: 'Link Integrity & Network Health' },
  { id: 'seo', label: 'SEO Essentials' },
  { id: 'performance', label: 'Performance & Core Web Vitals' },
  { id: 'ai', label: 'Smart Remediation' },
];

const RING_CIRCUMFERENCE = 2 * Math.PI * 33;
const HISTORY_STORAGE_KEY = 'sitepulse_private_history';

const state = {
  report: null,
  currentToken: null,
  currentRole: null,
  activeJob: null,
  activeTab: 'overview',
  a11yFilter: 'all',
  aiFilter: 'all',
  vpMode: 'annotated',
  filters: {
    category: 'all',
    severity: 'all',
    status: 'all',
    confidence: 'all',
    wcag: 'all',
    viewport: 'all',
    search: '',
  },
  eventSource: null,
  stageStatuses: {},
  history: [],
  toastTimer: null,
  lastFocusedBeforeDialog: null,
};

const el = (id) => document.getElementById(id);

const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const safeHref = (raw) => {
  const str = String(raw ?? '').trim();
  if (!str) return '#';
  if (str.startsWith('#')) return str;
  try {
    const u = new URL(str);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '#';
  } catch {
    return '#';
  }
};

function readPrivateHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed.filter((item) => item && item.id && item.accessToken && (!item.expiresAt || new Date(item.expiresAt).getTime() > now));
  } catch {
    return [];
  }
}

function writePrivateHistory(entries) {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(entries.slice(0, 30)));
  } catch {
    // ignore storage quota errors
  }
}

function upsertPrivateHistory(entry) {
  const existing = readPrivateHistory().filter((item) => item.id !== entry.id);
  existing.unshift(entry);
  writePrivateHistory(existing);
}

function removePrivateHistory(id) {
  writePrivateHistory(readPrivateHistory().filter((item) => item.id !== id));
}

function prefersReducedMotion() {
  return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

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
  const k = String(key ?? '').toLowerCase();
  const map = {
    good: 'badge-good',
    pass: 'badge-pass',
    'needs-work': 'badge-needs-work',
    warn: 'badge-warn',
    warning: 'badge-warn',
    moderate: 'badge-moderate',
    poor: 'badge-poor',
    fail: 'badge-fail',
    error: 'badge-fail',
    critical: 'badge-critical',
    serious: 'badge-serious',
    minor: 'badge-minor',
    info: 'badge-info',
    informational: 'badge-info',
    opportunity: 'badge-opportunity',
    skipped: 'badge-skipped',
    unavailable: 'badge-skipped',
    confirmed: 'badge-fail',
    potential: 'badge-opportunity',
    'needs review': 'badge-warn',
    unverified: 'badge-info',
  };
  return map[k] || 'badge-info';
};

// Non-color-only severity badge (distinct symbol + text label)
function sevBadge(severity) {
  const s = String(severity ?? 'info');
  const k = s.toLowerCase();
  const symbol =
    k === 'critical' ? '▲' :
    k === 'serious' ? '◆' :
    k === 'moderate' ? '●' :
    k === 'minor' ? '○' : 'ℹ';
  return `<span class="badge ${badgeCls(k)}"><span class="sev-icon" aria-hidden="true">${symbol}</span>${esc(s)}</span>`;
}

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

function getFocusableElements(container) {
  return Array.from(
    container.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
    )
  ).filter((node) => node.offsetParent !== null);
}

function trapFocus(event, container) {
  if (event.key !== 'Tab') return;
  const focusable = getFocusableElements(container);
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

async function init() {
  bindEvents();
  await Promise.all([loadHealth(), loadHistory()]);
  const params = new URLSearchParams(window.location.search);
  const sharedReportId = params.get('report');
  const sharedToken = params.get('token');
  if (sharedReportId && sharedToken) {
    await openReportById(sharedReportId, sharedToken);
  }
}

function bindEvents() {
  const optionsPanel = el('advancedOptions');
  if (optionsPanel) optionsPanel.inert = optionsPanel.getAttribute('data-open') !== 'true';
  el('toggleOptionsBtn').addEventListener('click', () => {
    const panel = el('advancedOptions');
    const isOpen = panel.getAttribute('data-open') === 'true';
    const next = !isOpen;
    panel.setAttribute('data-open', String(next));
    panel.setAttribute('aria-hidden', String(!next));
    panel.inert = !next;
    el('toggleOptionsBtn').setAttribute('aria-expanded', String(next));
  });

  el('optViewportMode').addEventListener('change', syncViewportModeFields);
  syncViewportModeFields();

  el('auditForm').addEventListener('submit', onSubmitAudit);
  el('cancelAuditBtn')?.addEventListener('click', onCancelAudit);
  el('shareReportBtn')?.addEventListener('click', () => onToggleShare(true));
  el('revokeShareBtn')?.addEventListener('click', () => onToggleShare(false));
  el('copyShareBtn')?.addEventListener('click', onCopyShareLink);
  el('deleteReportBtn')?.addEventListener('click', onDeleteReport);
  el('openHistoryBtn').addEventListener('click', () => toggleDrawer(true));
  el('closeHistoryBtn').addEventListener('click', () => toggleDrawer(false));
  el('drawerBackdrop').addEventListener('click', () => toggleDrawer(false));

  el('lightboxCloseBtn').addEventListener('click', closeLightbox);
  el('lightboxCloseBackdrop').addEventListener('click', closeLightbox);

  document.addEventListener('keydown', (e) => {
    const lightbox = el('lightbox');
    const drawer = el('historyDrawer');
    if (e.key === 'Escape') {
      if (!lightbox.hidden) closeLightbox();
      else if (drawer.getAttribute('data-open') === 'true') toggleDrawer(false);
    } else if (!lightbox.hidden) {
      trapFocus(e, lightbox);
    } else if (drawer.getAttribute('data-open') === 'true') {
      trapFocus(e, drawer);
    }
  });
}

function syncViewportModeFields() {
  const mode = el('optViewportMode')?.value || 'smart';
  const customRow = el('customViewportFields');
  const deviceRow = el('deviceViewportFields');
  if (customRow) customRow.hidden = mode !== 'custom';
  if (deviceRow) deviceRow.hidden = mode !== 'device';
}

function toggleDrawer(open) {
  const drawer = el('historyDrawer');
  const backdrop = el('drawerBackdrop');
  el('openHistoryBtn').setAttribute('aria-expanded', String(open));
  drawer.setAttribute('aria-hidden', String(!open));
  drawer.inert = !open;

  if (open) {
    state.lastFocusedBeforeDialog = document.activeElement;
    backdrop.hidden = false;
    backdrop.setAttribute('data-open', 'true');
    drawer.setAttribute('data-open', 'true');
    void drawer.offsetHeight;
    el('closeHistoryBtn').focus();
    setTimeout(() => {
      if (drawer.getAttribute('data-open') === 'true' && !drawer.contains(document.activeElement)) {
        el('closeHistoryBtn').focus();
      }
    }, 60);
    loadHistory();
  } else {
    backdrop.setAttribute('data-open', 'false');
    drawer.setAttribute('data-open', 'false');
    setTimeout(() => {
      if (backdrop.getAttribute('data-open') === 'false') backdrop.hidden = true;
    }, 260);
    if (state.lastFocusedBeforeDialog && typeof state.lastFocusedBeforeDialog.focus === 'function') {
      state.lastFocusedBeforeDialog.focus();
      state.lastFocusedBeforeDialog = null;
    }
  }
}

function openLightbox(src, title) {
  state.lastFocusedBeforeDialog = document.activeElement;
  el('lightboxImg').src = src;
  el('lightboxTitle').textContent = title || 'Viewport Screenshot';
  el('lightbox').hidden = false;
  requestAnimationFrame(() => el('lightboxCloseBtn').focus());
}

function closeLightbox() {
  if (!el('lightbox').hidden) {
    el('lightbox').hidden = true;
    el('lightboxImg').removeAttribute('src');
    if (state.lastFocusedBeforeDialog && typeof state.lastFocusedBeforeDialog.focus === 'function') {
      state.lastFocusedBeforeDialog.focus();
      state.lastFocusedBeforeDialog = null;
    }
  }
}

async function loadHealth() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    const wave = el('chipWave');
    const ai = el('chipAi');
    if (data.integrations?.waveConfigured) {
      wave.innerHTML = '<span class="status-dot"></span><span>WAVE API: Enabled</span>';
      wave.className = 'chip chip-active';
    } else {
      wave.innerHTML = '<span class="status-dot"></span><span>Checks: Supplemental</span>';
      wave.className = 'chip chip-fallback';
    }
    if (data.integrations?.azureOpenAiConfigured) {
      ai.innerHTML = `<span class="status-dot"></span><span>AI: Azure (${esc(data.integrations.azureDeployment)})</span>`;
      ai.className = 'chip chip-active';
    } else if (data.integrations?.geminiConfigured) {
      ai.innerHTML = `<span class="status-dot"></span><span>AI: Gemini (${esc(data.integrations.geminiModel)})</span>`;
      ai.className = 'chip chip-active';
    } else {
      ai.innerHTML = '<span class="status-dot"></span><span>Remediation: Rule-Based</span>';
      ai.className = 'chip chip-fallback';
    }
    if (data.privacy?.reportRetentionHours && el('footerPrivacyText')) {
      const hrs = Number(data.privacy.reportRetentionHours);
      const label = Number.isFinite(hrs) && hrs >= 1 ? `${hrs} hour${hrs === 1 ? '' : 's'}` : 'configured retention period';
      el('footerPrivacyText').innerHTML = `<strong>SitePulse</strong> — Private-by-default scans auto-expire after ${esc(label)}. Scores are proprietary quality indicators, not WCAG certification.`;
    }
    if (data.capacity?.maxLinksPerScan && el('optMaxLinks')) {
      el('optMaxLinks').max = String(data.capacity.maxLinksPerScan);
    }
  } catch {
    el('chipWave').innerHTML = '<span class="status-dot"></span><span>Checks: Offline</span>';
    el('chipAi').innerHTML = '<span class="status-dot"></span><span>AI: Offline</span>';
  }
}

async function loadHistory() {
  state.history = readPrivateHistory();
  el('historyCount').textContent = String(state.history.length);
  const list = el('historyList');
  if (state.history.length === 0) {
    list.innerHTML = '<p style="color:var(--ink-muted);font-size:13px;">No saved audits in this browser yet. Run a scan to save a private, token-protected report here.</p>';
    return;
  }
  list.innerHTML = state.history
    .map(
      (item) => `
      <button type="button" class="history-item" data-report-id="${esc(item.id)}">
        <div class="history-top">
          <span class="history-title">${esc(item.pageTitle || item.url)}</span>
          <span class="badge ${badgeCls(item.overallScore === null ? 'skipped' : item.overallScore >= 85 ? 'good' : item.overallScore >= 60 ? 'warn' : 'bad')}">${item.overallScore === null ? 'N/A' : `${item.overallScore} · ${esc(item.overallGrade)}`}</span>
        </div>
        <div class="history-meta mono">${esc(item.url)}</div>
        <div class="history-meta">${new Date(item.completedAt).toLocaleString()} · ${item.totalIssues} finding(s)${item.expiresAt ? ` · Expires ${new Date(item.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}</div>
      </button>`
    )
    .join('');
  list.querySelectorAll('[data-report-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      toggleDrawer(false);
      const entry = state.history.find((h) => h.id === btn.dataset.reportId);
      openReportById(btn.dataset.reportId, entry?.accessToken);
    });
  });
}

async function openReportById(id, tokenOverride) {
  try {
    const token = tokenOverride || readPrivateHistory().find((h) => h.id === id)?.accessToken || null;
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const res = await fetch(`/api/audits/${encodeURIComponent(id)}`, { headers });
    if (res.status === 404) {
      removePrivateHistory(id);
      await loadHistory();
      throw new Error('Report not found or has expired.');
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error('A valid private access token is required to view this report.');
    }
    if (!res.ok) throw new Error('Unable to load report.');
    const role = res.headers.get('X-Report-Access-Role') || 'owner';
    const report = await res.json();
    showReport(report, token, role);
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
    el('urlInput').focus();
    return;
  }

  const a11yEnabled = el('optAccessibility') ? el('optAccessibility').checked : true;
  const viewportMode = el('optViewportMode').value || 'smart';
  const payload = {
    url: rawUrl,
    skipAxe: !a11yEnabled,
    skipWave: !a11yEnabled,
    skipLighthouse: !el('optLighthouse').checked,
    skipViewports: !el('optViewports').checked,
    skipImages: !el('optImages').checked,
    skipLinks: !el('optLinks').checked,
    skipSeo: !el('optSeo').checked,
    skipAi: !el('optAi').checked,
    maxLinks: Math.min(50, Math.max(1, Number(el('optMaxLinks').value) || 40)),
    wcagVersion: el('optWcagVersion').value || '2.2',
    wcagLevel: el('optWcagLevel').value || 'AA',
    viewportMode,
  };

  if (viewportMode === 'custom') {
    payload.viewportWidth = Number(el('optViewportWidth').value);
    payload.viewportHeight = Number(el('optViewportHeight').value);
    payload.viewportOrientation = el('optViewportOrientation').value;
  } else if (viewportMode === 'device') {
    const selectedDevices = Array.from(
      document.querySelectorAll('#deviceCheckboxes input[type="checkbox"]:checked')
    ).map((cb) => cb.value);
    if (selectedDevices.length === 0) {
      el('formError').textContent = 'Select at least one device preset for Device Simulation mode.';
      return;
    }
    payload.deviceNames = selectedDevices;
  }

  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }

  const btn = el('startAuditBtn');
  btn.disabled = true;
  btn.querySelector('.btn-label').textContent = 'Scanning…';
  if (el('cancelAuditBtn')) el('cancelAuditBtn').disabled = false;
  el('emptyState').hidden = true;
  el('reportSection').hidden = true;
  el('progressSection').hidden = false;
  el('launcherSection').classList.add('compact');
  el('progressUrl').textContent = rawUrl;
  el('progressMessage').textContent = 'Starting audit job…';
  updateProgressBar(0, 0, 0);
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

    state.activeJob = {
      jobId: data.jobId,
      accessToken: data.accessToken,
      cancelUrl: data.cancelUrl || `/api/jobs/${encodeURIComponent(data.jobId)}/cancel`,
    };
    el('progressUrl').textContent = data.url;
    if (data.status === 'queued') {
      el('progressMessage').textContent = `Queued (#${data.queuePosition} waiting for an available scanner slot)…`;
    }

    const streamUrl = `${data.streamUrl}?token=${encodeURIComponent(data.accessToken)}`;
    const es = new EventSource(streamUrl);
    state.eventSource = es;

    es.addEventListener('queued', (e) => {
      const qData = JSON.parse(e.data);
      el('progressMessage').textContent = qData.message || 'Queued for scanning…';
    });

    es.addEventListener('progress', (e) => {
      const ev = JSON.parse(e.data);
      updateProgressBar(ev.progress, ev.completedStages, ev.totalStages);
      el('progressMessage').textContent = ev.message;
      if (ev.module && ev.module !== 'orchestrator') {
        state.stageStatuses[ev.module] = ev.status;
        renderStages();
      }
    });

    es.addEventListener('done', async (e) => {
      es.close();
      state.eventSource = null;
      const doneData = JSON.parse(e.data);
      const token = state.activeJob?.accessToken || data.accessToken;
      state.activeJob = null;
      btn.disabled = false;
      btn.querySelector('.btn-label').textContent = 'Run Audit';
      const scoreText = doneData.overallScore === null || doneData.overallScore === undefined
        ? 'N/A'
        : `${doneData.overallScore}/100 (${doneData.overallGrade})`;
      showToast(`Audit complete — ${scoreText}`);
      await openReportById(doneData.reportId, token);
      if (state.report) {
        upsertPrivateHistory({
          id: state.report.id,
          url: state.report.url,
          pageTitle: state.report.pageTitle || state.report.url,
          completedAt: state.report.completedAt,
          overallScore: state.report.overallScore,
          overallGrade: state.report.overallGrade,
          totalIssues: state.report.summary?.totalIssues ?? 0,
          accessToken: token,
          expiresAt: doneData.expiresAt || null,
        });
        await loadHistory();
      }
    });

    es.addEventListener('cancelled', (e) => {
      es.close();
      state.eventSource = null;
      state.activeJob = null;
      let msg = 'Audit cancelled.';
      try {
        if (e.data) msg = JSON.parse(e.data).message || msg;
      } catch {
        // ignore
      }
      el('progressMessage').textContent = msg;
      el('formError').textContent = msg;
      el('progressSection').hidden = true;
      el('emptyState').hidden = false;
      el('launcherSection').classList.remove('compact');
      btn.disabled = false;
      btn.querySelector('.btn-label').textContent = 'Run Audit';
      showToast('Audit cancelled');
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
      state.activeJob = null;
      el('formError').textContent = msg;
      btn.disabled = false;
      btn.querySelector('.btn-label').textContent = 'Run Audit';
    });
  } catch (err) {
    state.activeJob = null;
    el('formError').textContent = err.message || 'Failed to launch audit.';
    el('progressSection').hidden = true;
    el('emptyState').hidden = false;
    el('launcherSection').classList.remove('compact');
    btn.disabled = false;
    btn.querySelector('.btn-label').textContent = 'Run Audit';
  }
}

async function onCancelAudit() {
  if (!state.activeJob) return;
  const cancelBtn = el('cancelAuditBtn');
  if (cancelBtn) cancelBtn.disabled = true;
  try {
    const res = await fetch(state.activeJob.cancelUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${state.activeJob.accessToken}` },
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      showToast(data.error || 'Could not cancel audit');
      if (cancelBtn) cancelBtn.disabled = false;
    }
  } catch {
    showToast('Unable to send cancel request');
    if (cancelBtn) cancelBtn.disabled = false;
  }
}

async function onToggleShare(enabled) {
  if (!state.report || !state.currentToken) return;
  try {
    const res = await fetch(`/api/audits/${encodeURIComponent(state.report.id)}/share`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${state.currentToken}`,
      },
      body: JSON.stringify({ enabled }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unable to update sharing.');
    if (data.shared && data.shareUrl) {
      el('shareUrlInput').value = `${window.location.origin}${data.shareUrl}`;
      el('shareBanner').hidden = false;
      el('reportPrivacyLabel').textContent = 'Shared (read-only link active)';
      showToast('Read-only share link created');
    } else {
      el('shareBanner').hidden = true;
      el('shareUrlInput').value = '';
      el('reportPrivacyLabel').textContent = 'Private';
      showToast('Share link revoked');
    }
  } catch (err) {
    showToast(err.message || 'Sharing update failed');
  }
}

async function onCopyShareLink() {
  const input = el('shareUrlInput');
  if (!input?.value) return;
  try {
    await navigator.clipboard.writeText(input.value);
    showToast('Share link copied');
  } catch {
    input.select();
    showToast('Select and copy the link');
  }
}

async function onDeleteReport() {
  if (!state.report || !state.currentToken) return;
  const id = state.report.id;
  try {
    const res = await fetch(`/api/audits/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${state.currentToken}` },
    });
    if (!res.ok && res.status !== 404) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'Could not delete report.');
    }
    removePrivateHistory(id);
    await loadHistory();
    state.report = null;
    state.currentToken = null;
    state.currentRole = null;
    el('shareBanner').hidden = true;
    el('reportSection').hidden = true;
    el('emptyState').hidden = false;
    el('launcherSection').classList.remove('compact');
    showToast('Report deleted');
  } catch (err) {
    showToast(err.message || 'Delete failed');
  }
}

function updateProgressBar(pct, completedStages, totalStages) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct || 0)));
  el('progressFill').style.width = `${clamped}%`;
  el('progressPct').textContent = `${clamped}%`;
  el('progressBar').setAttribute('aria-valuenow', String(clamped));
  const stageNode = el('progressStageCount');
  if (stageNode && totalStages !== undefined && completedStages !== undefined) {
    stageNode.textContent = `${completedStages} / ${totalStages} stages`;
  }
}

function renderStages() {
  el('stageList').innerHTML = STAGES.map((stage) => {
    const status = state.stageStatuses[stage.id] || 'pending';
    const icon = status === 'completed' ? '✓' : status === 'running' ? '●' : status === 'failed' ? '✗' : status === 'skipped' ? '–' : status === 'cancelled' ? '!' : '○';
    return `<li class="stage-item ${esc(status)}"><span class="stage-icon" aria-hidden="true">${icon}</span><span>${esc(stage.label)}</span></li>`;
  }).join('');
}

function resetFilters() {
  state.filters = {
    category: 'all',
    severity: 'all',
    status: 'all',
    confidence: 'all',
    wcag: 'all',
    viewport: 'all',
    search: '',
  };
}

function showReport(report, token = null, role = 'owner') {
  state.report = report;
  state.currentToken = token;
  state.currentRole = role;
  state.activeTab = 'overview';
  state.a11yFilter = 'all';
  state.aiFilter = 'all';
  resetFilters();

  el('launcherSection').classList.add('compact');
  el('progressSection').hidden = true;
  el('emptyState').hidden = true;
  el('reportSection').hidden = false;
  el('shareBanner').hidden = true;

  const isOwner = role === 'owner' && Boolean(token);
  el('shareReportBtn').hidden = !isOwner;
  el('deleteReportBtn').hidden = !isOwner;
  el('reportPrivacyLabel').textContent = role === 'shared' ? 'Shared Read-Only' : 'Private';

  el('reportTitle').textContent = report.pageTitle || report.url;
  el('reportUrlLink').href = safeHref(report.url);
  el('reportUrlLink').textContent = report.url;
  el('reportTimestamp').textContent = `Scanned ${new Date(report.completedAt).toLocaleString()}`;
  el('reportDuration').textContent = `${(report.durationMs / 1000).toFixed(1)}s`;
  el('overallIssuesText').textContent = `${report.summary.totalIssues} finding(s)${report.summary.affectedNodesTotal !== undefined ? ` · ${report.summary.affectedNodesTotal} node(s)` : ''}`;

  const circle = el('overallRingCircle');
  circle.style.strokeDasharray = String(RING_CIRCUMFERENCE);
  circle.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
  circle.style.stroke = barColor(report.overallScore);
  if (report.overallScore !== null && Number.isFinite(report.overallScore)) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const offset = RING_CIRCUMFERENCE * (1 - report.overallScore / 100);
        circle.style.strokeDashoffset = String(offset);
      });
    });
    animateNumber(el('overallScoreVal'), report.overallScore, 900);
  } else {
    el('overallScoreVal').textContent = 'N/A';
  }
  el('overallGradeVal').textContent = report.overallGrade;

  const tokenQuery = token ? `token=${encodeURIComponent(token)}` : '';
  const sep = (hasQuery) => (tokenQuery ? `${hasQuery ? '&' : '?'}${tokenQuery}` : '');
  const base = `/api/audits/${encodeURIComponent(report.id)}/export`;
  el('exportHtmlBtn').href = `${base}/html${sep(false)}`;
  el('downloadHtmlBtn').href = `${base}/html?download=1${sep(true)}`;
  el('exportCsvBtn').href = `${base}/csv${sep(false)}`;
  el('exportJsonBtn').href = `${base}/json${sep(false)}`;

  renderTabs();
  renderActiveTab();
}

function renderTabs() {
  const bar = el('reportTabs');
  bar.innerHTML = TABS.map((t) => {
    const selected = state.activeTab === t.id;
    return `<button type="button" role="tab" id="tab-${t.id}" aria-controls="tabContent" tabindex="${selected ? '0' : '-1'}" class="tab-btn" data-tab="${t.id}" aria-selected="${selected}">${esc(t.label)}</button>`;
  }).join('');

  const buttons = Array.from(bar.querySelectorAll('[data-tab]'));
  buttons.forEach((btn, idx) => {
    btn.addEventListener('click', () => {
      if (state.activeTab === btn.dataset.tab) return;
      state.activeTab = btn.dataset.tab;
      renderTabs();
      renderActiveTab();
      el(`tab-${state.activeTab}`)?.focus();
    });
    btn.addEventListener('keydown', (e) => {
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % buttons.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + buttons.length) % buttons.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = buttons.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        const targetBtn = buttons[nextIdx];
        state.activeTab = targetBtn.dataset.tab;
        renderTabs();
        renderActiveTab();
        el(`tab-${state.activeTab}`)?.focus();
      }
    });
  });
}

function renderActiveTab() {
  const container = el('tabContent');
  const r = state.report;
  if (!r) return;

  container.setAttribute('aria-labelledby', `tab-${state.activeTab}`);
  container.classList.remove('tab-panel-enter');
  void container.offsetWidth;
  container.classList.add('tab-panel-enter');

  switch (state.activeTab) {
    case 'overview':
      container.innerHTML = renderOverview(r);
      animateBars(container);
      bindOverviewFilters();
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
    case 'seo':
      container.innerHTML = renderSeo(r);
      break;
    case 'performance':
      container.innerHTML = renderPerformance(r);
      animateBars(container);
      break;
    case 'ai':
      container.innerHTML = renderAiFixes(r);
      bindAiEvents();
      break;
  }

  bindCopyButtons(container);
  container.querySelectorAll('[data-zoom-src]').forEach((img) => {
    const open = () => openLightbox(img.dataset.zoomSrc, img.dataset.zoomTitle || 'Screenshot');
    img.addEventListener('click', open);
    img.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  });
}

function animateBars(root) {
  requestAnimationFrame(() => {
    root.querySelectorAll('[data-bar-pct]').forEach((bar) => {
      bar.style.width = `${bar.dataset.barPct}%`;
    });
  });
}

function normalizeFindingsForView(r) {
  if (Array.isArray(r.findings) && r.findings.length > 0) return r.findings;
  // Synthesize basic records for legacy reports missing normalized findings
  const list = [];
  for (const v of r.accessibility?.axe?.violations || []) {
    list.push({
      id: `leg-axe-${v.id}`,
      category: 'accessibility',
      ruleId: v.id,
      source: 'axe-core',
      severity: v.impact ? v.impact[0].toUpperCase() + v.impact.slice(1) : 'Moderate',
      status: 'Confirmed',
      confidence: 'High',
      title: v.help,
      description: v.description,
      selector: v.nodes?.[0]?.target?.join(' '),
      evidence: `${v.nodeCount} affected node(s)`,
      recommendation: v.nodes?.[0]?.failureSummary || v.helpUrl,
      requiresManualReview: ['image-alt', 'label', 'button-name', 'link-name'].includes(v.id),
      wcagCriteria: v.wcagCriteria || [],
    });
  }
  return list;
}

function findMatchingFix(r, finding) {
  const fixes = r.aiRemediation?.fixes || [];
  return fixes.find(
    (fx) =>
      (finding.ruleId && fx.source && fx.source.includes(finding.ruleId)) ||
      (finding.selector && fx.selector && fx.selector === finding.selector)
  );
}

function findViewportShot(r, viewportDims) {
  if (!viewportDims || !r.viewports?.viewports) return null;
  const vp = r.viewports.viewports.find((v) => `${v.width}×${v.height}` === viewportDims);
  if (!vp) return null;
  return vp.annotatedScreenshotBase64 || vp.screenshotBase64 || null;
}

function renderFilteredFindings(r) {
  const all = normalizeFindingsForView(r);
  const wcagOptions = Array.from(new Set(all.flatMap((f) => f.wcagCriteria || []))).sort();
  const vpOptions = Array.from(new Set(all.map((f) => f.viewport).filter(Boolean))).sort();
  const f = state.filters;
  const q = f.search.trim().toLowerCase();

  const filtered = all.filter((item) => {
    if (f.category !== 'all' && item.category !== f.category && !(f.category === 'links' && item.category === 'network')) return false;
    if (f.severity !== 'all' && item.severity !== f.severity) return false;
    if (f.status !== 'all' && item.status !== f.status) return false;
    if (f.confidence !== 'all' && item.confidence !== f.confidence) return false;
    if (f.wcag !== 'all' && !(item.wcagCriteria || []).includes(f.wcag)) return false;
    if (f.viewport !== 'all' && item.viewport !== f.viewport) return false;
    if (q) {
      const hay = `${item.title} ${item.description} ${item.selector || ''} ${item.evidence || ''} ${item.recommendation || ''} ${item.ruleId}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const rowsHtml = filtered.length === 0
    ? '<div class="notice">No findings match the active search/filter criteria. Clear filters to inspect all recorded items.</div>'
    : filtered
        .slice(0, 60)
        .map((item, idx) => {
          const fix = findMatchingFix(r, item);
          const shot = findViewportShot(r, item.viewport);
          const snippetId = `f-snip-${idx}`;
          const code = fix?.codeSnippet || '';
          const catLabel = CATEGORY_LABELS[item.category] || item.category;
          return `
            <details class="finding-card">
              <summary class="finding-summary">
                <div>
                  <strong>${esc(item.title)}</strong>
                  <div class="issue-meta">${esc(catLabel)} · ${esc(item.source)}${item.viewport ? ` · <span class="mono">${esc(item.viewport)}</span>` : ''}${(item.wcagCriteria || []).length ? ` · <span class="mono">${esc(item.wcagCriteria.join(', '))}</span>` : ''}</div>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                  ${sevBadge(item.severity)}
                  <span class="badge ${badgeCls(item.status)}">${esc(item.status)}</span>
                  <span class="badge badge-info">${esc(item.confidence)} conf.</span>
                </div>
              </summary>
              <div class="finding-body">
                <div class="finding-kv">
                  <div><strong>Description:</strong> ${esc(item.description)}</div>
                  ${item.evidence ? `<div><strong>Evidence:</strong> <span class="mono">${esc(item.evidence)}</span></div>` : ''}
                  ${item.selector ? `<div><strong>Affected element:</strong> <span class="mono">${esc(item.selector)}</span></div>` : ''}
                  <div><strong>Suggested fix:</strong> ${esc(fix?.suggestedFix || item.recommendation)}</div>
                  ${item.requiresManualReview || fix?.needsReview ? `<div style="color:var(--warn);"><strong>Manual verification note:</strong> ${esc(fix?.reviewReason || fix?.verificationInstructions || 'Verify manually in context before applying this change.')}</div>` : ''}
                </div>
                ${shot ? `<img class="finding-shot" src="data:image/jpeg;base64,${shot}" data-zoom-src="data:image/jpeg;base64,${shot}" data-zoom-title="${esc(item.viewport || 'Viewport screenshot')}" tabindex="0" role="button" alt="Screenshot for ${esc(item.viewport || 'finding')}" />` : ''}
                ${code ? `
                  <div class="code-wrap">
                    <button type="button" class="copy-btn" data-copy-target="${snippetId}">Copy Code</button>
                    <pre class="code" id="${snippetId}">${esc(code)}</pre>
                  </div>` : ''}
              </div>
            </details>`;
        })
        .join('');

  return `
    <div class="card">
      <div class="issue-top" style="margin-bottom:10px;">
        <h3 class="section-title" style="margin:0;">All Findings (${filtered.length} of ${all.length})</h3>
        <button type="button" class="btn btn-ghost" id="clearFiltersBtn" style="min-height:32px;padding:0 12px;">Reset filters</button>
      </div>
      <div class="filter-toolbar" role="region" aria-label="Findings filters">
        <label class="filter-field filter-field-search" for="fltSearch">
          <span>Search</span>
          <input type="search" id="fltSearch" class="filter-control" placeholder="Search title, selector, evidence, rule…" value="${esc(f.search)}" />
        </label>
        <label class="filter-field" for="fltCategory">
          <span>Category</span>
          <select id="fltCategory" class="filter-control">
            <option value="all"${f.category === 'all' ? ' selected' : ''}>All categories</option>
            <option value="accessibility"${f.category === 'accessibility' ? ' selected' : ''}>Accessibility Compliance</option>
            <option value="viewport"${f.category === 'viewport' ? ' selected' : ''}>Responsive &amp; Visual Quality</option>
            <option value="images"${f.category === 'images' ? ' selected' : ''}>Media &amp; Asset Quality</option>
            <option value="links"${f.category === 'links' ? ' selected' : ''}>Link Integrity &amp; Network Health</option>
            <option value="seo"${f.category === 'seo' ? ' selected' : ''}>SEO Essentials</option>
            <option value="performance"${f.category === 'performance' ? ' selected' : ''}>Performance &amp; Core Web Vitals</option>
          </select>
        </label>
        <label class="filter-field" for="fltSeverity">
          <span>Severity</span>
          <select id="fltSeverity" class="filter-control">
            <option value="all"${f.severity === 'all' ? ' selected' : ''}>All severities</option>
            ${['Critical', 'Serious', 'Moderate', 'Minor', 'Informational'].map((s) => `<option value="${s}"${f.severity === s ? ' selected' : ''}>${s}</option>`).join('')}
          </select>
        </label>
        <label class="filter-field" for="fltStatus">
          <span>Status</span>
          <select id="fltStatus" class="filter-control">
            <option value="all"${f.status === 'all' ? ' selected' : ''}>All statuses</option>
            ${['Confirmed', 'Potential', 'Needs Review', 'Unverified', 'Skipped'].map((s) => `<option value="${s}"${f.status === s ? ' selected' : ''}>${s}</option>`).join('')}
          </select>
        </label>
        <label class="filter-field" for="fltConfidence">
          <span>Confidence</span>
          <select id="fltConfidence" class="filter-control">
            <option value="all"${f.confidence === 'all' ? ' selected' : ''}>All confidence</option>
            ${['High', 'Medium', 'Low'].map((s) => `<option value="${s}"${f.confidence === s ? ' selected' : ''}>${s}</option>`).join('')}
          </select>
        </label>
        <label class="filter-field" for="fltWcag">
          <span>WCAG Criterion</span>
          <select id="fltWcag" class="filter-control">
            <option value="all"${f.wcag === 'all' ? ' selected' : ''}>All criteria</option>
            ${wcagOptions.map((c) => `<option value="${esc(c)}"${f.wcag === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}
          </select>
        </label>
        <label class="filter-field" for="fltViewport">
          <span>Viewport</span>
          <select id="fltViewport" class="filter-control">
            <option value="all"${f.viewport === 'all' ? ' selected' : ''}>All viewports</option>
            ${vpOptions.map((v) => `<option value="${esc(v)}"${f.viewport === v ? ' selected' : ''}>${esc(v)}</option>`).join('')}
          </select>
        </label>
      </div>
      <div id="filteredFindingsList">${rowsHtml}</div>
    </div>`;
}

function bindOverviewFilters() {
  const map = {
    fltCategory: 'category',
    fltSeverity: 'severity',
    fltStatus: 'status',
    fltConfidence: 'confidence',
    fltWcag: 'wcag',
    fltViewport: 'viewport',
  };
  Object.entries(map).forEach(([domId, key]) => {
    const node = el(domId);
    if (node) {
      node.addEventListener('change', () => {
        state.filters[key] = node.value;
        renderActiveTab();
      });
    }
  });
  const search = el('fltSearch');
  if (search) {
    search.addEventListener('input', () => {
      state.filters.search = search.value;
      const pos = search.selectionStart;
      renderActiveTab();
      const refocused = el('fltSearch');
      if (refocused) {
        refocused.focus();
        try { refocused.setSelectionRange(pos, pos); } catch { /* ignore */ }
      }
    });
  }
  const reset = el('clearFiltersBtn');
  if (reset) {
    reset.addEventListener('click', () => {
      resetFilters();
      renderActiveTab();
    });
  }
}

function renderOverview(r) {
  const scoreCards = r.categoryScores
    .map(
      (c, i) => `
      <div class="score-tile" style="--delay:${i * 55}ms">
        <div class="score-tile-top">
          <span class="score-tile-label">${esc(CATEGORY_LABELS[c.id] || c.label)}</span>
          <span class="badge ${badgeCls(c.status)}">${c.score === null ? (c.status === 'unavailable' ? 'N/A' : 'Skip') : esc(c.grade)}</span>
        </div>
        <div class="score-tile-val tabular" style="color:${scoreColor(c.score)}">${c.score === null ? '—' : c.score}</div>
        <div class="mini-bar-track">
          <div class="mini-bar-fill" data-bar-pct="${c.score ?? 0}" style="background:${barColor(c.score)};"></div>
        </div>
      </div>`
    )
    .join('');

  const ai = r.aiRemediation;
  const aiLabel = (p, m) => p === 'azure-openai' ? `AI-Assisted · Azure OpenAI${m ? ` (${esc(m)})` : ''}` : p === 'gemini' ? `AI-Assisted · Gemini (${esc(m)})` : 'Rule-Based Engine';
  const aiSummaryCard = ai
    ? `
      <div class="card">
        <div class="issue-top" style="margin-bottom:10px;">
          <h3 class="section-title" style="margin:0;">Executive Summary</h3>
          <span class="badge ${ai.provider !== 'built-in-engine' ? 'badge-ai' : 'badge-rule'}">${aiLabel(ai.provider, ai.model)}</span>
        </div>
        <p style="margin:0 0 14px;color:var(--ink-secondary);font-size:14px;">${esc(ai.executiveSummary)}</p>
        ${ai.topPriorities?.length ? `<ol class="priority-list">${ai.topPriorities.map((p, i) => `<li class="priority-item"><span class="priority-num tabular">${i + 1}</span><span>${esc(p)}</span></li>`).join('')}</ol>` : ''}
      </div>`
    : '';

  const errorsBlock = r.errors?.length
    ? `
      <div class="card" style="border-color:#fde68a;background:#fffbeb;">
        <h3 class="section-title" style="color:#92400e;">Partial Scan Errors (${r.errors.length})</h3>
        <ul class="detail-list">${r.errors.map((e) => `<li><strong>${esc(e.module)}:</strong> ${esc(e.message)}</li>`).join('')}</ul>
      </div>`
    : '';

  const ev = r.engineVersions;
  const durations = r.categoryDurationsMs ? Object.entries(r.categoryDurationsMs) : [];
  const engineMeta = (ev || r.scanConfig || durations.length)
    ? `
      <div class="card">
        <h3 class="section-title">Scan Metadata &amp; Engine Versions</h3>
        <div class="metrics-row" style="margin-bottom:${durations.length ? '10px' : '0'};">
          ${r.scanConfig ? `<div class="metric-box"><div class="metric-label">WCAG Target</div><div class="metric-value" style="font-size:16px;">${esc(`${r.scanConfig.wcagVersion} ${r.scanConfig.wcagLevel}`)}</div></div>` : ''}
          ${r.scanConfig ? `<div class="metric-box"><div class="metric-label">Responsive Mode</div><div class="metric-value" style="font-size:16px;">${esc(r.scanConfig.viewportMode)}</div></div>` : ''}
          ${ev?.axeCore ? `<div class="metric-box"><div class="metric-label">axe-core</div><div class="metric-value mono" style="font-size:15px;">v${esc(ev.axeCore)}</div></div>` : ''}
          ${ev?.wave ? `<div class="metric-box"><div class="metric-label">Supplemental A11y</div><div class="metric-value" style="font-size:13px;">${esc(ev.wave)}</div></div>` : ''}
          ${ev?.lighthouse ? `<div class="metric-box"><div class="metric-label">Lighthouse</div><div class="metric-value mono" style="font-size:15px;">v${esc(ev.lighthouse)}</div></div>` : ''}
          ${ev?.sitepulse ? `<div class="metric-box"><div class="metric-label">SitePulse</div><div class="metric-value mono" style="font-size:15px;">v${esc(ev.sitepulse)}</div></div>` : ''}
        </div>
        ${durations.length ? `<div class="issue-meta"><strong>Stage durations:</strong> ${durations.map(([k, ms]) => `${esc(k)} ${(ms / 1000).toFixed(2)}s`).join(' · ')}</div>` : ''}
      </div>`
    : '';

  return `
    <div class="score-grid">${scoreCards}</div>
    ${errorsBlock}
    ${aiSummaryCard}
    <div class="card">
      <h3 class="section-title">Issue Severity Breakdown</h3>
      <div class="metrics-row" style="margin-bottom:0;">
        <div class="metric-box"><div class="metric-label">Total Findings</div><div class="metric-value tabular">${r.summary.totalIssues}</div></div>
        <div class="metric-box"><div class="metric-label">▲ Critical</div><div class="metric-value tabular" style="color:${r.summary.criticalIssues ? 'var(--bad)' : 'var(--good)'}">${r.summary.criticalIssues}</div></div>
        <div class="metric-box"><div class="metric-label">◆ Serious</div><div class="metric-value tabular" style="color:${r.summary.seriousIssues ? 'var(--bad)' : 'var(--good)'}">${r.summary.seriousIssues}</div></div>
        <div class="metric-box"><div class="metric-label">● Moderate</div><div class="metric-value tabular" style="color:${r.summary.moderateIssues ? 'var(--warn)' : 'var(--good)'}">${r.summary.moderateIssues}</div></div>
        <div class="metric-box"><div class="metric-label">○ Minor / Alerts</div><div class="metric-value tabular">${r.summary.minorIssues}</div></div>
        <div class="metric-box"><div class="metric-label">HTTP Status</div><div class="metric-value tabular">${r.summary.httpStatus ?? '—'}</div></div>
      </div>
    </div>
    ${engineMeta}
    ${renderFilteredFindings(r)}`;
}

function renderAccessibility(r) {
  const axe = r.accessibility?.axe;
  const wave = r.accessibility?.wave;
  let html = '';

  if (axe) {
    const filtered = state.a11yFilter === 'all' ? axe.violations : axe.violations.filter((v) => v.impact === state.a11yFilter);
    const bpList = Array.isArray(axe.bestPracticeViolations) ? axe.bestPracticeViolations : [];
    const standardLabel = axe.standard || (axe.wcagVersion && axe.conformanceLevel ? `WCAG ${axe.wcagVersion} ${axe.conformanceLevel}` : 'WCAG 2.2 AA');
    html += `
      <div class="card">
        <div class="issue-top" style="margin-bottom:10px;">
          <div>
            <h3 class="section-title" style="margin:0;">Accessibility Compliance · axe-core (${esc(standardLabel)})</h3>
            <p class="issue-meta" style="margin:2px 0 0;">
              ${axe.axeVersion ? `axe-core v${esc(axe.axeVersion)} · ` : ''}
              ${axe.violationCount} automated WCAG violation rule(s) (${axe.totalAffectedNodes} node(s)) ·
              ${axe.passesCount} passed · ${axe.incompleteCount} incomplete${bpList.length ? ` · ${bpList.length} separate best-practice rule(s)` : ''}
            </p>
          </div>
          <span class="badge ${badgeCls(axe.score >= 85 ? 'good' : axe.score >= 60 ? 'warn' : 'bad')}">${axe.score}/100</span>
        </div>

        ${axe.complianceDisclaimer ? `<div class="notice notice-warn">${esc(axe.complianceDisclaimer)}</div>` : '<div class="notice notice-warn">Automated checks detect only a subset of WCAG success criteria and cannot prove full WCAG conformance. Manual keyboard, screen reader, and cognitive review are required.</div>'}
        ${axe.tagsUsed?.length ? `<div class="issue-meta" style="margin-bottom:10px;">Active axe-core WCAG tags: ${axe.tagsUsed.map((t) => `<span class="badge badge-info mono" style="margin-right:4px;text-transform:none;">${esc(t)}</span>`).join('')}</div>` : ''}
        ${axe.unsupportedTagNotes?.length ? `<div class="notice" style="margin-bottom:10px;">${axe.unsupportedTagNotes.map((n) => `<div>${esc(n)}</div>`).join('')}</div>` : ''}
        ${axe.excludedObsoleteCriteria?.length ? `<div class="notice" style="margin-bottom:10px;"><strong>Excluded obsolete SC 4.1.1 rule(s):</strong> ${axe.excludedObsoleteCriteria.map((id) => `<span class="mono">${esc(id)}</span>`).join(', ')} (removed in WCAG 2.2)</div>` : ''}

        <div class="filter-row" role="group" aria-label="Filter violations by impact">
          ${['all', 'critical', 'serious', 'moderate', 'minor']
            .map((lvl) => `<button type="button" class="pill-btn ${state.a11yFilter === lvl ? 'active' : ''}" data-a11y-filter="${lvl}">${lvl === 'all' ? `All (${axe.violationCount})` : `${lvl} (${axe.impactCounts[lvl]})`}</button>`)
            .join('')}
        </div>

        ${filtered.length === 0 ? '<div class="notice">No automated violations matched this filter. Remember: zero automated violations does not guarantee complete WCAG conformance — manual testing is still required.</div>' : filtered.map((v, i) => `
          <details class="finding-card">
            <summary class="finding-summary">
              <div>
                <strong>${esc(v.help)}</strong> <span class="mono" style="font-size:12px;color:var(--ink-muted);">(${esc(v.id)})</span>
                <div class="issue-meta">${v.wcagCriteria.map((c) => `<span class="mono" style="margin-right:8px;">${esc(c)}</span>`).join('')}</div>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">${sevBadge(v.impact)}<span class="badge badge-info">${v.nodeCount} node(s)</span></div>
            </summary>
            <div class="finding-body">
              <div class="finding-kv">
                <div><strong>Description:</strong> ${esc(v.description)}</div>
                ${v.nodes[0]?.target ? `<div><strong>Selector:</strong> <span class="mono">${esc(v.nodes[0].target.join(' '))}</span></div>` : ''}
                ${v.nodes[0]?.failureSummary ? `<div><strong>Failure details:</strong> ${esc(v.nodes[0].failureSummary)}</div>` : ''}
                <div><a href="${esc(safeHref(v.helpUrl))}" target="_blank" rel="noopener noreferrer" style="color:var(--primary);">Rule documentation</a></div>
              </div>
              ${v.nodes[0]?.html ? `<div class="code-wrap"><button type="button" class="copy-btn" data-copy-target="axe-html-${i}">Copy Code</button><pre class="code" id="axe-html-${i}">${esc(v.nodes[0].html)}</pre></div>` : ''}
            </div>
          </details>`).join('')}

        ${axe.manualVerificationRequirements?.length ? `
          <details class="detail-panel">
            <summary>Manual Verification Requirements (${axe.manualVerificationRequirements.length})</summary>
            <ul class="detail-list">${axe.manualVerificationRequirements.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>
          </details>` : ''}

        ${axe.untestedSuccessCriteria?.length ? `
          <details class="detail-panel">
            <summary>Untested Success Criteria (${axe.untestedSuccessCriteria.length})</summary>
            <ul class="detail-list">${axe.untestedSuccessCriteria.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>
          </details>` : ''}
      </div>`;

    if (bpList.length > 0) {
      html += `
        <div class="card">
          <div class="issue-top" style="margin-bottom:8px;">
            <div>
              <h3 class="section-title" style="margin:0;">Best-Practice Rules (Separate from WCAG Conformance)</h3>
              <p class="issue-meta" style="margin:2px 0 0;">These ${bpList.length} rule(s) use the axe-core <span class="mono">best-practice</span> tag and do not affect WCAG violation counts or conformance score.</p>
            </div>
            <span class="badge badge-info">${bpList.length} rule(s)</span>
          </div>
          ${bpList.map((v, i) => `
            <details class="finding-card">
              <summary class="finding-summary">
                <div><strong>${esc(v.help)}</strong> <span class="mono" style="font-size:12px;color:var(--ink-muted);">(${esc(v.id)})</span></div>
                <div style="display:flex;gap:6px;"><span class="badge badge-info">Best practice</span>${sevBadge(v.impact)}<span class="badge badge-info">${v.nodeCount} node(s)</span></div>
              </summary>
              <div class="finding-body">
                <p class="issue-body">${esc(v.description)}</p>
                ${v.nodes[0]?.html ? `<div class="code-wrap"><button type="button" class="copy-btn" data-copy-target="bp-html-${i}">Copy Code</button><pre class="code" id="bp-html-${i}">${esc(v.nodes[0].html)}</pre></div>` : ''}
              </div>
            </details>`).join('')}
        </div>`;
    }
  }

  if (wave) {
    const waveEngineLabel =
      wave.label ||
      (wave.source === 'wave-api' ? 'WebAIM WAVE API' : 'SitePulse Supplemental Accessibility Checks');
    const isOfficial = wave.source === 'wave-api';
    html += `
      <div class="card">
        <div class="issue-top" style="margin-bottom:10px;">
          <div>
            <h3 class="section-title" style="margin:0;">${esc(waveEngineLabel)}</h3>
            <p class="issue-meta" style="margin:2px 0 0;">${isOfficial ? 'Results returned by the official WebAIM WAVE API.' : 'Custom DOM heuristic checks — NOT official WebAIM WAVE results. Configure optional WAVE_API_KEY for official API data.'}</p>
          </div>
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

  return html || '<div class="card"><div class="notice">Accessibility Compliance checks were disabled for this run. Enable them in Audit options to inspect WCAG findings.</div></div>';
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
  if (!vp) return '<div class="card"><div class="notice">Responsive &amp; Visual Quality testing was skipped for this run.</div></div>';
  const hasAnnotated = vp.viewports.some((v) => Boolean(v.annotatedScreenshotBase64));
  const modeLabel =
    vp.mode === 'device' ? 'Device Simulation' : vp.mode === 'custom' ? 'Custom Viewport' : vp.mode === 'smart' ? 'Smart Scan' : 'Fixed Viewports (Legacy)';
  return `
    <div class="card">
      <div class="issue-top" style="margin-bottom:12px;">
        <div>
          <h3 class="section-title" style="margin:0;">Responsive &amp; Visual Quality · ${esc(modeLabel)}</h3>
          <p class="issue-meta" style="margin:2px 0 0;">
            ${vp.viewports.length} viewport(s) tested ·
            Viewport meta: <span class="mono">${esc(vp.viewportMetaContent || 'Missing')}</span> ·
            Click any preview to zoom
          </p>
        </div>
        <div class="filter-row" style="margin:0;">
          ${hasAnnotated ? `<button type="button" class="pill-btn ${state.vpMode === 'annotated' ? 'active' : ''}" data-vp-mode="annotated">Highlight defects</button>` : ''}
          <button type="button" class="pill-btn ${state.vpMode === 'fold' || (!hasAnnotated && state.vpMode === 'annotated') ? 'active' : ''}" data-vp-mode="fold">Clean capture</button>
          <button type="button" class="pill-btn ${state.vpMode === 'full' ? 'active' : ''}" data-vp-mode="full">Full page</button>
        </div>
      </div>
      <div class="notice">
        ${vp.breakpointDiscoveryNote ? `<div>${esc(vp.breakpointDiscoveryNote)}</div>` : 'Testing discrete breakpoints complements — and does not replace — checking fluid behavior between breakpoints.'}
        ${vp.discoveredBreakpoints?.length ? `<div style="margin-top:4px;"><strong>Discovered CSS breakpoints:</strong> ${vp.discoveredBreakpoints.map((bp) => `<span class="mono" style="margin-right:6px;">${bp}px</span>`).join('')}</div>` : ''}
        ${hasAnnotated ? '<div style="margin-top:4px;">Dashed <strong>red</strong> outlines mark overflowing elements; dotted <strong>amber</strong> outlines mark tap targets under 24×24px.</div>' : ''}
      </div>
      <div class="vp-grid">
        ${vp.viewports
          .map((v) => {
            const shot =
              state.vpMode === 'annotated' && v.annotatedScreenshotBase64
                ? v.annotatedScreenshotBase64
                : state.vpMode === 'full' && v.fullPageScreenshotBase64
                  ? v.fullPageScreenshotBase64
                  : v.screenshotBase64;
            const chrome = v.isMobile
              ? `<div class="device-chrome"><span class="device-pill"></span><span class="device-label-tiny mono" style="margin-left:auto;">${v.width}×${v.height}</span></div>`
              : `<div class="device-chrome"><span class="device-dot"></span><span class="device-dot"></span><span class="device-dot"></span><span class="device-label-tiny mono">${v.width}×${v.height}</span></div>`;
            return `
              <div class="vp-card">
                <div class="issue-top">
                  <strong>${esc(v.label)}</strong>
                  <span class="badge ${badgeCls(v.score >= 85 ? 'good' : v.score >= 60 ? 'warn' : 'bad')}">${v.score}/100</span>
                </div>
                ${v.selectionReason ? `<div class="vp-reason">${esc(v.selectionReason)}</div>` : ''}
                <div class="issue-meta vp-stats">
                  <span class="vp-stat">Overflow: <strong>${v.hasHorizontalOverflow ? `${v.overflowPx}px` : 'None'}</strong></span>
                  <span class="vp-stat">Small targets: <strong>${v.smallTapTargetsCount}</strong></span>
                  <span class="vp-stat">Small text: <strong>${v.smallTextElementsCount}</strong></span>${v.textClippingCount ? `<span class="vp-stat">Clipping: <strong>${v.textClippingCount}</strong></span>` : ''}${v.overlapCount ? `<span class="vp-stat">Overlap: <strong>${v.overlapCount}</strong></span>` : ''}${v.fixedObstructionCount ? `<span class="vp-stat">Fixed: <strong>${v.fixedObstructionCount}</strong></span>` : ''}
                </div>
                ${shot ? `<div class="device-frame" data-zoom-label="${esc(v.label)}" role="button" tabindex="0" aria-label="Zoom ${esc(v.label)} screenshot">${chrome}<div class="device-screen"><img src="data:image/jpeg;base64,${shot}" alt="${esc(v.label)} screenshot" /></div></div>` : '<p class="issue-meta">No screenshot captured.</p>'}
                ${v.issues.length ? `<div style="margin-top:10px;">${v.issues.map((i) => {
                  const dims = i.viewportWidth && i.viewportHeight ? `${i.viewportWidth}×${i.viewportHeight}` : `${v.width}×${v.height}`;
                  const statusBadge = i.status === 'Needs Review' ? '<span class="badge badge-warn">Needs Review</span> ' : '';
                  const prefix = /^\[\d+[×x]\d+\]/.test(i.message) ? '' : `<span class="mono" style="color:var(--ink-muted);font-size:11px;">[${dims}]</span> `;
                  return `<div style="font-size:12px;margin-top:6px;">${statusBadge}${sevBadge(i.severity)} ${prefix}${esc(i.message)}</div>`;
                }).join('')}</div>` : '<div style="font-size:12px;color:var(--good);margin-top:10px;font-weight:600;">No layout issues detected at this viewport.</div>'}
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
  if (!im) return '<div class="card"><div class="notice">Media &amp; Asset Quality checks were skipped for this run.</div></div>';
  const isLegacyImages = im.loadedCount === undefined;
  const breakdown = Object.entries(im.formatBreakdown).map(([fmt, count]) => `<span class="badge badge-info">${esc(fmt)}: ${count}</span>`).join(' ');
  const imgStatusBadge = (st) => st === 'Confirmed Broken' || st === 'Legacy: Not Loaded' ? 'badge-bad' : st === 'Loaded' ? 'badge-pass' : 'badge-warn';

  const videos = im.videos || [];
  const audios = im.audios || [];

  return `
    <div class="card">
      <h3 class="section-title">Media &amp; Asset Quality</h3>
      <div class="metrics-row">
        <div class="metric-box"><div class="metric-label">Images / Picture</div><div class="metric-value tabular">${im.totalImages}${im.pictureCount !== undefined ? ` / ${im.pictureCount}` : ''}</div></div>
        <div class="metric-box"><div class="metric-label">Total Weight</div><div class="metric-value tabular">${esc(im.totalSizeFormatted)}</div></div>
        <div class="metric-box"><div class="metric-label">${isLegacyImages ? 'Broken (Legacy)' : 'Confirmed Broken'}</div><div class="metric-value tabular" style="color:${im.brokenCount ? 'var(--bad)' : 'var(--good)'}">${im.brokenCount}</div></div>
        <div class="metric-box"><div class="metric-label">Missing Alt</div><div class="metric-value tabular" style="color:${im.missingAltCount ? 'var(--bad)' : 'var(--good)'}">${im.missingAltCount}</div></div>
        <div class="metric-box"><div class="metric-label">Inline SVG</div><div class="metric-value tabular">${im.inlineSvgCount}</div></div>
        <div class="metric-box"><div class="metric-label">Video / Audio</div><div class="metric-value tabular">${im.videoCount ?? 0} / ${im.audioCount ?? 0}</div></div>
      </div>
      ${breakdown ? `<div style="margin-bottom:14px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;"><span style="font-size:12px;color:var(--ink-muted);font-weight:600;">Formats:</span> ${breakdown}</div>` : ''}
      ${im.images.length === 0 ? '<div class="notice">No &lt;img&gt; elements found on this page.</div>' : `
        <div class="table-wrap">
          <table>
            <thead><tr><th>Image Source</th><th>Load Status</th><th>Format / Size</th><th>Natural / Rendered</th><th>Alt Status</th><th>Findings</th></tr></thead>
            <tbody>
              ${im.images
                .map((img) => {
                  const st = img.loadStatus || (img.isLoaded ? 'Loaded' : 'Legacy: Not Loaded');
                  const tags = [
                    img.inPicture ? '<span class="badge badge-info">&lt;picture&gt;</span>' : '',
                    img.hasSrcset ? '<span class="badge badge-info">srcset</span>' : '',
                    img.isLikelyLcp ? '<span class="badge badge-warn">Likely LCP</span>' : '',
                    img.isLazy ? '<span class="badge badge-info">lazy</span>' : '',
                  ].filter(Boolean).join(' ');
                  return `
                  <tr>
                    <td class="cell-url mono">${esc(img.src)}${tags ? `<div style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap;">${tags}</div>` : ''}${img.alt ? `<div style="font-family:Inter,sans-serif;color:var(--ink-muted);margin-top:2px;">alt: "${esc(img.alt)}"</div>` : ''}${img.evidence ? `<div style="font-family:Inter,sans-serif;color:var(--ink-muted);margin-top:2px;font-size:11.5px;">${esc(img.evidence)}</div>` : ''}</td>
                    <td><span class="badge ${imgStatusBadge(st)}">${esc(st)}</span></td>
                    <td class="tabular"><span class="badge badge-info">${esc(img.format)}</span><div style="font-size:12px;margin-top:2px;">${esc(img.fileSizeFormatted)}</div></td>
                    <td class="mono tabular" style="font-size:12px;">${img.naturalWidth}×${img.naturalHeight} / ${img.renderedWidth}×${img.renderedHeight}</td>
                    <td><span class="badge ${img.altStatus === 'missing' ? 'badge-bad' : img.altStatus === 'empty' ? 'badge-warn' : 'badge-pass'}">${esc(img.altStatus)}</span>${img.altQualityNote ? `<div class="issue-meta">${esc(img.altQualityNote)}</div>` : ''}</td>
                    <td style="font-size:12px;">${img.issues.filter((x) => x.severity !== 'info').map((x) => `<div style="margin-bottom:3px;">${sevBadge(x.severity)} ${esc(x.message)}</div>`).join('') || '<span style="color:var(--good);font-weight:600;">No defects flagged</span>'}</td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>`}
      ${videos.length > 0 ? `
        <h4 class="section-title" style="font-size:14.5px;margin-top:18px;">Video Elements (${videos.length})</h4>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Selector / Source</th><th>Status</th><th>Captions</th><th>Controls / Autoplay</th><th>Findings</th></tr></thead>
            <tbody>
              ${videos.map((v) => `
                <tr>
                  <td class="cell-url mono">${esc(v.selector)}${v.src ? `<div class="issue-meta">${esc(v.src)}</div>` : ''}</td>
                  <td><span class="badge ${v.loadStatus === 'Confirmed Broken' ? 'badge-bad' : v.loadStatus === 'Loaded' ? 'badge-pass' : 'badge-warn'}">${esc(v.loadStatus)}</span></td>
                  <td>${v.hasCaptionTrack ? `<span class="badge badge-warn">${v.captionTrackCount} track(s) · verify accuracy</span>` : '<span class="badge badge-bad">None detected</span>'}</td>
                  <td style="font-size:12px;">Controls: ${v.hasControls ? 'Yes' : 'No'} · Autoplay: ${v.autoplay ? (v.muted ? 'Muted' : 'Unmuted') : 'No'}</td>
                  <td style="font-size:12px;">${v.issues.map((x) => `<div style="margin-bottom:3px;">${sevBadge(x.severity)} ${esc(x.message)}</div>`).join('') || 'OK'}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : ''}
      ${audios.length > 0 ? `
        <h4 class="section-title" style="font-size:14.5px;margin-top:18px;">Audio Elements (${audios.length})</h4>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Selector / Source</th><th>Status</th><th>Transcript</th><th>Findings</th></tr></thead>
            <tbody>
              ${audios.map((a) => `
                <tr>
                  <td class="cell-url mono">${esc(a.selector)}${a.src ? `<div class="issue-meta">${esc(a.src)}</div>` : ''}</td>
                  <td><span class="badge ${a.loadStatus === 'Confirmed Broken' ? 'badge-bad' : a.loadStatus === 'Loaded' ? 'badge-pass' : 'badge-warn'}">${esc(a.loadStatus)}</span></td>
                  <td><span class="badge badge-warn">${esc(a.transcriptStatus)}</span></td>
                  <td style="font-size:12px;">${a.issues.map((x) => `<div style="margin-bottom:3px;">${sevBadge(x.severity)} ${esc(x.message)}</div>`).join('')}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : ''}
    </div>`;
}

function renderLinks(r) {
  const ln = r.linksNetwork;
  if (!ln) return '<div class="card"><div class="notice">Link Integrity &amp; Network Health checks were skipped for this run.</div></div>';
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
  return `
    <div class="card">
      <h3 class="section-title">Link Integrity &amp; Network Health</h3>
      <div class="metrics-row">
        <div class="metric-box"><div class="metric-label">Links Checked</div><div class="metric-value tabular">${ln.linksChecked} / ${ln.totalLinksFound}</div></div>
        <div class="metric-box"><div class="metric-label">${isLegacyLinks ? 'Broken (Legacy)' : 'Confirmed Broken'}</div><div class="metric-value tabular" style="color:${ln.brokenLinksCount ? 'var(--bad)' : 'var(--good)'}">${ln.brokenLinksCount}</div></div>
        <div class="metric-box"><div class="metric-label">Redirects</div><div class="metric-value tabular">${ln.redirectedLinksCount}</div></div>
        <div class="metric-box"><div class="metric-label">Restricted / 429</div><div class="metric-value tabular">${isLegacyLinks ? '—' : `${ln.accessRestrictedLinksCount ?? 0} / ${ln.rateLimitedLinksCount ?? 0}`}</div></div>
        <div class="metric-box"><div class="metric-label">Timed Out / Unv.</div><div class="metric-value tabular">${isLegacyLinks ? '—' : `${ln.timedOutLinksCount ?? 0} / ${(ln.unverifiedLinksCount ?? 0) + (ln.networkErrorLinksCount ?? 0)}`}</div></div>
      </div>
      ${ln.excludedByLimitCount ? `<div class="notice">${ln.excludedByLimitCount} link(s) excluded by the scan limit (maxLinks).</div>` : ''}

      ${ln.failedRequests.length ? `
        <h4 class="section-title" style="font-size:14.5px;">Failed Network Requests</h4>
        <div class="table-wrap" style="margin-bottom:18px;">
          <table>
            <thead><tr><th>Method</th><th>Status</th><th>Resource</th><th>URL</th></tr></thead>
            <tbody>
              ${ln.failedRequests.map((req) => `<tr><td class="mono">${esc(req.method)}</td><td><span class="badge ${req.status === 404 || req.status === 410 ? 'badge-bad' : 'badge-warn'}">${esc(req.status ?? req.errorText)}</span></td><td>${esc(req.resourceType)}</td><td class="cell-url mono">${esc(req.url)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>` : ''}

      <h4 class="section-title" style="font-size:14.5px;">Crawled Hyperlinks</h4>
      ${ln.links.length === 0 ? '<p class="issue-meta">No HTTP(S) hyperlinks found on the page.</p>' : `
        <div class="table-wrap">
          <table>
            <thead><tr><th>Classification</th><th>Code</th><th>Anchor Text</th><th>Destination</th><th>Time</th></tr></thead>
            <tbody>
              ${ln.links
                .map((l) => {
                  const cls = inferLegacyLinkCls(l);
                  return `
                  <tr>
                    <td><span class="badge ${linkBadge(cls)}">${esc(cls)}</span></td>
                    <td class="tabular">${esc(l.status ?? '—')}</td>
                    <td>${esc(l.text)}</td>
                    <td class="cell-url mono">${esc(l.url)}${l.redirected && l.finalUrl ? `<div style="color:var(--ink-muted);">→ ${esc(l.finalUrl)}</div>` : ''}${l.evidence ? `<div style="font-family:Inter,sans-serif;color:var(--ink-muted);font-size:11.5px;margin-top:2px;">${esc(l.evidence)}</div>` : ''}</td>
                    <td class="tabular">${l.responseTimeMs !== null ? `${l.responseTimeMs}ms` : '—'}</td>
                  </tr>`;
                })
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
  if (!lh) return '<div class="card"><div class="notice">Performance &amp; Core Web Vitals (Lighthouse) is disabled by default to keep scans fast. Enable it under <strong>Audit options</strong> to run Lighthouse audits.</div></div>';
  return `
    <div class="card">
      <h3 class="section-title">Performance &amp; Core Web Vitals</h3>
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
            <span class="badge badge-opportunity">${esc(o.displayValue || (o.savingsMs ? `~${o.savingsMs}ms` : 'Opportunity'))}</span>
          </div>
          <p class="issue-body">${esc(o.description)}</p>
        </div>`).join('')}
    </div>`;
}

function renderSeo(r) {
  const seo = r.seo;
  if (!seo) return '<div class="card"><div class="notice">SEO Essentials checks were skipped for this run.</div></div>';
  const classify = (c) => c.classification || (c.status === 'fail' ? 'error' : c.status === 'warn' ? 'warning' : 'pass');
  const counts = seo.classificationCounts || {
    error: seo.checks.filter((c) => classify(c) === 'error').length,
    warning: seo.checks.filter((c) => classify(c) === 'warning').length,
    opportunity: seo.checks.filter((c) => classify(c) === 'opportunity').length,
    pass: seo.checks.filter((c) => classify(c) === 'pass').length,
  };
  const clsLabel = (cls) => cls === 'error' ? 'Technical Error' : cls === 'warning' ? 'Warning' : cls === 'opportunity' ? 'Opportunity' : 'Passed';
  return `
    <div class="card">
      <div class="issue-top" style="margin-bottom:14px;">
        <h3 class="section-title" style="margin:0;">SEO Essentials</h3>
        <span class="badge ${badgeCls(seo.score >= 85 ? 'good' : seo.score >= 60 ? 'warn' : 'bad')}">${seo.score}/100</span>
      </div>

      <div class="metrics-row" style="margin-bottom:14px;">
        <div class="metric-box"><div class="metric-label">Confirmed Errors</div><div class="metric-value tabular" style="color:${counts.error ? 'var(--bad)' : 'var(--good)'}">${counts.error}</div></div>
        <div class="metric-box"><div class="metric-label">Warnings</div><div class="metric-value tabular" style="color:${counts.warning ? 'var(--warn)' : 'var(--good)'}">${counts.warning}</div></div>
        <div class="metric-box"><div class="metric-label">Opportunities</div><div class="metric-value tabular">${counts.opportunity}</div></div>
        <div class="metric-box"><div class="metric-label">Passed Checks</div><div class="metric-value tabular" style="color:var(--good)">${counts.pass}</div></div>
      </div>

      <div class="serp-box">
        <div class="serp-url mono">${esc(r.finalUrl)}</div>
        <div class="serp-title">${esc(seo.title || 'Missing <title> tag')}</div>
        <p class="serp-desc">${esc(seo.metaDescription || 'No meta description provided. Search engines may pull a snippet from visible body text.')}</p>
      </div>

      <div class="table-wrap">
        <table>
          <thead><tr><th>Classification</th><th>Check</th><th>Value</th><th>Recommendation</th></tr></thead>
          <tbody>
            ${seo.checks
              .map((c) => {
                const cls = classify(c);
                return `
                <tr>
                  <td><span class="badge ${badgeCls(cls)}">${esc(clsLabel(cls))}</span></td>
                  <td><strong>${esc(c.label)}</strong></td>
                  <td class="cell-url">${esc(c.value || '—')}</td>
                  <td style="font-size:12px;color:var(--ink-secondary);">${esc(c.recommendation)}</td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    </div>`;
}

function renderAiFixes(r) {
  const ai = r.aiRemediation;
  if (!ai) return '<div class="card"><div class="notice">Smart Remediation was skipped for this run.</div></div>';
  const engineIsAi = ai.provider !== 'built-in-engine';
  const aiLabel = (p, m) => p === 'azure-openai' ? `AI-Assisted · Azure OpenAI${m ? ` (${esc(m)})` : ''}` : p === 'gemini' ? `AI-Assisted · Gemini (${esc(m)})` : 'Rule-Based Remediation Engine';
  const categories = ['all', 'accessibility', 'viewport', 'images', 'links', 'seo', 'performance'];
  const filtered = state.aiFilter === 'all' ? ai.fixes : ai.fixes.filter((f) => f.category === state.aiFilter);

  return `
    <div class="card">
      <div class="issue-top" style="margin-bottom:10px;">
        <h3 class="section-title" style="margin:0;">Smart Remediation</h3>
        <span class="badge ${engineIsAi ? 'badge-ai' : 'badge-rule'}">${aiLabel(ai.provider, ai.model)}</span>
      </div>
      ${ai.note ? `<div class="notice">${esc(ai.note)}</div>` : ''}
      ${engineIsAi ? '<div class="notice notice-warn">All AI-Assisted code recommendations must be reviewed and verified by a developer before applying to production.</div>' : ''}
      <p style="color:var(--ink-secondary);margin-top:0;">${esc(ai.executiveSummary)}</p>

      <div class="filter-row" role="group" aria-label="Filter remediation items by category">
        ${categories
          .map((cat) => `<button type="button" class="pill-btn ${state.aiFilter === cat ? 'active' : ''}" data-ai-filter="${cat}">${cat === 'all' ? 'All' : esc(CATEGORY_LABELS[cat] || cat)}</button>`)
          .join('')}
      </div>

      ${filtered.length === 0 ? '<div class="notice">No Smart Remediation items in this category.</div>' : filtered.map((f, idx) => {
        const originLabel = f.label || (engineIsAi ? 'AI-Assisted' : 'Rule-Based');
        return `
        <details class="finding-card" ${idx < 3 ? 'open' : ''}>
          <summary class="finding-summary">
            <div>
              <strong>${esc(f.title)}</strong>
              <div class="issue-meta">${esc(CATEGORY_LABELS[f.category] || f.category)} · ${esc(f.source)}${f.wcagOrStandard ? ` · ${esc(f.wcagOrStandard)}` : ''}</div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <span class="badge ${originLabel === 'AI-Assisted' ? 'badge-ai' : 'badge-rule'}">${esc(originLabel)}</span>
              ${f.needsReview ? '<span class="badge badge-warn">Needs review</span>' : ''}
              ${sevBadge(f.severity)}
              ${f.status ? `<span class="badge ${badgeCls(f.status)}">${esc(f.status)}</span>` : ''}
              ${f.confidence ? `<span class="badge badge-info">${esc(f.confidence)} conf.</span>` : ''}
            </div>
          </summary>
          <div class="finding-body">
            <div class="finding-kv">
              ${f.selector ? `<div><strong>Affected selector:</strong> <span class="mono">${esc(f.selector)}</span></div>` : ''}
              ${f.evidence ? `<div><strong>Evidence:</strong> <span class="mono">${esc(f.evidence)}</span></div>` : ''}
              <div><strong>Why it matters:</strong> ${esc(f.explanation)} ${esc(f.impact)}</div>
              <div class="fix-callout"><strong>Suggested fix:</strong> ${esc(f.suggestedFix)}${f.reviewReason ? `<div style="margin-top:6px;font-size:12px;color:var(--warn);"><strong>Review note:</strong> ${esc(f.reviewReason)}</div>` : ''}</div>
              ${f.verificationInstructions ? `<div><strong>Verification instructions:</strong> ${esc(f.verificationInstructions)}</div>` : ''}
            </div>
            ${f.codeSnippet ? `
              <div class="code-wrap">
                <div class="twig-label">${esc((f.codeLanguage || 'html').toUpperCase())} Snippet</div>
                <button type="button" class="copy-btn" data-copy-target="fix-code-${idx}">Copy Code</button>
                <pre class="code" id="fix-code-${idx}">${esc(f.codeSnippet)}</pre>
              </div>` : ''}
            ${f.drupalTwigSnippet ? `
              <div class="twig-block">
                <div class="twig-label">Drupal Twig Example</div>
                <div class="code-wrap">
                  <button type="button" class="copy-btn" data-copy-target="fix-twig-${idx}">Copy Code</button>
                  <pre class="code" id="fix-twig-${idx}">${esc(f.drupalTwigSnippet)}</pre>
                </div>
              </div>` : ''}
          </div>
        </details>`;
      }).join('')}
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
          btn.textContent = 'Copy Code';
          btn.classList.remove('copied');
        }, 1600);
      } catch {
        showToast('Unable to copy automatically');
      }
    });
  });
}

init();
