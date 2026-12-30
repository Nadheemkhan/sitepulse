import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CATEGORY_LABELS, REMEDIATION_LABEL } from '../dist/config/categories.js';
import { runImagesAudit } from '../dist/auditors/images.js';
import { runSeoAudit } from '../dist/auditors/seo.js';
import { runAiRemediation } from '../dist/auditors/ai-remediation.js';
import { renderCsvReport } from '../dist/reporters/csv-reporter.js';
import { renderHtmlReport } from '../dist/reporters/html-reporter.js';
import { launchAuditBrowser } from '../dist/utils/browser.js';
import { buildNormalizedFindings } from '../dist/utils/findings.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

test('categories: standardized exact names preserved', () => {
  assert.equal(CATEGORY_LABELS.accessibility, 'Accessibility Compliance');
  assert.equal(CATEGORY_LABELS.viewports, 'Responsive & Visual Quality');
  assert.equal(CATEGORY_LABELS.images, 'Media & Asset Quality');
  assert.equal(CATEGORY_LABELS.links, 'Link Integrity & Network Health');
  assert.equal(CATEGORY_LABELS.seo, 'SEO Essentials');
  assert.equal(CATEGORY_LABELS.performance, 'Performance & Core Web Vitals');
  assert.equal(REMEDIATION_LABEL, 'Smart Remediation');
});

function startTask3FixtureServer() {
  return new Promise((resolve) => {
    const svg1px = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"><rect width="800" height="400" fill="#0f766e"/></svg>`;
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>A Very Short Title</title>
</head>
<body>
  <main>
    <h1>Primary Heading</h1>
    <h1>Secondary Section H1</h1>
    <picture>
      <source srcset="/hero.svg" type="image/svg+xml" />
      <img src="/hero.svg" alt="banner.png" width="800" height="400" loading="lazy" />
    </picture>
    <img src="/deco.svg" alt="" width="40" height="40" />
    <img src="/valid.svg" alt="Team workshop photo" width="120" height="80" />
    <svg width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>
    <video src="/missing-video.mp4" autoplay></video>
    <video src="/captioned.mp4" controls><track kind="captions" src="/caps.vtt" srclang="en" label="English" /></video>
    <audio src="/podcast.mp3" controls></audio>
    <p>Short fixture content for Task 3 verification.</p>
  </main>
</body>
</html>`;
    const server = http.createServer((req, res) => {
      if (req.url === '/hero.svg' || req.url === '/deco.svg' || req.url === '/valid.svg') {
        res.writeHead(200, { 'content-type': 'image/svg+xml' });
        res.end(svg1px);
      } else if (req.url === '/missing-video.mp4') {
        res.writeHead(404);
        res.end('Not found');
      } else if (req.url === '/robots.txt' || req.url === '/sitemap.xml') {
        res.writeHead(404);
        res.end('Not found');
      } else {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html);
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

test('task3 live: Media & Asset Quality, SEO Essentials, Smart Remediation, CSV & HTML exports', async () => {
  const { server, url } = await startTask3FixtureServer();
  const browser = await launchAuditBrowser();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const trackedImages = new Map();
    const trackedMedia = new Map();
    page.on('response', (res) => {
      const type = res.request().resourceType();
      const entry = {
        contentType: res.headers()['content-type'] || null,
        contentLength: null,
        status: res.status(),
      };
      if (type === 'image') trackedImages.set(res.url(), entry);
      if (type === 'media') trackedMedia.set(res.url(), entry);
    });

    await page.goto(url, { waitUntil: 'load' });
    await page.waitForTimeout(300);

    // 1. Media & Asset Quality
    const media = await runImagesAudit(page, trackedImages, { allowPrivateUrls: true }, trackedMedia);
    assert.equal(media.pictureCount, 1);
    assert.ok(media.inlineSvgCount >= 1);
    assert.equal(media.videoCount, 2);
    assert.equal(media.videosMissingCaptionsCount, 1);
    assert.equal(media.audioCount, 1);
    assert.equal(media.audiosNeedingTranscriptCount, 1);

    const hero = media.images.find((i) => i.inPicture);
    assert.ok(hero, 'Expected <picture> image detected');
    assert.equal(hero.isLikelyLcp, true);
    assert.ok(hero.hasSrcset);
    assert.ok(hero.issues.some((i) => i.type === 'lcp-lazy-loading'), 'Expected lcp-lazy-loading warning');
    assert.ok(hero.issues.some((i) => i.type === 'suspicious-alt'), 'Expected suspicious-alt for banner.png');

    const deco = media.images.find((i) => i.altStatus === 'empty');
    assert.ok(deco);
    assert.ok(deco.issues.some((i) => i.type === 'empty-alt-check' && /not automatically incorrect/i.test(i.message)));

    const valid = media.images.find((i) => i.altStatus === 'present' && i.alt === 'Team workshop photo');
    assert.ok(valid);
    assert.match(valid.altQualityNote || '', /cannot confirm/i);

    const missingVid = media.videos.find((v) => v.src?.includes('missing-video.mp4'));
    assert.ok(missingVid);
    assert.equal(missingVid.loadStatus, 'Confirmed Broken');
    assert.ok(missingVid.issues.some((i) => i.type === 'video-missing-captions'));
    assert.ok(missingVid.issues.some((i) => i.type === 'video-autoplay'));

    const captionedVid = media.videos.find((v) => v.src?.includes('captioned.mp4'));
    assert.ok(captionedVid);
    assert.equal(captionedVid.hasCaptionTrack, true);
    assert.match(captionedVid.evidence, /does not prove accuracy/i);

    const aud = media.audios[0];
    assert.equal(aud.transcriptStatus, 'Manual Review Required');

    // 2. SEO Essentials
    const seo = await runSeoAudit(page, url);
    assert.ok(seo.classificationCounts);
    const titleCheck = seo.checks.find((c) => c.id === 'seo-title');
    assert.equal(titleCheck.classification, 'opportunity', 'Title length should not be a strict error');
    const descCheck = seo.checks.find((c) => c.id === 'seo-description');
    assert.equal(descCheck.classification, 'opportunity');
    const h1Check = seo.checks.find((c) => c.id === 'seo-h1');
    assert.equal(h1Check.classification, 'opportunity', 'Multiple H1s must not automatically fail');
    const ogCheck = seo.checks.find((c) => c.id === 'seo-og');
    assert.equal(ogCheck.classification, 'opportunity', 'Missing Open Graph must not be a critical error');
    const twCheck = seo.checks.find((c) => c.id === 'seo-twitter');
    assert.equal(twCheck.classification, 'opportunity');

    // 3. Normalized findings & Smart Remediation
    const findings = buildNormalizedFindings({
      axe: null,
      wave: null,
      viewports: null,
      images: media,
      linksNetwork: {
        totalLinksFound: 1,
        linksChecked: 1,
        brokenLinksCount: 0,
        redirectedLinksCount: 0,
        externalLinksCount: 1,
        failedRequestsCount: 0,
        consoleErrorsCount: 0,
        links: [
          {
            url: 'https://blocked.example.com/',
            text: '=FORMULA()',
            isExternal: true,
            status: 403,
            ok: false,
            classification: 'Access Restricted',
            redirected: false,
            responseTimeMs: 120,
          },
        ],
        failedRequests: [],
        consoleErrors: [],
        score: 100,
      },
      lighthouse: null,
      seo,
    });

    const mockReport = {
      schemaVersion: '1.3.0',
      id: 'task3-test',
      url,
      finalUrl: url,
      pageTitle: 'Task 3 Fixture',
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: 1000,
      overallScore: 80,
      overallGrade: 'B',
      categoryScores: [
        { id: 'accessibility', label: CATEGORY_LABELS.accessibility, score: null, grade: 'N/A', status: 'skipped' },
        { id: 'images', label: CATEGORY_LABELS.images, score: media.score, grade: 'B', status: 'needs-work' },
        { id: 'seo', label: CATEGORY_LABELS.seo, score: seo.score, grade: 'B', status: 'needs-work' },
      ],
      summary: {
        totalIssues: findings.length,
        criticalIssues: 0,
        seriousIssues: 0,
        moderateIssues: 0,
        minorIssues: 0,
        httpStatus: 200,
      },
      findings,
      accessibility: { axe: null, wave: null },
      viewports: null,
      images: media,
      linksNetwork: null,
      lighthouse: null,
      seo,
      errors: [],
    };

    const remediation = await runAiRemediation(mockReport, { geminiApiKey: '' });
    assert.equal(remediation.provider, 'built-in-engine');
    for (const fx of remediation.fixes) {
      assert.equal(fx.label, 'Rule-Based');
      assert.ok(fx.status, 'Missing status on remediation fix');
      assert.ok(fx.confidence, 'Missing confidence on remediation fix');
      assert.ok(fx.evidence, 'Missing evidence on remediation fix');
      assert.ok(fx.verificationInstructions, 'Missing verificationInstructions on remediation fix');
      assert.doesNotMatch(fx.suggestedFix, /apply.*overflow-x:\s*hidden/i);
    }
    assert.ok(
      remediation.fixes.some((fx) => fx.drupalTwigSnippet),
      'Expected at least one Drupal Twig snippet in Smart Remediation'
    );
    const lcpFix = remediation.fixes.find((fx) => fx.title.includes('LCP'));
    assert.ok(lcpFix, 'Expected LCP lazy-loading remediation item');
    assert.doesNotMatch(lcpFix.codeSnippet || '', /loading="lazy"/i);

    // 4. CSV Export (standardized category labels + formula neutralization)
    const fullReport = {
      ...mockReport,
      findings: [
        ...mockReport.findings,
        {
          id: 'csv-inj-test',
          category: 'links',
          ruleId: 'test',
          source: 'Link Checker',
          severity: 'Informational',
          status: 'Unverified',
          confidence: 'Low',
          title: '=SUM(1,2)',
          description: '+cmd',
          selector: 'https://blocked.example.com/',
          recommendation: 'Verify manually.',
          requiresManualReview: true,
        },
      ],
      aiRemediation: remediation,
    };
    const csv = renderCsvReport(fullReport);
    assert.match(csv, /"Media & Asset Quality"/);
    assert.match(csv, /"SEO Essentials"/);
    assert.match(csv, /"'=SUM\(1,2\)"/);
    assert.match(csv, /"'\+cmd"/);
    assert.ok(!csv.includes('"=SUM(1,2)"'), 'CSV formula must be neutralized');

    // 5. Standalone HTML report contains standardized labels & Smart Remediation & no "100% WCAG compliant"
    const htmlOut = renderHtmlReport(fullReport);
    for (const label of Object.values(CATEGORY_LABELS)) {
      assert.ok(htmlOut.includes(label), `HTML report missing standardized label: ${label}`);
    }
    assert.ok(htmlOut.includes(REMEDIATION_LABEL));
    assert.ok(!/100%\s*WCAG\s*compliant/i.test(htmlOut));

    // 6. Dashboard defaults: Performance unchecked by default, all other 5 categories checked
    const indexHtml = await fs.readFile(path.join(ROOT, 'public', 'index.html'), 'utf8');
    assert.match(indexHtml, /id="optAccessibility"[^>]*checked/);
    assert.match(indexHtml, /id="optViewports"[^>]*checked/);
    assert.match(indexHtml, /id="optImages"[^>]*checked/);
    assert.match(indexHtml, /id="optLinks"[^>]*checked/);
    assert.match(indexHtml, /id="optSeo"[^>]*checked/);
    assert.match(indexHtml, /id="optLighthouse"\s*\/>/, 'Performance & Core Web Vitals must default to unchecked');

    await context.close();
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
