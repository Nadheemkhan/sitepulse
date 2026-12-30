import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import {
  DEFAULT_MAX_SCAN_DURATION_MS,
  DEFAULT_STAGE_TIMEOUTS,
  runFullAudit,
} from './orchestrator.js';
import { renderCsvReport } from './reporters/csv-reporter.js';
import { renderJsonReport } from './reporters/json-reporter.js';
import {
  cleanupExpiredReports,
  DEFAULT_MAX_REPORT_BYTES,
  DEFAULT_RETENTION_HOURS,
  deleteReportFiles,
  generateAccessToken,
  hashAccessToken,
  listSavedReports,
  loadSavedHtmlPath,
  loadSavedReport,
  saveAuditReport,
  setReportSharing,
  timingSafeTokenMatch,
  verifyReportAccess,
} from './reporters/storage.js';
import { detectChromeExecutable } from './utils/browser.js';
import { assertSafeTargetUrl, normalizeTargetUrl, parseAllowedHosts } from './utils/url.js';
import { resolveWcagConfig, SUPPORTED_WCAG_LEVELS, SUPPORTED_WCAG_VERSIONS } from './config/wcag.js';
import {
  DEFAULT_SMART_MAX_VIEWPORTS,
  DEVICE_PRESETS,
  MAX_SMART_VIEWPORTS,
  SUPPORTED_VIEWPORT_MODES,
  validateCustomViewport,
  validateDeviceNames,
  validateViewportMode,
} from './auditors/viewports.js';
import type { AuditOptions, ProgressEvent, StageTimeoutsConfig } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const REPORTS_DIR = path.resolve(process.env.REPORTS_DIR || './reports');
const PORT = Number(process.env.PORT || 3000);
const SERVER_VERSION = '1.4.0';

// Security, privacy & capacity controls
const ALLOW_PRIVATE_URLS = process.env.ALLOW_PRIVATE_URLS === 'true';
const ALLOWED_HOSTS = parseAllowedHosts(process.env.ALLOWED_HOSTS);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const MAX_CONCURRENT_AUDITS = Math.max(1, Number(process.env.MAX_CONCURRENT_AUDITS || 2));
const MAX_QUEUED_AUDITS = Math.max(0, Number(process.env.MAX_QUEUED_AUDITS || 5));
const MAX_LINKS_PER_SCAN = Math.max(1, Math.min(Number(process.env.MAX_LINKS_PER_SCAN || 50), 200));
const MAX_SCAN_DURATION_MS = Math.max(15_000, Number(process.env.MAX_SCAN_DURATION_MS || DEFAULT_MAX_SCAN_DURATION_MS));
const STAGE_TIMEOUTS: Required<StageTimeoutsConfig> = {
  navigation: Math.max(5_000, Number(process.env.NAV_TIMEOUT_MS || DEFAULT_STAGE_TIMEOUTS.navigation)),
  accessibility: Math.max(5_000, Number(process.env.A11Y_TIMEOUT_MS || DEFAULT_STAGE_TIMEOUTS.accessibility)),
  media: Math.max(5_000, Number(process.env.MEDIA_TIMEOUT_MS || DEFAULT_STAGE_TIMEOUTS.media)),
  links: Math.max(5_000, Number(process.env.LINKS_TIMEOUT_MS || DEFAULT_STAGE_TIMEOUTS.links)),
  seo: Math.max(5_000, Number(process.env.SEO_TIMEOUT_MS || DEFAULT_STAGE_TIMEOUTS.seo)),
  responsive: Math.max(10_000, Number(process.env.RESPONSIVE_TIMEOUT_MS || DEFAULT_STAGE_TIMEOUTS.responsive)),
  lighthouse: Math.max(10_000, Number(process.env.LIGHTHOUSE_TIMEOUT_MS || DEFAULT_STAGE_TIMEOUTS.lighthouse)),
  ai: Math.max(5_000, Number(process.env.AI_TIMEOUT_MS || DEFAULT_STAGE_TIMEOUTS.ai)),
};
const RATE_LIMIT_WINDOW_MS = Math.max(10_000, Number(process.env.RATE_LIMIT_WINDOW_MS || 60_000));
const RATE_LIMIT_MAX_REQUESTS = Math.max(1, Number(process.env.RATE_LIMIT_MAX_REQUESTS || 10));
const REPORT_RETENTION_HOURS = Math.max(0.01, Number(process.env.REPORT_RETENTION_HOURS || DEFAULT_RETENTION_HOURS));
const MAX_REPORT_BYTES = Math.max(64 * 1024, Number(process.env.MAX_REPORT_BYTES || DEFAULT_MAX_REPORT_BYTES));
const ENABLE_PUBLIC_HISTORY = process.env.ENABLE_PUBLIC_HISTORY === 'true';
const ALLOW_LEGACY_PUBLIC_REPORTS = process.env.ALLOW_LEGACY_PUBLIC_REPORTS === 'true';
const ADMIN_API_TOKEN_HASH = process.env.ADMIN_API_TOKEN?.trim()
  ? hashAccessToken(process.env.ADMIN_API_TOKEN.trim())
  : null;
const MAX_SSE_CLIENTS_PER_JOB = 5;

function logEvent(level: 'info' | 'warn' | 'error', event: string, fields: Record<string, unknown> = {}) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...fields,
  };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

interface AuditJob {
  jobId: string;
  url: string;
  accessTokenHash: string;
  options: AuditOptions;
  controller: AbortController;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  events: ProgressEvent[];
  reportId?: string;
  expiresAt?: string;
  error?: string;
  clients: Set<Response>;
  createdAt: number;
}

const jobs = new Map<string, AuditJob>();
const jobQueue: AuditJob[] = [];
let activeAudits = 0;
let shuttingDown = false;
const rateBuckets = new Map<string, number[]>();

function isRateLimited(ip: string): { limited: boolean; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent = (rateBuckets.get(ip) || []).filter((ts) => ts > cutoff);
  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
    rateBuckets.set(ip, recent);
    return { limited: true, retryAfterSec };
  }
  recent.push(now);
  rateBuckets.set(ip, recent);
  return { limited: false, retryAfterSec: 0 };
}

function extractToken(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && /^bearer\s+/i.test(auth)) {
    const t = auth.replace(/^bearer\s+/i, '').trim();
    if (t) return t;
  }
  const headerToken = req.headers['x-report-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const queryToken = req.query.token;
  if (typeof queryToken === 'string' && queryToken.trim()) {
    return queryToken.trim();
  }
  return undefined;
}

function isValidReportIdParam(id: string): boolean {
  return /^[a-z0-9-]+$/i.test(id) && id.length <= 80;
}

function safeWrite(res: Response, chunk: string): boolean {
  if (res.writableEnded || res.destroyed) return false;
  try {
    res.write(chunk);
    return true;
  } catch {
    return false;
  }
}

function closeJobClients(job: AuditJob) {
  for (const client of job.clients) {
    try {
      if (!client.writableEnded && !client.destroyed) client.end();
    } catch {
      // ignore socket teardown race
    }
  }
  job.clients.clear();
}

function broadcast(job: AuditJob, eventName: string, payload: unknown) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of Array.from(job.clients)) {
    if (!safeWrite(res, frame)) {
      job.clients.delete(res);
    }
  }
}

function scheduleJobRetention(jobId: string) {
  setTimeout(() => jobs.delete(jobId), 10 * 60 * 1000).unref();
}

function drainQueue() {
  while (!shuttingDown && activeAudits < MAX_CONCURRENT_AUDITS && jobQueue.length > 0) {
    const next = jobQueue.shift();
    if (!next || next.status !== 'queued') continue;
    startJobExecution(next);
  }
}

function notifyQueuePositions() {
  jobQueue.forEach((queuedJob, idx) => {
    broadcast(queuedJob, 'queued', {
      jobId: queuedJob.jobId,
      queuePosition: idx + 1,
      message: `Queued (#${idx + 1} waiting for an available scanner slot)…`,
    });
  });
}

function startJobExecution(job: AuditJob) {
  job.status = 'running';
  activeAudits++;
  const rawTokenForSave = pendingTokens.get(job.jobId);
  pendingTokens.delete(job.jobId);

  logEvent('info', 'audit.started', { jobId: job.jobId, host: (() => { try { return new URL(job.url).hostname; } catch { return 'unknown'; } })() });

  const jobOptions: AuditOptions = {
    ...job.options,
    signal: job.controller.signal,
    maxScanDurationMs: MAX_SCAN_DURATION_MS,
    stageTimeouts: STAGE_TIMEOUTS,
  };

  runFullAudit(jobOptions, (ev) => {
    if (job.status !== 'running') return;
    job.events.push(ev);
    broadcast(job, 'progress', ev);
  })
    .then(async (report) => {
      if (job.controller.signal.aborted || job.status === 'cancelled') {
        throw new Error('Audit cancelled by user.');
      }
      const saved = await saveAuditReport(report, REPORTS_DIR, 'all', {
        accessToken: rawTokenForSave,
        retentionHours: REPORT_RETENTION_HOURS,
        maxReportBytes: MAX_REPORT_BYTES,
      });
      job.status = 'completed';
      job.reportId = report.id;
      job.expiresAt = saved.expiresAt;
      broadcast(job, 'done', {
        jobId: job.jobId,
        reportId: report.id,
        expiresAt: saved.expiresAt,
        overallScore: report.overallScore,
        overallGrade: report.overallGrade,
        isPartial: Boolean(report.isPartial),
        incompleteCategories: report.incompleteCategories || [],
        timedOutModules: report.timedOutModules || [],
      });
      logEvent('info', report.isPartial ? 'audit.completed_partial' : 'audit.completed', {
        jobId: job.jobId,
        reportId: report.id,
        durationMs: report.durationMs,
        sizeBytes: saved.sizeBytes,
        errorsCount: report.errors.length,
        timedOutModules: report.timedOutModules || [],
      });
    })
    .catch((err) => {
      const cancelled = job.status === 'cancelled' || job.controller.signal.aborted;
      const message = err instanceof Error ? err.message : String(err);
      if (cancelled) {
        job.status = 'cancelled';
        job.error = message || 'Audit cancelled by user.';
        broadcast(job, 'cancelled', { jobId: job.jobId, message: job.error });
        logEvent('info', 'audit.cancelled', { jobId: job.jobId });
      } else {
        job.status = 'failed';
        job.error = message;
        broadcast(job, 'error', { jobId: job.jobId, message });
        logEvent('warn', 'audit.failed', { jobId: job.jobId, reason: message.slice(0, 180) });
      }
    })
    .finally(() => {
      closeJobClients(job);
      activeAudits = Math.max(0, activeAudits - 1);
      scheduleJobRetention(job.jobId);
      notifyQueuePositions();
      drainQueue();
    });
}

// In-memory only map holding unhashed tokens exclusively while a job waits in queue or runs
const pendingTokens = new Map<string, string>();

// Periodically prune stale rate-limit entries
const rateCleanupTimer = setInterval(() => {
  const cutoff = Date.now() - RATE_LIMIT_WINDOW_MS;
  for (const [ip, timestamps] of rateBuckets.entries()) {
    const keep = timestamps.filter((ts) => ts > cutoff);
    if (keep.length === 0) rateBuckets.delete(ip);
    else rateBuckets.set(ip, keep);
  }
}, RATE_LIMIT_WINDOW_MS);
rateCleanupTimer.unref();

// Periodically purge expired private reports (plus once at boot)
const REPORT_CLEANUP_INTERVAL_MS = 15 * 60 * 1000;
const reportCleanupTimer = setInterval(() => {
  cleanupExpiredReports(REPORTS_DIR)
    .then((deleted) => {
      if (deleted > 0) logEvent('info', 'reports.expired_cleaned', { deleted });
    })
    .catch((err) => {
      logEvent('warn', 'reports.cleanup_failed', { reason: err instanceof Error ? err.message : String(err) });
    });
}, REPORT_CLEANUP_INTERVAL_MS);
reportCleanupTimer.unref();

const azureConfigured = () =>
  Boolean(
    process.env.AZURE_OPENAI_ENDPOINT?.trim() &&
      process.env.AZURE_OPENAI_API_KEY?.trim() &&
      process.env.AZURE_OPENAI_DEPLOYMENT?.trim()
  );

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security headers for dashboard & APIs
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none';"
  );
  next();
});

// Strict origin policy (same-origin by default unless ALLOWED_ORIGINS explicitly lists origins)
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Report-Token'],
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  })
);

app.use(express.json({ limit: '256kb' }));
app.use(express.static(PUBLIC_DIR, { dotfiles: 'ignore' }));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: !shuttingDown,
    version: SERVER_VERSION,
    capacity: {
      activeAudits,
      maxConcurrentAudits: MAX_CONCURRENT_AUDITS,
      queuedAudits: jobQueue.length,
      maxQueuedAudits: MAX_QUEUED_AUDITS,
      maxLinksPerScan: MAX_LINKS_PER_SCAN,
      defaultSmartViewports: DEFAULT_SMART_MAX_VIEWPORTS,
      maxViewportsPerScan: MAX_SMART_VIEWPORTS,
      maxScanDurationSec: Math.round(MAX_SCAN_DURATION_MS / 1000),
      stageTimeoutsSec: Object.fromEntries(
        Object.entries(STAGE_TIMEOUTS).map(([k, v]) => [k, Math.round(v / 1000)]),
      ),
      rateLimitMax: RATE_LIMIT_MAX_REQUESTS,
      rateLimitWindowSec: Math.round(RATE_LIMIT_WINDOW_MS / 1000),
    },
    privacy: {
      publicHistoryEnabled: ENABLE_PUBLIC_HISTORY,
      reportRetentionHours: REPORT_RETENTION_HOURS,
      maxReportSizeMb: Number((MAX_REPORT_BYTES / (1024 * 1024)).toFixed(1)),
    },
    security: {
      allowPrivateUrls: ALLOW_PRIVATE_URLS,
      allowedHostsConfigured: ALLOWED_HOSTS.length > 0,
    },
    options: {
      wcagVersions: SUPPORTED_WCAG_VERSIONS,
      wcagLevels: SUPPORTED_WCAG_LEVELS,
      viewportModes: SUPPORTED_VIEWPORT_MODES,
      devicePresets: DEVICE_PRESETS,
    },
    integrations: {
      azureOpenAiConfigured: azureConfigured(),
      azureDeployment: process.env.AZURE_OPENAI_DEPLOYMENT || null,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      waveConfigured: Boolean(process.env.WAVE_API_KEY?.trim()),
      browserAvailable: Boolean(detectChromeExecutable() || true),
    },
  });
});

// Audit history is non-enumerable by default (requires ENABLE_PUBLIC_HISTORY=true or ADMIN_API_TOKEN)
app.get('/api/audits', async (req: Request, res: Response) => {
  const token = extractToken(req);
  const isAdmin = Boolean(ADMIN_API_TOKEN_HASH && timingSafeTokenMatch(token, ADMIN_API_TOKEN_HASH));
  if (!ENABLE_PUBLIC_HISTORY && !isAdmin) {
    res.status(403).json({
      error: 'Audit history listing is disabled for privacy. Saved reports are accessible only with their private access token.',
    });
    return;
  }
  try {
    const list = await listSavedReports(REPORTS_DIR);
    res.json({ audits: list });
  } catch {
    res.status(500).json({ error: 'Failed to list reports.' });
  }
});

app.post('/api/audits', async (req: Request, res: Response) => {
  if (shuttingDown) {
    res.status(503).json({ error: 'Server is restarting; please try again shortly.' });
    return;
  }

  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const rate = isRateLimited(clientIp);
  if (rate.limited) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    res.status(429).json({
      error: `Rate limit reached. Please wait ${rate.retryAfterSec}s before starting another audit.`,
    });
    return;
  }

  if (activeAudits >= MAX_CONCURRENT_AUDITS && jobQueue.length >= MAX_QUEUED_AUDITS) {
    res.setHeader('Retry-After', '5');
    res.status(429).json({
      error: `Server is at capacity (${activeAudits}/${MAX_CONCURRENT_AUDITS} active, ${jobQueue.length}/${MAX_QUEUED_AUDITS} queued). Please try again shortly.`,
    });
    return;
  }

  let normalizedUrl: string;
  let validatedOptions: Pick<
    AuditOptions,
    'wcagVersion' | 'wcagLevel' | 'viewportMode' | 'viewportWidth' | 'viewportHeight' | 'viewportOrientation' | 'deviceNames'
  >;
  try {
    const body = (req.body || {}) as Partial<AuditOptions> & { url?: string };
    normalizedUrl = normalizeTargetUrl(String(body.url || ''));
    await assertSafeTargetUrl(normalizedUrl, {
      allowPrivate: ALLOW_PRIVATE_URLS,
      allowedHosts: ALLOWED_HOSTS,
    });
    const wcag = resolveWcagConfig(body.wcagVersion, body.wcagLevel);
    const viewportMode = validateViewportMode(body.viewportMode);
    let viewportWidth: number | undefined;
    let viewportHeight: number | undefined;
    let viewportOrientation: AuditOptions['viewportOrientation'];
    let deviceNames: string[] | undefined;

    if (viewportMode === 'custom') {
      const custom = validateCustomViewport(body.viewportWidth, body.viewportHeight, body.viewportOrientation);
      viewportWidth = custom.width;
      viewportHeight = custom.height;
      viewportOrientation = custom.orientation;
    } else if (viewportMode === 'device') {
      deviceNames = validateDeviceNames(body.deviceNames);
    }

    validatedOptions = {
      wcagVersion: wcag.version,
      wcagLevel: wcag.level,
      viewportMode,
      viewportWidth,
      viewportHeight,
      viewportOrientation,
      deviceNames,
    };
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }

  const body = (req.body || {}) as Partial<AuditOptions>;
  const jobId = crypto.randomBytes(12).toString('base64url');
  const accessToken = generateAccessToken();

  const options: AuditOptions = {
    url: normalizedUrl,
    skipLighthouse: body.skipLighthouse !== undefined ? Boolean(body.skipLighthouse) : true,
    skipAi: Boolean(body.skipAi),
    skipViewports: Boolean(body.skipViewports),
    skipImages: Boolean(body.skipImages),
    skipLinks: Boolean(body.skipLinks),
    skipSeo: Boolean(body.skipSeo),
    skipAxe: Boolean(body.skipAxe),
    skipWave: Boolean(body.skipWave),
    includeScreenshots: body.includeScreenshots !== false,
    maxLinks: Math.max(1, Math.min(Number(body.maxLinks) || MAX_LINKS_PER_SCAN, MAX_LINKS_PER_SCAN)),
    maxViewports: Math.max(1, Math.min(Number(body.maxViewports) || DEFAULT_SMART_MAX_VIEWPORTS, MAX_SMART_VIEWPORTS)),
    timeoutMs: Math.max(10_000, Math.min(Number(body.timeoutMs) || STAGE_TIMEOUTS.navigation, MAX_SCAN_DURATION_MS)),
    maxScanDurationMs: MAX_SCAN_DURATION_MS,
    stageTimeouts: STAGE_TIMEOUTS,
    allowPrivateUrls: ALLOW_PRIVATE_URLS,
    allowedHosts: ALLOWED_HOSTS,
    ...validatedOptions,
  };

  const job: AuditJob = {
    jobId,
    url: normalizedUrl,
    accessTokenHash: hashAccessToken(accessToken),
    options,
    controller: new AbortController(),
    status: 'queued',
    events: [],
    clients: new Set(),
    createdAt: Date.now(),
  };

  jobs.set(jobId, job);
  pendingTokens.set(jobId, accessToken);

  const shouldQueue = activeAudits >= MAX_CONCURRENT_AUDITS;
  let queuePosition = 0;
  if (shouldQueue) {
    jobQueue.push(job);
    queuePosition = jobQueue.length;
    logEvent('info', 'audit.queued', { jobId, queuePosition });
  }

  res.status(202).json({
    jobId,
    url: normalizedUrl,
    accessToken,
    status: shouldQueue ? 'queued' : 'running',
    queuePosition,
    retentionHours: REPORT_RETENTION_HOURS,
    streamUrl: `/api/jobs/${jobId}/stream`,
    cancelUrl: `/api/jobs/${jobId}/cancel`,
  });

  if (!shouldQueue) {
    startJobExecution(job);
  }
});

app.post('/api/jobs/:jobId/cancel', (req: Request, res: Response) => {
  const jobId = String(req.params.jobId);
  const job = jobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  const token = extractToken(req);
  if (!timingSafeTokenMatch(token, job.accessTokenHash)) {
    res.status(403).json({ error: 'Invalid or missing access token.' });
    return;
  }
  if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
    res.json({ jobId, status: job.status });
    return;
  }

  job.status = 'cancelled';
  job.error = 'Audit cancelled by user.';

  if (jobQueue.includes(job)) {
    const idx = jobQueue.indexOf(job);
    if (idx !== -1) jobQueue.splice(idx, 1);
    pendingTokens.delete(job.jobId);
    broadcast(job, 'cancelled', { jobId, message: job.error });
    closeJobClients(job);
    scheduleJobRetention(jobId);
    notifyQueuePositions();
    logEvent('info', 'audit.dequeued_cancelled', { jobId });
  } else {
    job.controller.abort(new Error(job.error));
    broadcast(job, 'cancelled', { jobId, message: job.error });
  }

  res.json({ jobId, status: 'cancelled' });
});

app.get('/api/jobs/:jobId/stream', (req: Request, res: Response) => {
  const jobId = String(req.params.jobId);
  const job = jobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  const token = extractToken(req);
  if (!timingSafeTokenMatch(token, job.accessTokenHash)) {
    res.status(403).json({ error: 'Invalid or missing access token.' });
    return;
  }
  if (job.clients.size >= MAX_SSE_CLIENTS_PER_JOB) {
    res.status(429).json({ error: 'Too many open stream listeners for this audit.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  if (job.status === 'queued') {
    const queuePosition = jobQueue.indexOf(job) + 1;
    safeWrite(
      res,
      `event: queued\ndata: ${JSON.stringify({ jobId, queuePosition, message: `Queued (#${queuePosition} waiting for an available scanner slot)…` })}\n\n`
    );
  }

  for (const ev of job.events) {
    if (!safeWrite(res, `event: progress\ndata: ${JSON.stringify(ev)}\n\n`)) return;
  }

  if (job.status === 'completed') {
    safeWrite(res, `event: done\ndata: ${JSON.stringify({ jobId, reportId: job.reportId, expiresAt: job.expiresAt })}\n\n`);
    res.end();
    return;
  }
  if (job.status === 'cancelled') {
    safeWrite(res, `event: cancelled\ndata: ${JSON.stringify({ jobId, message: job.error || 'Audit cancelled.' })}\n\n`);
    res.end();
    return;
  }
  if (job.status === 'failed') {
    safeWrite(res, `event: error\ndata: ${JSON.stringify({ jobId, message: job.error })}\n\n`);
    res.end();
    return;
  }

  job.clients.add(res);
  const heartbeat = setInterval(() => {
    if (!safeWrite(res, ': ping\n\n')) {
      clearInterval(heartbeat);
      job.clients.delete(res);
    }
  }, 15_000);
  heartbeat.unref();

  const cleanup = () => {
    clearInterval(heartbeat);
    job.clients.delete(res);
  };
  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('close', cleanup);
});

async function authorizeReport(req: Request, res: Response, requireOwner = false): Promise<{ id: string; role: string } | null> {
  const id = String(req.params.id);
  if (!isValidReportIdParam(id)) {
    res.status(404).json({ error: 'Report not found.' });
    return null;
  }
  const token = extractToken(req);
  const isAdmin = Boolean(ADMIN_API_TOKEN_HASH && timingSafeTokenMatch(token, ADMIN_API_TOKEN_HASH));
  if (isAdmin) return { id, role: 'admin' };

  const access = await verifyReportAccess(REPORTS_DIR, id, token, {
    allowLegacyWithoutMeta: ALLOW_LEGACY_PUBLIC_REPORTS && !requireOwner,
    requireOwner,
  });

  if (!access.ok) {
    if (access.reason === 'not_found') {
      res.status(404).json({ error: 'Report not found.' });
    } else if (access.reason === 'expired') {
      res.status(404).json({ error: 'Report has expired and was removed.' });
    } else {
      res.status(token ? 403 : 401).json({ error: 'A valid report access token is required.' });
    }
    return null;
  }

  return { id, role: access.role || 'owner' };
}

app.get('/api/audits/:id', async (req: Request, res: Response) => {
  const auth = await authorizeReport(req, res, false);
  if (!auth) return;
  const report = await loadSavedReport(REPORTS_DIR, auth.id);
  if (!report) {
    res.status(404).json({ error: 'Report not found.' });
    return;
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Report-Access-Role', auth.role);
  res.json(report);
});

app.post('/api/audits/:id/share', async (req: Request, res: Response) => {
  const auth = await authorizeReport(req, res, true);
  if (!auth) return;
  const enabled = Boolean((req.body as { enabled?: unknown })?.enabled);
  const result = await setReportSharing(REPORTS_DIR, auth.id, enabled);
  if (!result) {
    res.status(404).json({ error: 'Report not found or expired.' });
    return;
  }
  const shareUrl =
    result.shared && result.shareToken
      ? `/?report=${encodeURIComponent(auth.id)}&token=${encodeURIComponent(result.shareToken)}`
      : null;
  logEvent('info', enabled ? 'report.shared' : 'report.unshared', { reportId: auth.id });
  res.json({
    id: auth.id,
    shared: result.shared,
    shareToken: result.shareToken,
    shareUrl,
    expiresAt: result.expiresAt,
  });
});

app.delete('/api/audits/:id', async (req: Request, res: Response) => {
  const auth = await authorizeReport(req, res, true);
  if (!auth) return;
  const deleted = await deleteReportFiles(REPORTS_DIR, auth.id);
  if (!deleted) {
    res.status(404).json({ error: 'Report not found.' });
    return;
  }
  logEvent('info', 'report.deleted', { reportId: auth.id });
  res.json({ id: auth.id, deleted: true });
});

app.get('/api/audits/:id/export/json', async (req: Request, res: Response) => {
  const auth = await authorizeReport(req, res, false);
  if (!auth) return;
  const report = await loadSavedReport(REPORTS_DIR, auth.id);
  if (!report) {
    res.status(404).json({ error: 'Report not found.' });
    return;
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${auth.id}.json"`);
  res.send(renderJsonReport(report, true));
});

app.get('/api/audits/:id/export/csv', async (req: Request, res: Response) => {
  const auth = await authorizeReport(req, res, false);
  if (!auth) return;
  const report = await loadSavedReport(REPORTS_DIR, auth.id);
  if (!report) {
    res.status(404).json({ error: 'Report not found.' });
    return;
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${auth.id}.csv"`);
  res.send(renderCsvReport(report));
});

app.get('/api/audits/:id/export/html', async (req: Request, res: Response) => {
  const auth = await authorizeReport(req, res, false);
  if (!auth) return;
  const htmlPath = await loadSavedHtmlPath(REPORTS_DIR, auth.id);
  if (!htmlPath) {
    res.status(404).json({ error: 'Report not found.' });
    return;
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none';"
  );
  const download = req.query.download === '1';
  if (download) {
    res.download(htmlPath, `${auth.id}.html`, (err) => {
      if (err && !res.headersSent) {
        res.status(500).json({ error: 'Failed to download HTML report.' });
      }
    });
  } else {
    res.sendFile(htmlPath, (err) => {
      if (err && !res.headersSent) {
        res.status(500).json({ error: 'Failed to load HTML report.' });
      }
    });
  }
});

// SPA fallback
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Error handler so stack traces & filesystem paths are never leaked to public callers
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  logEvent('error', 'server.unhandled_error', { message: err.message });
  if (!res.headersSent) {
    res.status(500).json({ error: 'Unexpected server error.' });
  }
});

// Initial expired-report sweep on boot
cleanupExpiredReports(REPORTS_DIR)
  .then((deleted) => {
    if (deleted > 0) logEvent('info', 'reports.startup_expired_cleaned', { deleted });
  })
  .catch(() => {});

const server = app.listen(PORT, '0.0.0.0', () => {
  logEvent('info', 'server.started', {
    version: SERVER_VERSION,
    port: PORT,
    ssrfMode: ALLOW_PRIVATE_URLS ? 'private-allowed-dev' : 'strict-public-only',
    allowedHostsCount: ALLOWED_HOSTS.length,
    maxConcurrentAudits: MAX_CONCURRENT_AUDITS,
    maxQueuedAudits: MAX_QUEUED_AUDITS,
    maxLinksPerScan: MAX_LINKS_PER_SCAN,
    maxScanDurationSec: Math.round(MAX_SCAN_DURATION_MS / 1000),
    rateLimit: `${RATE_LIMIT_MAX_REQUESTS}/${Math.round(RATE_LIMIT_WINDOW_MS / 1000)}s`,
    reportRetentionHours: REPORT_RETENTION_HOURS,
    publicHistoryEnabled: ENABLE_PUBLIC_HISTORY,
    aiProvider: azureConfigured() ? 'azure-openai' : process.env.GEMINI_API_KEY ? 'gemini' : 'built-in',
    waveApi: Boolean(process.env.WAVE_API_KEY?.trim()),
  });
});

function gracefulShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logEvent('info', 'server.shutting_down', { signal, activeAudits, queuedAudits: jobQueue.length });
  clearInterval(rateCleanupTimer);
  clearInterval(reportCleanupTimer);

  while (jobQueue.length > 0) {
    const queued = jobQueue.shift();
    if (queued) {
      queued.status = 'cancelled';
      broadcast(queued, 'cancelled', { jobId: queued.jobId, message: 'Server shutting down.' });
      closeJobClients(queued);
    }
  }
  for (const job of jobs.values()) {
    if (job.status === 'running') {
      job.status = 'cancelled';
      job.controller.abort(new Error('Server shutting down.'));
    }
  }

  server.close(() => {
    logEvent('info', 'server.stopped');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
