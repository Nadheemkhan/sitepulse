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
  ViewportsAuditResult,
  WaveAuditResult,
} from './types.js';
import { launchAuditBrowser } from './utils/browser.js';
import { clampScore, computeWeightedOverallScore, scoreToGrade, scoreToStatus } from './utils/scoring.js';
import { assertSafeTargetUrl, normalizeTargetUrl } from './utils/url.js';
import { runAxeAudit } from './auditors/accessibility-axe.js';
import { runWaveAudit } from './auditors/accessibility-wave.js';
import { runViewportsAudit } from './auditors/viewports.js';
import { runImagesAudit, type TrackedImageResponse } from './auditors/images.js';
import { runLinksNetworkAudit } from './auditors/links-network.js';
import { runLighthouseAudit } from './auditors/lighthouse.js';
import { runSeoAudit } from './auditors/seo.js';
import { runAiRemediation } from './auditors/ai-remediation.js';

export type ProgressCallback = (event: ProgressEvent) => void;

export async function runFullAudit(
  options: AuditOptions,
  onProgress?: ProgressCallback
): Promise<AuditReport> {
  const url = normalizeTargetUrl(options.url);
  await assertSafeTargetUrl(url, {
    allowPrivate: options.allowPrivateUrls ?? false,
    allowedHosts: options.allowedHosts,
  });
  const startedAtDate = new Date();
  const startedAt = startedAtDate.toISOString();
  const id = `audit-${startedAtDate.getTime().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const timeoutMs = options.timeoutMs ?? 30000;

  const emit = (module: AuditModuleId | 'orchestrator', status: ProgressEvent['status'], message: string, progress: number) => {
    onProgress?.({
      module,
      status,
      message,
      progress: Math.max(0, Math.min(100, Math.round(progress))),
      timestamp: new Date().toISOString(),
    });
  };

  const errors: Array<{ module: string; message: string }> = [];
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

  const failedRequests: NetworkFailure[] = [];
  const consoleErrors: ConsoleErrorItem[] = [];
  const trackedImages = new Map<string, TrackedImageResponse>();

  emit('page-load', 'running', `Launching Chromium and loading ${url}…`, 5);
  const browser = await launchAuditBrowser();

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();

    page.on('response', (res) => {
      const req = res.request();
      const status = res.status();
      const resUrl = res.url();
      const resType = req.resourceType();

      if (resType === 'image') {
        const headers = res.headers();
        const cl = headers['content-length'];
        trackedImages.set(resUrl, {
          contentType: headers['content-type'] || null,
          contentLength: cl && Number.isFinite(Number(cl)) ? Number(cl) : null,
          status,
        });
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
      failedRequests.push({
        url: failUrl,
        method: req.method(),
        resourceType: req.resourceType(),
        status: null,
        statusText: 'REQUEST_FAILED',
        errorText: req.failure()?.errorText || 'Network error',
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

    let navResponse = await page.goto(url, { waitUntil: 'networkidle', timeout: timeoutMs }).catch(async () => {
      return page.goto(url, { waitUntil: 'load', timeout: timeoutMs });
    });

    await page.waitForTimeout(500);
    finalUrl = page.url();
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
      emit('page-load', 'failed', msg, 15);
      throw new Error(msg);
    }

    emit('page-load', 'completed', `Loaded "${pageTitle || finalUrl}" (HTTP ${httpStatus ?? 'OK'})`, 15);

    // 1. axe-core WCAG 2.2
    if (options.skipAxe) {
      emit('accessibility-axe', 'skipped', 'axe-core WCAG 2.2 scan skipped.', 25);
    } else {
      emit('accessibility-axe', 'running', 'Running axe-core WCAG 2.2 A/AA audit…', 18);
      try {
        axeResult = await runAxeAudit(page);
        emit(
          'accessibility-axe',
          'completed',
          `axe-core found ${axeResult.violationCount} violation rule(s) (${axeResult.totalAffectedNodes} nodes).`,
          28
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push({ module: 'accessibility-axe', message });
        emit('accessibility-axe', 'failed', `axe-core failed: ${message}`, 28);
      }
    }

    // 2. WAVE scan
    if (options.skipWave) {
      emit('accessibility-wave', 'skipped', 'WAVE scan skipped.', 38);
    } else {
      emit('accessibility-wave', 'running', 'Running WAVE accessibility inspection…', 30);
      try {
        waveResult = await runWaveAudit(page, finalUrl, options.waveApiKey);
        emit(
          'accessibility-wave',
          'completed',
          `WAVE (${waveResult.source === 'wave-api' ? 'Official API' : 'Heuristic'}): ${waveResult.summary.error} error(s), ${waveResult.summary.contrast} contrast, ${waveResult.summary.alert} alert(s).`,
          38
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push({ module: 'accessibility-wave', message });
        emit('accessibility-wave', 'failed', `WAVE failed: ${message}`, 38);
      }
    }

    // 3. Images
    if (options.skipImages) {
      emit('images', 'skipped', 'Image audit skipped.', 48);
    } else {
      emit('images', 'running', 'Analyzing image dimensions, formats, alt text, and sizes…', 40);
      try {
        imagesResult = await runImagesAudit(page, trackedImages);
        emit(
          'images',
          'completed',
          `Inspected ${imagesResult.totalImages} image(s) (${imagesResult.totalSizeFormatted}), ${imagesResult.missingAltCount} missing alt, ${imagesResult.brokenCount} broken.`,
          48
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push({ module: 'images', message });
        emit('images', 'failed', `Image audit failed: ${message}`, 48);
      }
    }

    // 4. Links & Network
    if (options.skipLinks) {
      emit('links-network', 'skipped', 'Links & network audit skipped.', 58);
    } else {
      emit('links-network', 'running', 'Checking links and failed network requests…', 50);
      try {
        linksNetworkResult = await runLinksNetworkAudit(page, finalUrl, failedRequests, consoleErrors, {
          maxLinks: options.maxLinks,
        });
        emit(
          'links-network',
          'completed',
          `Checked ${linksNetworkResult.linksChecked}/${linksNetworkResult.totalLinksFound} link(s): ${linksNetworkResult.brokenLinksCount} broken, ${linksNetworkResult.failedRequestsCount} failed request(s).`,
          58
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push({ module: 'links-network', message });
        emit('links-network', 'failed', `Links audit failed: ${message}`, 58);
      }
    }

    // 5. SEO
    if (options.skipSeo) {
      emit('seo', 'skipped', 'SEO checks skipped.', 66);
    } else {
      emit('seo', 'running', 'Running basic SEO checks…', 60);
      try {
        seoResult = await runSeoAudit(page, finalUrl);
        const passed = seoResult.checks.filter((c) => c.status === 'pass').length;
        emit('seo', 'completed', `SEO: ${passed}/${seoResult.checks.length} checks passed (score ${seoResult.score}).`, 66);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push({ module: 'seo', message });
        emit('seo', 'failed', `SEO audit failed: ${message}`, 66);
      }
    }

    await context.close();

    // 6. Multi-viewport UI checks (Desktop, Tablet, Mobile)
    if (options.skipViewports) {
      emit('viewports', 'skipped', 'Viewport testing skipped.', 78);
    } else {
      emit('viewports', 'running', 'Capturing Desktop, Tablet, and Mobile viewports…', 68);
      try {
        viewportsResult = await runViewportsAudit(browser, finalUrl, {
          includeScreenshots: options.includeScreenshots,
          timeoutMs,
        });
        const overflows = viewportsResult.viewports.filter((v) => v.hasHorizontalOverflow).length;
        emit(
          'viewports',
          'completed',
          `Tested 3 viewports (${overflows} with horizontal overflow).`,
          78
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push({ module: 'viewports', message });
        emit('viewports', 'failed', `Viewport testing failed: ${message}`, 78);
      }
    }
  } finally {
    await browser.close();
  }

  // 7. Lighthouse performance audit
  if (options.skipLighthouse) {
    emit('lighthouse', 'skipped', 'Lighthouse audit skipped.', 90);
  } else {
    emit('lighthouse', 'running', 'Running Lighthouse performance & quality audit…', 80);
    try {
      lighthouseResult = await runLighthouseAudit(finalUrl);
      emit(
        'lighthouse',
        'completed',
        `Lighthouse complete — Perf: ${lighthouseResult.scores.performance ?? '—'}, A11y: ${lighthouseResult.scores.accessibility ?? '—'}, SEO: ${lighthouseResult.scores.seo ?? '—'}.`,
        90
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push({ module: 'lighthouse', message });
      emit('lighthouse', 'failed', `Lighthouse failed: ${message}`, 90);
    }
  }

  // Compute category scores
  const accessibilityScore = (() => {
    const parts: number[] = [];
    if (axeResult) parts.push(axeResult.score);
    if (waveResult) parts.push(waveResult.score);
    if (parts.length === 0) return null;
    return clampScore(parts.reduce((a, b) => a + b, 0) / parts.length);
  })();

  const categoryScores: CategoryScore[] = [
    {
      id: 'accessibility',
      label: 'Accessibility (WCAG 2.2)',
      score: accessibilityScore,
      grade: accessibilityScore !== null ? scoreToGrade(accessibilityScore) : '—',
      status: scoreToStatus(accessibilityScore),
    },
    {
      id: 'performance',
      label: 'Performance (Lighthouse)',
      score: lighthouseResult?.scores.performance ?? null,
      grade: lighthouseResult?.scores.performance !== null && lighthouseResult?.scores.performance !== undefined
        ? scoreToGrade(lighthouseResult.scores.performance)
        : '—',
      status: scoreToStatus(lighthouseResult?.scores.performance ?? null),
    },
    {
      id: 'viewports',
      label: 'Responsive UI',
      score: viewportsResult?.score ?? null,
      grade: viewportsResult ? scoreToGrade(viewportsResult.score) : '—',
      status: scoreToStatus(viewportsResult?.score ?? null),
    },
    {
      id: 'images',
      label: 'Images & Media',
      score: imagesResult?.score ?? null,
      grade: imagesResult ? scoreToGrade(imagesResult.score) : '—',
      status: scoreToStatus(imagesResult?.score ?? null),
    },
    {
      id: 'links',
      label: 'Links & Network',
      score: linksNetworkResult?.score ?? null,
      grade: linksNetworkResult ? scoreToGrade(linksNetworkResult.score) : '—',
      status: scoreToStatus(linksNetworkResult?.score ?? null),
    },
    {
      id: 'seo',
      label: 'Basic SEO',
      score: seoResult?.score ?? null,
      grade: seoResult ? scoreToGrade(seoResult.score) : '—',
      status: scoreToStatus(seoResult?.score ?? null),
    },
  ];

  const overallScore = computeWeightedOverallScore(categoryScores);
  const overallGrade = scoreToGrade(overallScore);

  // Tally issues
  const criticalIssues =
    (axeResult?.impactCounts.critical ?? 0) +
    (imagesResult?.brokenCount ?? 0) +
    (imagesResult?.missingAltCount ?? 0) +
    (linksNetworkResult?.brokenLinksCount ?? 0) +
    (viewportsResult?.viewports.reduce(
      (s, v) => s + v.issues.filter((i) => i.severity === 'critical').length,
      0
    ) ?? 0);

  const seriousIssues =
    (axeResult?.impactCounts.serious ?? 0) +
    (waveResult?.summary.error ?? 0) +
    (linksNetworkResult?.failedRequestsCount ?? 0) +
    (viewportsResult?.viewports.reduce(
      (s, v) => s + v.issues.filter((i) => i.severity === 'serious').length,
      0
    ) ?? 0);

  const moderateIssues =
    (axeResult?.impactCounts.moderate ?? 0) +
    (waveResult?.summary.contrast ?? 0) +
    (imagesResult?.missingDimensionsCount ?? 0) +
    (imagesResult?.largeFileCount ?? 0) +
    (seoResult?.checks.filter((c) => c.status === 'fail').length ?? 0);

  const minorIssues =
    (axeResult?.impactCounts.minor ?? 0) +
    (waveResult?.summary.alert ?? 0) +
    (imagesResult?.legacyFormatCount ?? 0) +
    (seoResult?.checks.filter((c) => c.status === 'warn').length ?? 0);

  const baseReport: Omit<AuditReport, 'aiRemediation'> = {
    schemaVersion: '1.0.0',
    id,
    url,
    finalUrl,
    pageTitle: pageTitle || finalUrl,
    startedAt,
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAtDate.getTime(),
    overallScore,
    overallGrade,
    categoryScores,
    summary: {
      totalIssues: criticalIssues + seriousIssues + moderateIssues + minorIssues,
      criticalIssues,
      seriousIssues,
      moderateIssues,
      minorIssues,
      httpStatus,
    },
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

  // 8. AI-generated explanations & suggested fixes
  let aiRemediation = null;
  if (options.skipAi) {
    emit('ai-remediation', 'skipped', 'AI remediation step skipped.', 98);
  } else {
    emit('ai-remediation', 'running', 'Generating AI explanations and suggested code fixes…', 92);
    try {
      aiRemediation = await runAiRemediation(baseReport, {
        geminiApiKey: options.geminiApiKey,
        geminiModel: options.geminiModel,
      });
      emit(
        'ai-remediation',
        'completed',
        `Generated ${aiRemediation.fixes.length} prioritized fix(es) via ${aiRemediation.provider === 'gemini' ? `Gemini (${aiRemediation.model})` : 'built-in engine'}.`,
        99
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push({ module: 'ai-remediation', message });
      emit('ai-remediation', 'failed', `AI remediation failed: ${message}`, 99);
    }
  }

  const finalReport: AuditReport = {
    ...baseReport,
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAtDate.getTime(),
    aiRemediation,
  };

  emit('orchestrator', 'completed', `Audit finished in ${(finalReport.durationMs / 1000).toFixed(1)}s — Score: ${overallScore}/100 (${overallGrade})`, 100);
  return finalReport;
}
