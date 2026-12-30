import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import type {
  AuditModuleId,
  AuditOptions,
  AuditReport,
  AxeAuditResult,
  CategoryScore,
  ConsoleErrorItem,
  ImagesAuditResult,
  LighthouseAuditResult,
  LinksNetworkAuditResult,
  NetworkFailure,
  ProgressEvent,
  SeoAuditResult,
  StageTimeoutsConfig,
  ViewportsAuditResult,
  WaveAuditResult,
} from './types.js';
import { createIsolatedAuditContext, launchAuditBrowser } from './utils/browser.js';
import {
  buildScoringMetadata,
  clampScore,
  computeWeightedOverallScore,
  scoreToGrade,
  scoreToStatus,
} from './utils/scoring.js';
import { buildNormalizedFindings, summarizeFindings } from './utils/findings.js';
import { assertSafeTargetUrl, normalizeTargetUrl } from './utils/url.js';
import { CATEGORY_LABELS, REMEDIATION_LABEL } from './config/categories.js';
import { resolveWcagConfig } from './config/wcag.js';
import { runAxeAudit } from './auditors/accessibility-axe.js';
import { runWaveAudit } from './auditors/accessibility-wave.js';
import {
  DEFAULT_SMART_MAX_VIEWPORTS,
  MAX_SMART_VIEWPORTS,
  extractBreakpointsFromPage,
  runViewportsAudit,
  validateCustomViewport,
  validateDeviceNames,
  validateViewportMode,
  type DiscoveredBreakpointsResult,
} from './auditors/viewports.js';
import { runImagesAudit, type TrackedImageResponse } from './auditors/images.js';
import { runLinksNetworkAudit } from './auditors/links-network.js';
import { runLighthouseAudit } from './auditors/lighthouse.js';
import { runSeoAudit } from './auditors/seo.js';
import { runAiRemediation } from './auditors/ai-remediation.js';

export type ProgressCallback = (event: ProgressEvent) => void;

const DEFAULT_MAX_LINKS = 50;
export const DEFAULT_MAX_SCAN_DURATION_MS = 180_000;
export const DEFAULT_STAGE_TIMEOUTS: Required<StageTimeoutsConfig> = {
  navigation: 30_000,
  accessibility: 30_000,
  media: 30_000,
  links: 30_000,
  seo: 30_000,
  responsive: 60_000,
  lighthouse: 60_000,
  ai: 30_000,
};
const SITEPULSE_VERSION = '1.4.0';

class StageTimeoutError extends Error {
  stage: string;
  timeoutMs: number;
  constructor(stage: string, timeoutMs: number) {
    super(`${stage} timed out after ${Math.round(timeoutMs / 1000)}s`);
    this.name = 'StageTimeoutError';
    this.stage = stage;
    this.timeoutMs = timeoutMs;
  }
}

let cachedLighthouseVersion: string | undefined;
function getLighthouseVersion(): string | undefined {
  if (cachedLighthouseVersion !== undefined) return cachedLighthouseVersion || undefined;
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(dir, '..', 'node_modules', 'lighthouse', 'package.json'),
      path.resolve(process.cwd(), 'node_modules', 'lighthouse', 'package.json'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { version?: string };
        cachedLighthouseVersion = pkg.version || '';
        return cachedLighthouseVersion || undefined;
      }
    }
  } catch {
    // ignore missing package metadata
  }
  cachedLighthouseVersion = '';
  return undefined;
}

function clampStageTimeout(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value) || !value || value <= 0) return fallback;
  return Math.max(2_000, Math.min(Math.round(value), 120_000));
}

function resolveStageTimeouts(input?: StageTimeoutsConfig, legacyNavTimeoutMs?: number): Required<StageTimeoutsConfig> {
  return {
    navigation: clampStageTimeout(input?.navigation ?? legacyNavTimeoutMs, DEFAULT_STAGE_TIMEOUTS.navigation),
    accessibility: clampStageTimeout(input?.accessibility, DEFAULT_STAGE_TIMEOUTS.accessibility),
    media: clampStageTimeout(input?.media, DEFAULT_STAGE_TIMEOUTS.media),
    links: clampStageTimeout(input?.links, DEFAULT_STAGE_TIMEOUTS.links),
    seo: clampStageTimeout(input?.seo, DEFAULT_STAGE_TIMEOUTS.seo),
    responsive: clampStageTimeout(input?.responsive, DEFAULT_STAGE_TIMEOUTS.responsive),
    lighthouse: clampStageTimeout(input?.lighthouse, DEFAULT_STAGE_TIMEOUTS.lighthouse),
    ai: clampStageTimeout(input?.ai, DEFAULT_STAGE_TIMEOUTS.ai),
  };
}

function linkAbortSignals(external?: AbortSignal, maxDurationMs?: number) {
  const controller = new AbortController();
  let overallTimedOut = false;
  let userCancelled = false;

  const onExternalAbort = () => {
    userCancelled = true;
    controller.abort(external?.reason ?? new Error('Audit cancelled by user.'));
  };

  if (external) {
    if (external.aborted) {
      onExternalAbort();
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let timer: NodeJS.Timeout | undefined;
  if (maxDurationMs && maxDurationMs > 0) {
    timer = setTimeout(() => {
      overallTimedOut = true;
      controller.abort(new Error(`Overall audit limit (${Math.round(maxDurationMs / 1000)}s) reached.`));
    }, maxDurationMs);
  }

  const cleanup = () => {
    if (timer) clearTimeout(timer);
    if (external) external.removeEventListener('abort', onExternalAbort);
  };

  const throwIfCancelled = () => {
    if (userCancelled || external?.aborted) {
      throw new Error('Audit cancelled by user.');
    }
  };

  return {
    signal: controller.signal,
    throwIfCancelled,
    cleanup,
    isOverallTimedOut: () => overallTimedOut && !userCancelled,
    isCancelled: () => userCancelled || Boolean(external?.aborted),
  };
}

async function runWithStageTimeout<T>(
  stageLabel: string,
  timeoutMs: number,
  parentSignal: AbortSignal,
  fn: (stageSignal: AbortSignal) => Promise<T>
): Promise<T> {
  const stageController = new AbortController();
  const onParentAbort = () => {
    stageController.abort(parentSignal.reason ?? new Error('Cancelled'));
  };
  if (parentSignal.aborted) {
    onParentAbort();
  } else {
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  let timer: NodeJS.Timeout | undefined;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const err = new StageTimeoutError(stageLabel, timeoutMs);
        stageController.abort(err);
        reject(err);
      }, timeoutMs);
    });
    return await Promise.race([fn(stageController.signal), timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

async function waitForPageStabilization(
  page: { evaluate: (fn: (b: number) => Promise<void>, arg: number) => Promise<void>; waitForTimeout: (ms: number) => Promise<void> },
  maxWaitMs = 4000
): Promise<void> {
  try {
    await page.evaluate(async (budget: number) => {
      const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const waitLoad =
        document.readyState === 'complete'
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              window.addEventListener('load', () => resolve(), { once: true });
            });
      const waitFonts =
        document.fonts && document.fonts.ready ? document.fonts.ready.catch(() => {}) : Promise.resolve();
      await Promise.race([Promise.all([waitLoad, waitFonts]), delay(budget)]);
    }, maxWaitMs);
  } catch {
    // ignore transient evaluation errors while resources settle
  }
  await page.waitForTimeout(300).catch(() => {});
}

export async function runFullAudit(
  options: AuditOptions,
  onProgress?: ProgressCallback
): Promise<AuditReport> {
  const url = normalizeTargetUrl(options.url);
  await assertSafeTargetUrl(url, {
    allowPrivate: options.allowPrivateUrls ?? false,
    allowedHosts: options.allowedHosts,
  });
  // Validate WCAG & responsive options upfront so unsupported inputs fail cleanly
  const wcagConfig = resolveWcagConfig(options.wcagVersion, options.wcagLevel);
  const viewportMode = validateViewportMode(options.viewportMode);
  const validatedCustom =
    viewportMode === 'custom'
      ? validateCustomViewport(options.viewportWidth, options.viewportHeight, options.viewportOrientation)
      : undefined;
  const validatedDevices = viewportMode === 'device' ? validateDeviceNames(options.deviceNames) : undefined;

  const maxLinks = Math.max(1, Math.min(options.maxLinks ?? DEFAULT_MAX_LINKS, 200));
  const maxViewports = Math.max(1, Math.min(options.maxViewports ?? DEFAULT_SMART_MAX_VIEWPORTS, MAX_SMART_VIEWPORTS));
  const stageTimeouts = resolveStageTimeouts(options.stageTimeouts, options.timeoutMs);
  const maxScanDurationMs = Math.max(
    15_000,
    Math.min(options.maxScanDurationMs ?? DEFAULT_MAX_SCAN_DURATION_MS, 300_000)
  );
  const ssrfOpts = {
    allowPrivate: options.allowPrivateUrls ?? false,
    allowedHosts: options.allowedHosts,
  };

  const guard = linkAbortSignals(options.signal, maxScanDurationMs);

  const startedAtDate = new Date();
  const startedAtMs = startedAtDate.getTime();
  const startedAt = startedAtDate.toISOString();
  const overallDeadlineMs = startedAtMs + maxScanDurationMs;
  const id = `audit-${startedAtMs.toString(36)}-${crypto.randomBytes(3).toString('hex')}`;

  // Real stage-based progress (no fabricated percentages)
  const totalStages =
    1 + // page-load
    (options.skipAxe ? 0 : 1) +
    (options.skipWave ? 0 : 1) +
    (options.skipImages ? 0 : 1) +
    (options.skipLinks ? 0 : 1) +
    (options.skipSeo ? 0 : 1) +
    (options.skipViewports ? 0 : 1) +
    (options.skipLighthouse ? 0 : 1) +
    (options.skipAi ? 0 : 1);
  let completedStages = 0;

  const stageProgress = () =>
    totalStages > 0 ? Math.min(100, Math.round((completedStages / totalStages) * 100)) : 100;

  const emit = (
    module: AuditModuleId | 'orchestrator',
    status: ProgressEvent['status'],
    message: string,
    overridePct?: number
  ) => {
    onProgress?.({
      module,
      status,
      message,
      progress: overridePct !== undefined ? Math.max(0, Math.min(100, Math.round(overridePct))) : stageProgress(),
      completedStages,
      totalStages,
      elapsedMs: Math.max(0, Date.now() - startedAtMs),
      timestamp: new Date().toISOString(),
    });
  };

  const errors: Array<{ module: string; message: string }> = [];
  const timedOutModules: string[] = [];
  const incompleteCategories = new Set<string>();
  const categoryDurationsMs: Record<string, number> = {};
  const recordDuration = (key: string, startMs: number) => {
    categoryDurationsMs[key] = Math.max(0, Date.now() - startMs);
  };

  const markIncomplete = (
    module: AuditModuleId,
    categoryLabel: string,
    message: string,
    timedOut = false
  ) => {
    errors.push({ module, message });
    incompleteCategories.add(categoryLabel);
    if (timedOut && !timedOutModules.includes(module)) {
      timedOutModules.push(module);
    }
    emit(module, 'incomplete', message);
  };

  let finalUrl = url;
  let pageTitle = '';
  let httpStatus: number | null = null;

  let axeResult: AxeAuditResult | null = null;
  let waveResult: WaveAuditResult | null = null;
  let viewportsResult: ViewportsAuditResult | null = null;
  let imagesResult: ImagesAuditResult | null = null;
  let linksNetworkResult: LinksNetworkAuditResult | null = null;
  let lighthouseResult: LighthouseAuditResult | null = null;
  let seoResult: SeoAuditResult | null = null;
  let preDiscoveredBreakpoints: DiscoveredBreakpointsResult | undefined;

  const failedRequests: NetworkFailure[] = [];
  const consoleErrors: ConsoleErrorItem[] = [];
  const trackedImages = new Map<string, TrackedImageResponse>();
  const trackedMedia = new Map<string, TrackedImageResponse>();

  let browser: Awaited<ReturnType<typeof launchAuditBrowser>> | null = null;
  let context: Awaited<ReturnType<typeof createIsolatedAuditContext>> | null = null;

  const onAbortClose = () => {
    void context?.close().catch(() => {});
    void browser?.close().catch(() => {});
  };
  guard.signal.addEventListener('abort', onAbortClose, { once: true });

  const remainingOverallMs = () => Math.max(0, overallDeadlineMs - Date.now());
  const stageBudget = (configured: number) => Math.max(1_000, Math.min(configured, remainingOverallMs()));

  try {
    guard.throwIfCancelled();
    const pageLoadStart = Date.now();
    emit('page-load', 'running', `Launching isolated Chromium and loading ${url}…`);
    browser = await launchAuditBrowser();
    guard.throwIfCancelled();

    context = await createIsolatedAuditContext(
      browser,
      { viewport: { width: 1440, height: 900 } },
      ssrfOpts
    );
    const page = await context.newPage();

    page.on('response', (res) => {
      const req = res.request();
      const status = res.status();
      const resUrl = res.url();
      const resType = req.resourceType();

      if (resType === 'image' || resType === 'media') {
        const headers = res.headers();
        const cl = headers['content-length'];
        const entry = {
          contentType: headers['content-type'] || null,
          contentLength: cl && Number.isFinite(Number(cl)) ? Number(cl) : null,
          status,
        };
        if (resType === 'image') trackedImages.set(resUrl, entry);
        else trackedMedia.set(resUrl, entry);
      }

      if (status >= 400 && !resUrl.endsWith('/favicon.ico')) {
        failedRequests.push({
          url: resUrl,
          method: req.method(),
          resourceType: resType,
          status,
          statusText: res.statusText(),
        });
      }
    });

    page.on('requestfailed', (req) => {
      const failUrl = req.url();
      if (failUrl.endsWith('/favicon.ico')) return;
      const errorText = req.failure()?.errorText || 'Network error';
      if (req.resourceType() === 'image' && !trackedImages.has(failUrl)) {
        trackedImages.set(failUrl, {
          contentType: null,
          contentLength: null,
          status: 0,
          errorText,
        });
      }
      failedRequests.push({
        url: failUrl,
        method: req.method(),
        resourceType: req.resourceType(),
        status: null,
        statusText: 'REQUEST_FAILED',
        errorText,
      });
    });

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const loc = msg.location();
        consoleErrors.push({
          type: 'error',
          text: msg.text().slice(0, 260),
          location: loc?.url ? `${loc.url}:${loc.lineNumber ?? 0}` : undefined,
        });
      }
    });

    page.on('pageerror', (err) => {
      consoleErrors.push({
        type: 'pageerror',
        text: err.message.slice(0, 260),
      });
    });

    // Prefer domcontentloaded + bounded load/font stabilization instead of blocking networkidle
    const navResponse = await runWithStageTimeout(
      'Navigation',
      stageBudget(stageTimeouts.navigation),
      guard.signal,
      async () => {
        const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: stageTimeouts.navigation });
        await waitForPageStabilization(page, 4000);
        return res;
      }
    );
    guard.throwIfCancelled();

    finalUrl = page.url();
    await assertSafeTargetUrl(finalUrl, ssrfOpts);
    httpStatus = navResponse?.status() ?? null;
    pageTitle = await page.title().catch(() => '');

    const blockCheck = await page
      .evaluate((status: number | null) => {
        const title = (document.title || '').toLowerCase();
        const bodyText = (document.body?.innerText || '').trim();
        const bodyLower = bodyText.toLowerCase().slice(0, 4000);
        const isShortPage = bodyText.length < 3500;

        if (isShortPage && /incapsula incident id|request unsuccessful\.|powered by imperva|error 15\b/i.test(bodyLower)) {
          return { blocked: true, vendor: 'Imperva / Incapsula WAF (Error 15 / Access Denied)' };
        }
        if (isShortPage && (status === 403 || status === 503) && /cf-browser-verification|attention required.*cloudflare|just a moment\.\.\./i.test(`${title} ${bodyLower}`)) {
          return { blocked: true, vendor: 'Cloudflare security challenge' };
        }
        if (isShortPage && (status === 403 || status === 429 || status === 503) && /access denied|pardon our interruption|blocked by.*security|reference #\d+\./i.test(`${title} ${bodyLower}`)) {
          return { blocked: true, vendor: `WAF / Bot Protection (HTTP ${status})` };
        }
        if (status === 403 && isShortPage) {
          return { blocked: true, vendor: 'HTTP 403 Forbidden' };
        }
        return { blocked: false, vendor: '' };
      }, httpStatus)
      .catch(() => ({ blocked: false, vendor: '' }));

    if (blockCheck.blocked) {
      const msg = `Target site blocked automated access via ${blockCheck.vendor}. SitePulse does not bypass WAF/anti-bot protections. Test against a staging/local copy (with ALLOW_PRIVATE_URLS=true), ask the site owner to allowlist your scanner IP, or use in-browser DevTools (axe/WAVE/Lighthouse).`;
      emit('page-load', 'failed', msg);
      throw new Error(msg);
    }

    recordDuration('page-load', pageLoadStart);
    completedStages++;
    emit('page-load', 'completed', `Loaded "${pageTitle || finalUrl}" (HTTP ${httpStatus ?? 'OK'})`);

    // 1. axe-core WCAG conformance + separate best-practice checks
    if (options.skipAxe) {
      emit('accessibility-axe', 'skipped', `axe-core ${wcagConfig.label} scan skipped.`);
    } else if (guard.isOverallTimedOut() || remainingOverallMs() < 1500) {
      markIncomplete('accessibility-axe', CATEGORY_LABELS.accessibility, 'Skipped because the overall audit timeout was reached.', true);
    } else {
      guard.throwIfCancelled();
      const stageStart = Date.now();
      emit('accessibility-axe', 'running', `Running axe-core ${wcagConfig.label} audit…`);
      try {
        axeResult = await runWithStageTimeout(
          CATEGORY_LABELS.accessibility,
          stageBudget(stageTimeouts.accessibility),
          guard.signal,
          () =>
            runAxeAudit(page, {
              wcagVersion: wcagConfig.version,
              wcagLevel: wcagConfig.level,
            })
        );
        recordDuration('accessibility-axe', stageStart);
        completedStages++;
        const bpCount = axeResult.bestPracticeViolationCount ?? 0;
        emit(
          'accessibility-axe',
          'completed',
          `axe-core (${axeResult.standard}) found ${axeResult.violationCount} WCAG violation rule(s) (${axeResult.totalAffectedNodes} node(s)) and ${bpCount} separate best-practice rule(s).`
        );
      } catch (err) {
        guard.throwIfCancelled();
        recordDuration('accessibility-axe', stageStart);
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof StageTimeoutError || guard.isOverallTimedOut()) {
          markIncomplete('accessibility-axe', CATEGORY_LABELS.accessibility, message, true);
        } else {
          completedStages++;
          errors.push({ module: 'accessibility-axe', message });
          emit('accessibility-axe', 'failed', `axe-core failed: ${message}`);
        }
      }
    }

    // 2. WebAIM WAVE API (optional) or SitePulse Supplemental Accessibility Checks
    if (options.skipWave) {
      emit('accessibility-wave', 'skipped', 'Supplemental accessibility checks skipped.');
    } else if (guard.isOverallTimedOut() || remainingOverallMs() < 1500) {
      markIncomplete('accessibility-wave', CATEGORY_LABELS.accessibility, 'Skipped because the overall audit timeout was reached.', true);
    } else {
      guard.throwIfCancelled();
      const stageStart = Date.now();
      emit('accessibility-wave', 'running', 'Running supplemental accessibility checks…');
      try {
        waveResult = await runWithStageTimeout(
          'Supplemental Accessibility Checks',
          stageBudget(stageTimeouts.accessibility),
          guard.signal,
          (stageSignal) =>
            runWaveAudit(page, finalUrl, options.waveApiKey, wcagConfig.version, {
              allowPrivateUrls: options.allowPrivateUrls ?? false,
              allowedHosts: options.allowedHosts,
              signal: stageSignal,
            })
        );
        recordDuration('accessibility-wave', stageStart);
        completedStages++;
        const engineLabel =
          waveResult.label ||
          (waveResult.source === 'wave-api' ? 'WebAIM WAVE API' : 'SitePulse Supplemental Accessibility Checks');
        emit(
          'accessibility-wave',
          'completed',
          `${engineLabel}: ${waveResult.summary.error} error(s), ${waveResult.summary.contrast} contrast, ${waveResult.summary.alert} alert(s).`
        );
      } catch (err) {
        guard.throwIfCancelled();
        recordDuration('accessibility-wave', stageStart);
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof StageTimeoutError || guard.isOverallTimedOut()) {
          markIncomplete('accessibility-wave', CATEGORY_LABELS.accessibility, message, true);
        } else {
          completedStages++;
          errors.push({ module: 'accessibility-wave', message });
          emit('accessibility-wave', 'failed', `Supplemental accessibility scan failed: ${message}`);
        }
      }
    }

    // 3. Media & Asset Quality
    if (options.skipImages) {
      emit('images', 'skipped', `${CATEGORY_LABELS.images} skipped.`);
    } else if (guard.isOverallTimedOut() || remainingOverallMs() < 1500) {
      markIncomplete('images', CATEGORY_LABELS.images, 'Skipped because the overall audit timeout was reached.', true);
    } else {
      guard.throwIfCancelled();
      const stageStart = Date.now();
      emit('images', 'running', `Running ${CATEGORY_LABELS.images} (images, picture, SVG, video, audio)…`);
      try {
        imagesResult = await runWithStageTimeout(
          CATEGORY_LABELS.images,
          stageBudget(stageTimeouts.media),
          guard.signal,
          (stageSignal) =>
            runImagesAudit(
              page,
              trackedImages,
              {
                allowPrivateUrls: options.allowPrivateUrls ?? false,
                allowedHosts: options.allowedHosts,
                signal: stageSignal,
              },
              trackedMedia
            )
        );
        recordDuration('images', stageStart);
        completedStages++;
        emit(
          'images',
          'completed',
          `${CATEGORY_LABELS.images}: ${imagesResult.totalImages} image(s), ${imagesResult.videoCount ?? 0} video(s), ${imagesResult.audioCount ?? 0} audio (${imagesResult.brokenCount} confirmed broken, ${imagesResult.lazyNotTriggeredCount ?? 0} lazy untriggered).`
        );
      } catch (err) {
        guard.throwIfCancelled();
        recordDuration('images', stageStart);
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof StageTimeoutError || guard.isOverallTimedOut()) {
          markIncomplete('images', CATEGORY_LABELS.images, message, true);
        } else {
          completedStages++;
          errors.push({ module: 'images', message });
          emit('images', 'failed', `${CATEGORY_LABELS.images} failed: ${message}`);
        }
      }
    }

    // 4. Link Integrity & Network Health
    if (options.skipLinks) {
      emit('links-network', 'skipped', `${CATEGORY_LABELS.links} skipped.`);
    } else if (guard.isOverallTimedOut() || remainingOverallMs() < 1500) {
      markIncomplete('links-network', CATEGORY_LABELS.links, 'Skipped because the overall audit timeout was reached.', true);
    } else {
      guard.throwIfCancelled();
      const stageStart = Date.now();
      emit('links-network', 'running', `Running ${CATEGORY_LABELS.links}…`);
      try {
        linksNetworkResult = await runWithStageTimeout(
          CATEGORY_LABELS.links,
          stageBudget(stageTimeouts.links),
          guard.signal,
          (stageSignal) =>
            runLinksNetworkAudit(page, finalUrl, failedRequests, consoleErrors, {
              maxLinks,
              allowPrivateUrls: options.allowPrivateUrls ?? false,
              allowedHosts: options.allowedHosts,
              signal: stageSignal,
            })
        );
        recordDuration('links-network', stageStart);
        completedStages++;
        emit(
          'links-network',
          'completed',
          `${CATEGORY_LABELS.links}: checked ${linksNetworkResult.linksChecked}/${linksNetworkResult.totalLinksFound} link(s) — ${linksNetworkResult.brokenLinksCount} confirmed broken, ${linksNetworkResult.accessRestrictedLinksCount ?? 0} restricted, ${linksNetworkResult.timedOutLinksCount ?? 0} timed out.`
        );
      } catch (err) {
        guard.throwIfCancelled();
        recordDuration('links-network', stageStart);
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof StageTimeoutError || guard.isOverallTimedOut()) {
          markIncomplete('links-network', CATEGORY_LABELS.links, message, true);
        } else {
          completedStages++;
          errors.push({ module: 'links-network', message });
          emit('links-network', 'failed', `${CATEGORY_LABELS.links} failed: ${message}`);
        }
      }
    }

    // 5. SEO Essentials
    if (options.skipSeo) {
      emit('seo', 'skipped', `${CATEGORY_LABELS.seo} skipped.`);
    } else if (guard.isOverallTimedOut() || remainingOverallMs() < 1500) {
      markIncomplete('seo', CATEGORY_LABELS.seo, 'Skipped because the overall audit timeout was reached.', true);
    } else {
      guard.throwIfCancelled();
      const stageStart = Date.now();
      emit('seo', 'running', `Running ${CATEGORY_LABELS.seo}…`);
      try {
        seoResult = await runWithStageTimeout(
          CATEGORY_LABELS.seo,
          stageBudget(stageTimeouts.seo),
          guard.signal,
          (stageSignal) =>
            runSeoAudit(page, finalUrl, {
              allowPrivateUrls: options.allowPrivateUrls ?? false,
              allowedHosts: options.allowedHosts,
              signal: stageSignal,
            })
        );
        recordDuration('seo', stageStart);
        completedStages++;
        const passed = seoResult.checks.filter((c) => c.status === 'pass').length;
        emit('seo', 'completed', `${CATEGORY_LABELS.seo}: ${passed}/${seoResult.checks.length} checks passed (score ${seoResult.score ?? 'N/A'}).`);
      } catch (err) {
        guard.throwIfCancelled();
        recordDuration('seo', stageStart);
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof StageTimeoutError || guard.isOverallTimedOut()) {
          markIncomplete('seo', CATEGORY_LABELS.seo, message, true);
        } else {
          completedStages++;
          errors.push({ module: 'seo', message });
          emit('seo', 'failed', `${CATEGORY_LABELS.seo} failed: ${message}`);
        }
      }
    }

    // Reuse the already-loaded page to extract CSS media-query breakpoints for Smart Scan (avoids extra navigation)
    if (!options.skipViewports && viewportMode === 'smart' && !guard.isOverallTimedOut()) {
      guard.throwIfCancelled();
      try {
        preDiscoveredBreakpoints = await extractBreakpointsFromPage(page);
      } catch {
        // Fallback to discovery inside runViewportsAudit if stylesheet inspection fails
      }
    }

    await context.close().catch(() => {});
    context = null;

    // 6. Adaptive Responsive & Visual Quality checks (Smart Scan / Device Simulation / Custom Viewport)
    if (options.skipViewports) {
      emit('viewports', 'skipped', `${CATEGORY_LABELS.viewports} skipped.`);
    } else if (guard.isOverallTimedOut() || remainingOverallMs() < 2500) {
      markIncomplete('viewports', CATEGORY_LABELS.viewports, 'Skipped because the overall audit timeout was reached.', true);
    } else {
      guard.throwIfCancelled();
      const stageStart = Date.now();
      const modeLabel =
        viewportMode === 'device'
          ? 'Device Simulation'
          : viewportMode === 'custom'
            ? `Custom Viewport (${validatedCustom?.width}×${validatedCustom?.height} ${validatedCustom?.orientation})`
            : `Smart Scan (${maxViewports} width max)`;
      emit('viewports', 'running', `Running ${CATEGORY_LABELS.viewports} — ${modeLabel}…`);
      const responsiveBudget = stageBudget(stageTimeouts.responsive);
      const stageDeadlineMs = Date.now() + responsiveBudget;
      try {
        viewportsResult = await runViewportsAudit(browser, finalUrl, {
          includeScreenshots: options.includeScreenshots,
          timeoutMs: Math.min(stageTimeouts.navigation, 20_000),
          stageDeadlineMs,
          mode: viewportMode,
          viewportWidth: validatedCustom?.width,
          viewportHeight: validatedCustom?.height,
          viewportOrientation: validatedCustom?.orientation,
          deviceNames: validatedDevices,
          maxViewports,
          preDiscoveredBreakpoints,
          allowPrivateUrls: options.allowPrivateUrls ?? false,
          allowedHosts: options.allowedHosts,
          signal: options.signal,
        });
        recordDuration('viewports', stageStart);
        if (viewportsResult.error) {
          markIncomplete('viewports', CATEGORY_LABELS.viewports, viewportsResult.error, true);
        } else {
          completedStages++;
          const overflows = viewportsResult.viewports.filter((v) => v.hasHorizontalOverflow).length;
          const bpCount = viewportsResult.discoveredBreakpoints?.length ?? 0;
          const extra = viewportMode === 'smart' ? `, ${bpCount} CSS breakpoint(s) discovered` : '';
          const partialNote = viewportsResult.failedViewports?.length
            ? ` (${viewportsResult.failedViewports.length} viewport(s) failed)`
            : '';
          emit(
            'viewports',
            'completed',
            `Tested ${viewportsResult.viewports.length} viewport(s) via ${modeLabel} (${overflows} with horizontal overflow${extra})${partialNote}.`
          );
        }
      } catch (err) {
        guard.throwIfCancelled();
        recordDuration('viewports', stageStart);
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof StageTimeoutError || guard.isOverallTimedOut()) {
          markIncomplete('viewports', CATEGORY_LABELS.viewports, message, true);
        } else {
          completedStages++;
          errors.push({ module: 'viewports', message });
          emit('viewports', 'failed', `${CATEGORY_LABELS.viewports} failed: ${message}`);
        }
      }
    }
  } finally {
    guard.signal.removeEventListener('abort', onAbortClose);
    if (context) {
      await context.close().catch(() => {});
      context = null;
    }
    if (browser) {
      await browser.close().catch(() => {});
      browser = null;
    }
  }

  try {
    // 7. Performance & Core Web Vitals (Lighthouse)
    if (options.skipLighthouse) {
      emit('lighthouse', 'skipped', `${CATEGORY_LABELS.performance} skipped.`);
    } else if (guard.isOverallTimedOut() || remainingOverallMs() < 5000) {
      markIncomplete('lighthouse', CATEGORY_LABELS.performance, 'Skipped because the overall audit timeout was reached.', true);
    } else {
      guard.throwIfCancelled();
      const stageStart = Date.now();
      emit('lighthouse', 'running', `Running ${CATEGORY_LABELS.performance} (Lighthouse)…`);
      try {
        lighthouseResult = await runWithStageTimeout(
          CATEGORY_LABELS.performance,
          stageBudget(stageTimeouts.lighthouse),
          guard.signal,
          (stageSignal) =>
            runLighthouseAudit(finalUrl, {
              allowPrivateUrls: options.allowPrivateUrls ?? false,
              allowedHosts: options.allowedHosts,
              timeoutMs: stageBudget(stageTimeouts.lighthouse),
              signal: stageSignal,
            })
        );
        recordDuration('lighthouse', stageStart);
        completedStages++;
        emit(
          'lighthouse',
          'completed',
          `${CATEGORY_LABELS.performance} complete — Perf: ${lighthouseResult.scores.performance ?? 'N/A'}, A11y: ${lighthouseResult.scores.accessibility ?? 'N/A'}, SEO: ${lighthouseResult.scores.seo ?? 'N/A'}.`
        );
      } catch (err) {
        guard.throwIfCancelled();
        recordDuration('lighthouse', stageStart);
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof StageTimeoutError || guard.isOverallTimedOut()) {
          markIncomplete('lighthouse', CATEGORY_LABELS.performance, message, true);
        } else {
          completedStages++;
          errors.push({ module: 'lighthouse', message });
          emit('lighthouse', 'failed', `${CATEGORY_LABELS.performance} failed: ${message}`);
        }
      }
    }

    // Compute category scores (null => N/A / excluded from overall denominator; never fabricated!)
    const accessibilityScore = (() => {
      const parts: number[] = [];
      if (axeResult) parts.push(axeResult.score);
      if (waveResult) parts.push(waveResult.score);
      if (parts.length === 0) return null;
      return clampScore(parts.reduce((a, b) => a + b, 0) / parts.length);
    })();

    const missingReason = (skipped: boolean | undefined): 'skipped' | 'unavailable' =>
      skipped ? 'skipped' : 'unavailable';

    const categoryScores: CategoryScore[] = [
      {
        id: 'accessibility',
        label: CATEGORY_LABELS.accessibility,
        score: accessibilityScore,
        grade: scoreToGrade(accessibilityScore),
        status: scoreToStatus(accessibilityScore, missingReason(options.skipAxe && options.skipWave)),
      },
      {
        id: 'viewports',
        label: CATEGORY_LABELS.viewports,
        score: viewportsResult?.score ?? null,
        grade: scoreToGrade(viewportsResult?.score ?? null),
        status: scoreToStatus(viewportsResult?.score ?? null, missingReason(options.skipViewports)),
      },
      {
        id: 'images',
        label: CATEGORY_LABELS.images,
        score: imagesResult?.score ?? null,
        grade: scoreToGrade(imagesResult?.score ?? null),
        status: scoreToStatus(imagesResult?.score ?? null, missingReason(options.skipImages)),
      },
      {
        id: 'links',
        label: CATEGORY_LABELS.links,
        score: linksNetworkResult?.score ?? null,
        grade: scoreToGrade(linksNetworkResult?.score ?? null),
        status: scoreToStatus(linksNetworkResult?.score ?? null, missingReason(options.skipLinks)),
      },
      {
        id: 'seo',
        label: CATEGORY_LABELS.seo,
        score: seoResult?.score ?? null,
        grade: scoreToGrade(seoResult?.score ?? null),
        status: scoreToStatus(seoResult?.score ?? null, missingReason(options.skipSeo)),
      },
      {
        id: 'performance',
        label: CATEGORY_LABELS.performance,
        score: lighthouseResult?.scores.performance ?? null,
        grade: scoreToGrade(lighthouseResult?.scores.performance ?? null),
        status: scoreToStatus(lighthouseResult?.scores.performance ?? null, missingReason(options.skipLighthouse)),
      },
    ];

    const overallScore = computeWeightedOverallScore(categoryScores);
    const overallGrade = scoreToGrade(overallScore);
    const scoringMethodology = buildScoringMetadata(categoryScores);

    // Build deduplicated normalized findings (rule-level counts kept strictly separate from affected DOM node counts)
    const findings = buildNormalizedFindings({
      axe: axeResult,
      wave: waveResult,
      viewports: viewportsResult,
      images: imagesResult,
      linksNetwork: linksNetworkResult,
      lighthouse: lighthouseResult,
      seo: seoResult,
    });
    const findingsSummary = summarizeFindings(findings);

    const criticalIssues = findingsSummary.bySeverity.Critical;
    const seriousIssues = findingsSummary.bySeverity.Serious;
    const moderateIssues = findingsSummary.bySeverity.Moderate;
    const minorIssues = findingsSummary.bySeverity.Minor;

    const engineVersions: AuditReport['engineVersions'] = {
      sitepulse: SITEPULSE_VERSION,
      node: process.version,
      axeCore: axeResult?.axeVersion,
      lighthouse: lighthouseResult ? getLighthouseVersion() : undefined,
      wave:
        waveResult?.label ||
        (waveResult?.source === 'wave-api'
          ? 'WebAIM WAVE API'
          : waveResult
            ? 'SitePulse Supplemental Accessibility Checks'
            : undefined),
    };

    const isPartial = incompleteCategories.size > 0 || timedOutModules.length > 0;
    const incompleteList = Array.from(incompleteCategories);

    const baseReport: Omit<AuditReport, 'aiRemediation'> = {
      schemaVersion: '1.4.0',
      id,
      url,
      finalUrl,
      pageTitle: pageTitle || finalUrl,
      startedAt,
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAtMs,
      overallScore,
      overallGrade,
      categoryScores,
      scoringMethodology,
      categoryDurationsMs,
      engineVersions,
      scanConfig: {
        wcagVersion: wcagConfig.version,
        wcagLevel: wcagConfig.level,
        viewportMode,
        maxLinks,
        maxViewports,
      },
      isPartial: isPartial || undefined,
      incompleteCategories: incompleteList.length > 0 ? incompleteList : undefined,
      timedOutModules: timedOutModules.length > 0 ? timedOutModules : undefined,
      summary: {
        totalIssues: findingsSummary.totalFindings,
        criticalIssues,
        seriousIssues,
        moderateIssues,
        minorIssues,
        confirmedIssues: findingsSummary.byStatus.Confirmed,
        potentialIssues: findingsSummary.byStatus.Potential,
        needsReviewIssues: findingsSummary.byStatus['Needs Review'],
        unverifiedIssues: findingsSummary.byStatus.Unverified,
        affectedNodesTotal: findingsSummary.totalAffectedNodes,
        httpStatus,
      },
      findings,
      findingsSummary,
      accessibility: {
        axe: axeResult,
        wave: waveResult,
      },
      viewports: viewportsResult,
      images: imagesResult,
      linksNetwork: linksNetworkResult,
      lighthouse: lighthouseResult,
      seo: seoResult,
      errors,
    };

    // 8. Smart Remediation (run even for partial results so completed findings stay actionable)
    let aiRemediation = null;
    if (options.skipAi) {
      emit('ai-remediation', 'skipped', `${REMEDIATION_LABEL} skipped.`);
    } else {
      guard.throwIfCancelled();
      const stageStart = Date.now();
      emit('ai-remediation', 'running', `Generating ${REMEDIATION_LABEL} recommendations…`);
      try {
        aiRemediation = await runWithStageTimeout(
          REMEDIATION_LABEL,
          Math.max(5_000, stageTimeouts.ai),
          guard.isOverallTimedOut() ? new AbortController().signal : (options.signal ?? new AbortController().signal), // don't abort fast rule-based fallback if overall clock just expired
          () =>
            runAiRemediation(baseReport, {
              geminiApiKey: guard.isOverallTimedOut() ? '' : options.geminiApiKey,
              geminiModel: options.geminiModel,
            })
        );
        recordDuration('ai-remediation', stageStart);
        completedStages++;
        emit(
          'ai-remediation',
          'completed',
          `${REMEDIATION_LABEL}: ${aiRemediation.fixes.length} item(s) via ${aiRemediation.provider === 'azure-openai' ? `Azure OpenAI (${aiRemediation.model})` : aiRemediation.provider === 'gemini' ? `Gemini (${aiRemediation.model})` : 'Rule-Based Engine'}.`
        );
      } catch (err) {
        guard.throwIfCancelled();
        recordDuration('ai-remediation', stageStart);
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof StageTimeoutError) {
          markIncomplete('ai-remediation', REMEDIATION_LABEL, message, true);
        } else {
          completedStages++;
          errors.push({ module: 'ai-remediation', message });
          emit('ai-remediation', 'failed', `${REMEDIATION_LABEL} failed: ${message}`);
        }
      }
    }

    const finalIsPartial = incompleteCategories.size > 0 || timedOutModules.length > 0;
    const finalReport: AuditReport = {
      ...baseReport,
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAtMs,
      categoryDurationsMs: { ...categoryDurationsMs },
      isPartial: finalIsPartial || undefined,
      incompleteCategories: incompleteCategories.size > 0 ? Array.from(incompleteCategories) : undefined,
      timedOutModules: timedOutModules.length > 0 ? [...timedOutModules] : undefined,
      aiRemediation,
    };

    const scoreLabel = overallScore === null ? 'N/A' : `${overallScore}/100 (${overallGrade})`;
    emit(
      'orchestrator',
      finalIsPartial ? 'incomplete' : 'completed',
      finalIsPartial
        ? `Partial audit finished in ${(finalReport.durationMs / 1000).toFixed(1)}s — ${incompleteCategories.size} incomplete category(s). Score (completed checks only): ${scoreLabel}`
        : `Audit finished in ${(finalReport.durationMs / 1000).toFixed(1)}s — SitePulse Quality Score: ${scoreLabel}`,
      finalIsPartial ? stageProgress() : 100
    );
    return finalReport;
  } finally {
    guard.cleanup();
  }
}
