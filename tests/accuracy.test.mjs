import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { classifyImageStatus, computeImagesScore } from '../dist/auditors/images.js';
import { classifyLinkStatus, computeLinksScore, checkSingleLink } from '../dist/auditors/links-network.js';
import {
  buildNormalizedFindings,
  deduplicateFindings,
  summarizeFindings,
} from '../dist/utils/findings.js';
import {
  buildScoringMetadata,
  computeWeightedOverallScore,
  scoreToGrade,
  SCORING_DISCLAIMER,
} from '../dist/utils/scoring.js';
import { renderHtmlReport } from '../dist/reporters/html-reporter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// 1. IMAGE CLASSIFICATION TESTS
// ---------------------------------------------------------------------------

test('image: valid loaded image with HTTP 200 and naturalWidth > 0', () => {
  const res = classifyImageStatus({
    hasSrc: true,
    complete: true,
    naturalWidth: 800,
    httpStatus: 200,
    isLazy: false,
    isBelowFold: false,
    inViewport: true,
  });
  assert.equal(res.status, 'Loaded');
  assert.match(res.evidence, /HTTP 200/);
});

test('image: confirmed broken image on HTTP 404 and HTTP 410', () => {
  const r404 = classifyImageStatus({
    hasSrc: true,
    complete: true,
    naturalWidth: 0,
    httpStatus: 404,
    isLazy: false,
    isBelowFold: false,
    inViewport: true,
  });
  assert.equal(r404.status, 'Confirmed Broken');
  assert.match(r404.evidence, /404/);

  const r410 = classifyImageStatus({
    hasSrc: true,
    complete: true,
    naturalWidth: 0,
    httpStatus: 410,
    isLazy: false,
    isBelowFold: false,
    inViewport: true,
  });
  assert.equal(r410.status, 'Confirmed Broken');
  assert.match(r410.evidence, /410/);
});

test('image: HTTP 200 response failing decode (naturalWidth=0) is Confirmed Broken', () => {
  const res = classifyImageStatus({
    hasSrc: true,
    complete: true,
    naturalWidth: 0,
    httpStatus: 200,
    isLazy: false,
    isBelowFold: false,
    inViewport: true,
  });
  assert.equal(res.status, 'Confirmed Broken');
  assert.match(res.evidence, /failed to decode/i);
});

test('image: lazy-loaded below-fold image never requested is Lazy Loading Not Triggered', () => {
  const nativeLazy = classifyImageStatus({
    hasSrc: true,
    complete: true,
    naturalWidth: 0,
    httpStatus: null,
    isLazy: true,
    isBelowFold: true,
    inViewport: false,
  });
  assert.equal(nativeLazy.status, 'Lazy Loading Not Triggered');

  const dataSrcLazy = classifyImageStatus({
    hasSrc: true,
    complete: true,
    naturalWidth: 0,
    httpStatus: null,
    isLazy: true,
    isBelowFold: true,
    inViewport: false,
    hasDataSrcPlaceholder: true,
  });
  assert.equal(dataSrcLazy.status, 'Lazy Loading Not Triggered');
});

test('image: incomplete image is Pending, not Confirmed Broken', () => {
  const res = classifyImageStatus({
    hasSrc: true,
    complete: false,
    naturalWidth: 0,
    httpStatus: null,
    isLazy: false,
    isBelowFold: false,
    inViewport: true,
  });
  assert.equal(res.status, 'Pending');
});

test('image: HTTP 403/401/429 image is Access Blocked, not Confirmed Broken', () => {
  for (const status of [401, 403, 429]) {
    const res = classifyImageStatus({
      hasSrc: true,
      complete: true,
      naturalWidth: 0,
      httpStatus: status,
      isLazy: false,
      isBelowFold: false,
      inViewport: true,
    });
    assert.equal(res.status, 'Access Blocked');
    assert.match(res.evidence, new RegExp(String(status)));
  }
});

test('image: timeout and 5xx are Unverified, not Confirmed Broken', () => {
  const timedOut = classifyImageStatus({
    hasSrc: true,
    complete: true,
    naturalWidth: 0,
    httpStatus: null,
    networkError: 'net::ERR_TIMED_OUT',
    isLazy: false,
    isBelowFold: false,
    inViewport: true,
  });
  assert.equal(timedOut.status, 'Unverified');

  const serverErr = classifyImageStatus({
    hasSrc: true,
    complete: true,
    naturalWidth: 0,
    httpStatus: 503,
    isLazy: false,
    isBelowFold: false,
    inViewport: true,
  });
  assert.equal(serverErr.status, 'Unverified');
});

// ---------------------------------------------------------------------------
// 2. LINK CLASSIFICATION & HTTP INTEGRATION TESTS
// ---------------------------------------------------------------------------

test('link classification: 200, 301, 404, 410, 403, 429, 503, timeout, network error, fragment', () => {
  assert.equal(classifyLinkStatus({ status: 200, redirected: false }).classification, 'Working');
  assert.equal(classifyLinkStatus({ status: 301, redirected: true }).classification, 'Redirected');
  assert.equal(classifyLinkStatus({ status: 404, redirected: false }).classification, 'Confirmed Broken');
  assert.equal(classifyLinkStatus({ status: 410, redirected: false }).classification, 'Confirmed Broken');
  assert.equal(classifyLinkStatus({ status: 403, redirected: false }).classification, 'Access Restricted');
  assert.equal(classifyLinkStatus({ status: 429, redirected: false }).classification, 'Rate Limited');
  assert.equal(classifyLinkStatus({ status: 503, redirected: false }).classification, 'Unverified');
  assert.equal(
    classifyLinkStatus({ status: null, redirected: false, errorName: 'AbortError', errorMessage: 'Request timed out' }).classification,
    'Timed Out'
  );
  assert.equal(
    classifyLinkStatus({ status: null, redirected: false, errorMessage: 'getaddrinfo ENOTFOUND nope.invalid' }).classification,
    'Network Error'
  );
  assert.equal(
    classifyLinkStatus({ status: null, redirected: false, fragmentId: 'hero', fragmentValid: true }).classification,
    'Working'
  );
  assert.equal(
    classifyLinkStatus({ status: null, redirected: false, fragmentId: 'missing', fragmentValid: false }).classification,
    'Confirmed Broken'
  );
});

test('checkSingleLink: real HTTP 404, 403, 429, 301 redirect, HEAD->GET fallback, timeout, SSRF skip', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200);
      res.end('ok');
    } else if (req.url === '/not-found') {
      res.writeHead(404);
      res.end('missing');
    } else if (req.url === '/forbidden') {
      res.writeHead(403);
      res.end('blocked');
    } else if (req.url === '/rate-limited') {
      res.writeHead(429);
      res.end('too many requests');
    } else if (req.url === '/redirect') {
      res.writeHead(301, { Location: '/ok' });
      res.end();
    } else if (req.url === '/head-rejected') {
      if (req.method === 'HEAD') {
        res.writeHead(405);
        res.end();
      } else {
        res.writeHead(200);
        res.end('ok via GET');
      }
    } else if (req.url === '/slow') {
      setTimeout(() => {
        res.writeHead(200);
        res.end('too slow');
      }, 600);
    } else {
      res.writeHead(500);
      res.end('err');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const r404 = await checkSingleLink({ url: `${base}/not-found`, text: 'Missing' }, base, { allowPrivateUrls: true });
    assert.equal(r404.classification, 'Confirmed Broken');
    assert.equal(r404.status, 404);

    const r403 = await checkSingleLink({ url: `${base}/forbidden`, text: 'Restricted' }, base, { allowPrivateUrls: true });
    assert.equal(r403.classification, 'Access Restricted');
    assert.equal(r403.status, 403);

    const r429 = await checkSingleLink({ url: `${base}/rate-limited`, text: 'Limited' }, base, { allowPrivateUrls: true });
    assert.equal(r429.classification, 'Rate Limited');

    const rRedir = await checkSingleLink({ url: `${base}/redirect`, text: 'Moved' }, base, { allowPrivateUrls: true });
    assert.equal(rRedir.classification, 'Redirected');
    assert.equal(rRedir.redirected, true);
    assert.equal(rRedir.finalUrl, `${base}/ok`);
    assert.equal(rRedir.status, 301);

    const rFallback = await checkSingleLink({ url: `${base}/head-rejected`, text: 'GetFallback' }, base, { allowPrivateUrls: true });
    assert.equal(rFallback.classification, 'Working');
    assert.equal(rFallback.status, 200);

    const rTimeout = await checkSingleLink({ url: `${base}/slow`, text: 'Slow' }, base, {
      allowPrivateUrls: true,
      timeoutMs: 120,
      maxRetries: 0,
    });
    assert.equal(rTimeout.classification, 'Timed Out');
    assert.equal(rTimeout.status, null);

    // SSRF guard skips private URL when allowPrivateUrls is false
    const rSkipped = await checkSingleLink({ url: `${base}/ok`, text: 'Private' }, 'https://example.com', {
      allowPrivateUrls: false,
    });
    assert.equal(rSkipped.classification, 'Skipped');
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------------------
// 3. NORMALIZED FINDINGS & DEDUPLICATION TESTS
// ---------------------------------------------------------------------------

test('findings: deduplicates overlapping rules across engines without summing node counts', () => {
  const deduped = deduplicateFindings([
    {
      id: '1',
      category: 'accessibility',
      ruleId: 'image-alt',
      source: 'axe-core',
      severity: 'Critical',
      status: 'Confirmed',
      confidence: 'High',
      title: 'Images must have alternate text',
      description: 'axe description',
      selector: 'img.hero',
      evidence: '2 affected node(s)',
      recommendation: 'Add alt text',
      requiresManualReview: true,
      affectedNodesCount: 2,
    },
    {
      id: '2',
      category: 'accessibility',
      ruleId: 'alt_missing',
      source: 'WAVE (Heuristic)',
      severity: 'Serious',
      status: 'Potential',
      confidence: 'Medium',
      title: 'Missing alternative text on images',
      description: 'wave description',
      evidence: '2 occurrence(s)',
      recommendation: 'Add alt text',
      requiresManualReview: true,
      affectedNodesCount: 2,
    },
    {
      id: '3',
      category: 'images',
      ruleId: 'missing-alt',
      source: 'Image Auditor',
      severity: 'Critical',
      status: 'Confirmed',
      confidence: 'High',
      title: 'Missing alt attribute',
      description: 'image auditor description',
      selector: 'https://example.com/hero.png',
      recommendation: 'Add alt text',
      requiresManualReview: true,
      affectedNodesCount: 1,
    },
  ]);

  assert.equal(deduped.length, 1);
  assert.deepEqual(deduped[0].sources.sort(), ['Image Auditor', 'WAVE (Heuristic)', 'axe-core']);
  assert.equal(deduped[0].status, 'Confirmed');
  assert.equal(deduped[0].severity, 'Critical');
  assert.equal(deduped[0].confidence, 'High');
  // Max node count (2), NOT summed across 3 engines (5)!
  assert.equal(deduped[0].affectedNodesCount, 2);

  const summary = summarizeFindings(deduped);
  assert.equal(summary.totalFindings, 1);
  assert.equal(summary.totalAffectedNodes, 2);
});

test('findings: broken image + 404 image network failure deduplicate into one finding', () => {
  const findings = buildNormalizedFindings({
    axe: null,
    wave: null,
    viewports: null,
    images: {
      totalImages: 1,
      brokenCount: 1,
      missingAltCount: 0,
      emptyAltCount: 0,
      missingDimensionsCount: 0,
      legacyFormatCount: 0,
      largeFileCount: 0,
      oversizedCount: 0,
      totalSizeBytes: 0,
      totalSizeFormatted: '0 B',
      formatBreakdown: { png: 1 },
      inlineSvgCount: 0,
      inlineSvgMissingTitleCount: 0,
      score: 82,
      images: [
        {
          src: '/missing.png',
          resolvedSrc: 'https://example.com/missing.png',
          alt: 'Missing asset',
          altStatus: 'present',
          naturalWidth: 0,
          naturalHeight: 0,
          renderedWidth: 0,
          renderedHeight: 0,
          hasExplicitDimensions: true,
          loadingAttr: null,
          format: 'png',
          contentType: 'text/plain',
          fileSizeBytes: 9,
          fileSizeFormatted: '9 B',
          isLoaded: false,
          loadStatus: 'Confirmed Broken',
          httpStatus: 404,
          evidence: 'Browser network response returned HTTP 404.',
          issues: [{ type: 'broken-image', severity: 'critical', message: 'Confirmed broken' }],
        },
      ],
    },
    linksNetwork: {
      totalLinksFound: 0,
      linksChecked: 0,
      brokenLinksCount: 0,
      redirectedLinksCount: 0,
      externalLinksCount: 0,
      failedRequestsCount: 1,
      consoleErrorsCount: 0,
      links: [],
      failedRequests: [
        {
          url: 'https://example.com/missing.png',
          method: 'GET',
          resourceType: 'image',
          status: 404,
          statusText: 'Not Found',
        },
      ],
      consoleErrors: [],
      score: 90,
    },
    lighthouse: null,
    seo: null,
  });

  assert.equal(findings.length, 1);
  assert.deepEqual(findings[0].sources.sort(), ['Image Auditor', 'Network Monitor']);
  assert.equal(findings[0].status, 'Confirmed');
});

// ---------------------------------------------------------------------------
// 4. SCORING CALCULATIONS TESTS
// ---------------------------------------------------------------------------

test('scoring: unverified/timed-out/restricted results are excluded from failure penalties', () => {
  const imgScore = computeImagesScore({
    totalImages: 3,
    loadedCount: 0,
    brokenCount: 0,
    missingAltCount: 0,
    largeFileCount: 0,
    oversizedCount: 0,
    missingDimensionsCount: 0,
    legacyFormatCount: 0,
  });
  assert.equal(imgScore, null); // N/A instead of 0 or fake 100

  const linkScore = computeLinksScore({
    linksChecked: 4,
    workingLinksCount: 0,
    redirectedLinksCount: 0,
    brokenLinksCount: 0,
    confirmedFailedRequestsCount: 0,
    consoleErrorsCount: 0,
  });
  assert.equal(linkScore, null); // All links timed out/restricted => N/A, not 0

  const linkScoreWithConfirmed = computeLinksScore({
    linksChecked: 5,
    workingLinksCount: 4,
    redirectedLinksCount: 0,
    brokenLinksCount: 1,
    confirmedFailedRequestsCount: 0,
    consoleErrorsCount: 0,
  });
  assert.equal(linkScoreWithConfirmed, 88);
});

test('scoring: weighted overall excludes null categories and returns null/N/A if none available', () => {
  const allUnavailable = [
    { id: 'accessibility', label: 'A11y', score: null, grade: 'N/A', status: 'unavailable' },
    { id: 'performance', label: 'Perf', score: null, grade: 'N/A', status: 'skipped' },
    { id: 'viewports', label: 'VP', score: null, grade: 'N/A', status: 'skipped' },
    { id: 'images', label: 'Img', score: null, grade: 'N/A', status: 'unavailable' },
    { id: 'links', label: 'Links', score: null, grade: 'N/A', status: 'unavailable' },
    { id: 'seo', label: 'SEO', score: null, grade: 'N/A', status: 'skipped' },
  ];
  assert.equal(computeWeightedOverallScore(allUnavailable), null);
  assert.equal(scoreToGrade(null), 'N/A');

  const partial = [
    { id: 'accessibility', label: 'A11y', score: 80, grade: 'B', status: 'needs-work' },
    { id: 'performance', label: 'Perf', score: null, grade: 'N/A', status: 'unavailable' },
    { id: 'seo', label: 'SEO', score: 100, grade: 'A+', status: 'good' },
  ];
  // (80 * 0.25 + 100 * 0.15) / (0.25 + 0.15) = 35 / 0.40 = 87.5 -> 88
  assert.equal(computeWeightedOverallScore(partial), 88);

  const meta = buildScoringMetadata(partial);
  assert.equal(meta.unverifiedExcludedFromPenalties, true);
  assert.equal(meta.disclaimer, SCORING_DISCLAIMER);
  assert.match(meta.disclaimer, /not WCAG conformance ratings/i);
  assert.deepEqual(meta.includedCategories, ['accessibility', 'seo']);
  assert.deepEqual(meta.excludedCategories, [{ id: 'performance', reason: 'unavailable' }]);
});

// ---------------------------------------------------------------------------
// 5. HISTORICAL REPORT COMPATIBILITY TEST
// ---------------------------------------------------------------------------

test('historical report v1.0.0 parses, normalizes, and renders HTML cleanly', () => {
  const reportPath = path.join(ROOT, 'reports', 'audit-my769yjn-956d01.json');
  assert.ok(fs.existsSync(reportPath), 'Expected existing historical fixture report in reports/');
  const legacy = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.equal(legacy.schemaVersion, '1.0.0');

  // Verify HTML exporter handles historical v1.0.0 reports without errors and with honest fallback labels
  const html = renderHtmlReport(legacy);
  assert.match(html, /SitePulse · Standalone Report/);
  assert.match(html, /proprietary quality indicators/i);
  assert.match(html, /Broken \(Legacy\)/);
  assert.match(html, /Legacy: Not Loaded/);

  // Verify normalized findings engine can process historical report data and deduplicate overlapping rules
  const findings = buildNormalizedFindings({
    axe: legacy.accessibility?.axe ?? null,
    wave: legacy.accessibility?.wave ?? null,
    viewports: legacy.viewports ?? null,
    images: legacy.images ?? null,
    linksNetwork: legacy.linksNetwork ?? null,
    lighthouse: legacy.lighthouse ?? null,
    seo: legacy.seo ?? null,
  });
  const summary = summarizeFindings(findings);
  assert.ok(summary.totalFindings > 0);
  // Deduplicated rule findings should be strictly fewer than the old summed count (35)
  assert.ok(
    summary.totalFindings < legacy.summary.totalIssues,
    `Expected deduplicated findings (${summary.totalFindings}) < legacy count (${legacy.summary.totalIssues})`
  );
});
