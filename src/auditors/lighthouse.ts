import lighthouse from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';
import type { LighthouseAuditResult, LighthouseMetric, LighthouseOpportunity } from '../types.js';
import { detectChromeExecutable } from '../utils/browser.js';
import { clampScore } from '../utils/scoring.js';
import { truncateText } from '../utils/url.js';

const CORE_METRIC_IDS = [
  'first-contentful-paint',
  'largest-contentful-paint',
  'cumulative-layout-shift',
  'total-blocking-time',
  'speed-index',
  'interactive',
  'server-response-time',
];

function toHundred(score: number | null | undefined): number | null {
  if (score === null || score === undefined || !Number.isFinite(score)) return null;
  return Math.round(score * 100);
}

export async function runLighthouseAudit(url: string): Promise<LighthouseAuditResult> {
  const chromePath = detectChromeExecutable();
  const launched = await chromeLauncher.launch({
    chromePath,
    chromeFlags: [
      '--headless=new',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--ignore-certificate-errors',
    ],
  });

  try {
    const runnerResult = await lighthouse(url, {
      port: launched.port,
      output: 'json',
      logLevel: 'error',
      onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
      formFactor: 'desktop',
      screenEmulation: {
        mobile: false,
        width: 1350,
        height: 940,
        deviceScaleFactor: 1,
        disabled: false,
      },
      throttlingMethod: 'provided',
    });

    if (!runnerResult || !runnerResult.lhr) {
      throw new Error('Lighthouse returned an empty report.');
    }

    const lhr = runnerResult.lhr;
    const scores = {
      performance: toHundred(lhr.categories.performance?.score),
      accessibility: toHundred(lhr.categories.accessibility?.score),
      bestPractices: toHundred(lhr.categories['best-practices']?.score),
      seo: toHundred(lhr.categories.seo?.score),
    };

    const metrics: LighthouseMetric[] = CORE_METRIC_IDS.map((id) => {
      const audit = lhr.audits[id];
      if (!audit) return null;
      return {
        id,
        title: audit.title,
        displayValue: audit.displayValue || (audit.numericValue !== undefined ? String(Math.round(audit.numericValue)) : '—'),
        numericValue: typeof audit.numericValue === 'number' ? Math.round(audit.numericValue * 1000) / 1000 : null,
        score: toHundred(audit.score),
      };
    }).filter((m): m is LighthouseMetric => m !== null);

    const opportunities: LighthouseOpportunity[] = [];
    const diagnostics: LighthouseAuditResult['diagnostics'] = [];

    for (const [id, audit] of Object.entries(lhr.audits)) {
      if (!audit || audit.scoreDisplayMode === 'notApplicable' || audit.scoreDisplayMode === 'manual') continue;
      const details = audit.details as { type?: string; overallSavingsMs?: number; overallSavingsBytes?: number } | undefined;

      if (details?.type === 'opportunity' && (audit.score === null || audit.score < 0.9)) {
        opportunities.push({
          id,
          title: audit.title,
          description: truncateText((audit.description || '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'), 220),
          displayValue: audit.displayValue,
          savingsMs: typeof details.overallSavingsMs === 'number' ? Math.round(details.overallSavingsMs) : undefined,
          savingsBytes: typeof details.overallSavingsBytes === 'number' ? Math.round(details.overallSavingsBytes) : undefined,
          score: toHundred(audit.score),
        });
      } else if (
        audit.score !== null &&
        audit.score < 0.9 &&
        !CORE_METRIC_IDS.includes(id) &&
        audit.scoreDisplayMode !== 'informative' &&
        (lhr.categories.performance?.auditRefs || []).some((ref) => ref.id === id)
      ) {
        diagnostics.push({
          id,
          title: audit.title,
          displayValue: audit.displayValue,
          score: toHundred(audit.score),
        });
      }
    }

    opportunities.sort((a, b) => (b.savingsMs || 0) - (a.savingsMs || 0) || (b.savingsBytes || 0) - (a.savingsBytes || 0));

    return {
      scores,
      metrics,
      opportunities: opportunities.slice(0, 12),
      diagnostics: diagnostics.slice(0, 12),
      score: clampScore(scores.performance ?? 0),
    };
  } finally {
    await launched.kill();
  }
}
