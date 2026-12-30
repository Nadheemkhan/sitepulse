import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import axe from 'axe-core';

import {
  AXE_WCAG_TAG_MAP,
  DEFAULT_WCAG_LEVEL,
  DEFAULT_WCAG_VERSION,
  OBSOLETE_IN_WCAG_22_RULES,
  getInstalledAxeVersion,
  resolveWcagConfig,
  validateWcagLevel,
  validateWcagVersion,
} from '../dist/config/wcag.js';
import {
  DEFAULT_SMART_MAX_VIEWPORTS,
  DEVICE_PRESETS,
  buildSmartViewportSpecs,
  extractBreakpointsFromMediaTexts,
  runViewportsAudit,
  validateCustomViewport,
  validateDeviceNames,
  validateViewportMode,
} from '../dist/auditors/viewports.js';
import { runAxeAudit } from '../dist/auditors/accessibility-axe.js';
import { runWaveAudit } from '../dist/auditors/accessibility-wave.js';
import { launchAuditBrowser } from '../dist/utils/browser.js';
import { renderHtmlReport } from '../dist/reporters/html-reporter.js';
import { buildNormalizedFindings } from '../dist/utils/findings.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// 1. WCAG CONFIGURATION & AXE-CORE TAG VALIDATION
// ---------------------------------------------------------------------------

test('wcag: defaults to WCAG 2.2 AA', () => {
  assert.equal(DEFAULT_WCAG_VERSION, '2.2');
  assert.equal(DEFAULT_WCAG_LEVEL, 'AA');
  const cfg = resolveWcagConfig();
  assert.equal(cfg.version, '2.2');
  assert.equal(cfg.level, 'AA');
  assert.equal(cfg.label, 'WCAG 2.2 AA');
  assert.equal(cfg.sc411Removed, true);
  assert.equal(cfg.axeVersion, getInstalledAxeVersion());
});

test('wcag: maps 2.0/2.1/2.2 and A/AA/AAA strictly to real installed axe-core tags', () => {
  const realTags = new Set();
  for (const rule of axe.getRules()) {
    for (const tag of rule.tags || []) realTags.add(tag);
  }
  assert.ok(realTags.has('wcag2a'));
  assert.ok(realTags.has('wcag2aa'));
  assert.ok(realTags.has('wcag2aaa'));
  assert.ok(realTags.has('wcag21a'));
  assert.ok(realTags.has('wcag21aa'));
  assert.ok(realTags.has('wcag22aa'));
  assert.ok(realTags.has('best-practice'));
  assert.ok(!realTags.has('wcag21aaa'), 'wcag21aaa should not be invented');
  assert.ok(!realTags.has('wcag22a'), 'wcag22a should not be invented');
  assert.ok(!realTags.has('wcag22aaa'), 'wcag22aaa should not be invented');

  for (const version of ['2.0', '2.1', '2.2']) {
    for (const level of ['A', 'AA', 'AAA']) {
      const cfg = resolveWcagConfig(version, level);
      assert.deepEqual(cfg.axeTags, AXE_WCAG_TAG_MAP[version][level]);
      for (const tag of cfg.axeTags) {
        assert.ok(realTags.has(tag), `Mapped tag "${tag}" must exist in axe-core@${cfg.axeVersion}`);
      }
      assert.ok(cfg.queryTags.includes('best-practice'));
      assert.ok(!cfg.axeTags.includes('best-practice'), 'best-practice must stay separate from WCAG tags');
      assert.ok(cfg.manualVerificationRequirements.length >= 3);
      assert.ok(cfg.untestedSuccessCriteria.length >= 3);
      assert.match(cfg.complianceDisclaimer, /cannot prove complete WCAG/i);
    }
  }

  // Hierarchy checks: AA includes A; AAA includes A + AA
  const v20AA = resolveWcagConfig('2.0', 'AA');
  assert.ok(v20AA.axeTags.includes('wcag2a') && v20AA.axeTags.includes('wcag2aa'));
  const v21AA = resolveWcagConfig('2.1', 'AA');
  assert.ok(
    v21AA.axeTags.includes('wcag2a') &&
      v21AA.axeTags.includes('wcag2aa') &&
      v21AA.axeTags.includes('wcag21a') &&
      v21AA.axeTags.includes('wcag21aa')
  );
  const v22AA = resolveWcagConfig('2.2', 'AA');
  assert.ok(v22AA.axeTags.includes('wcag22aa'));
  const v22AAA = resolveWcagConfig('2.2', 'AAA');
  assert.ok(v22AAA.axeTags.includes('wcag2aaa') && v22AAA.axeTags.includes('wcag22aa'));
  const v22A = resolveWcagConfig('2.2', 'A');
  assert.ok(!v22A.axeTags.includes('wcag2aa') && !v22A.axeTags.includes('wcag22aa'));
  assert.ok(v22A.unsupportedTagNotes.some((n) => n.includes('wcag22a')));
  assert.ok(OBSOLETE_IN_WCAG_22_RULES.has('duplicate-id'));
});

test('wcag & viewport validators reject unsupported values', () => {
  assert.throws(() => validateWcagVersion('3.0'), /Unsupported WCAG version/i);
  assert.throws(() => validateWcagVersion('2.3'), /Unsupported WCAG version/i);
  assert.throws(() => validateWcagLevel('AAAA'), /Unsupported WCAG conformance level/i);
  assert.throws(() => validateWcagLevel('B'), /Unsupported WCAG conformance level/i);

  assert.throws(() => validateViewportMode('ultra-wide'), /Unsupported viewport mode/i);
  assert.throws(() => validateCustomViewport(100, 720, 'portrait'), /width/i);
  assert.throws(() => validateCustomViewport(5000, 720, 'landscape'), /width/i);
  assert.throws(() => validateCustomViewport(800, 100, 'landscape'), /height/i);
  assert.throws(() => validateCustomViewport(800, 4000, 'portrait'), /height/i);
  assert.throws(() => validateCustomViewport(800, 600, 'diagonal'), /orientation/i);
  assert.throws(() => validateDeviceNames(['Nokia 3310']), /Unsupported Playwright device descriptor/i);

  // Valid orientation alignment
  const portrait = validateCustomViewport(1200, 800, 'portrait');
  assert.equal(portrait.width, 800);
  assert.equal(portrait.height, 1200);
  assert.equal(portrait.orientation, 'portrait');

  const landscape = validateCustomViewport(600, 900, 'landscape');
  assert.equal(landscape.width, 900);
  assert.equal(landscape.height, 600);
  assert.equal(landscape.orientation, 'landscape');

  assert.deepEqual(validateDeviceNames(['iPhone 14', 'Desktop Chrome']), ['iPhone 14', 'Desktop Chrome']);
  assert.ok(DEVICE_PRESETS.includes('iPad Pro 11'));
});

// ---------------------------------------------------------------------------
// 2. SMART SCAN BREAKPOINT EXTRACTION & VIEWPORT SELECTION
// ---------------------------------------------------------------------------

test('smart scan: extracts min-width/max-width breakpoints and selects bp-1/bp/bp+1 capped at 8', () => {
  const mediaTexts = [
    '(min-width: 992px)',
    '(max-width: 767.98px)',
    '(min-width: 48em)', // 768px
    '(min-width: 64rem)', // 1024px
    '(min-width: 1200px)',
    'print',
  ];
  const bps = extractBreakpointsFromMediaTexts(mediaTexts);
  assert.ok(bps.includes(768));
  assert.ok(bps.includes(992));
  assert.ok(bps.includes(1024));
  assert.ok(bps.includes(1200));

  const specs = buildSmartViewportSpecs(bps, DEFAULT_SMART_MAX_VIEWPORTS);
  assert.ok(specs.length <= 8, `Expected <= 8 viewports, got ${specs.length}`);
  assert.ok(specs.length >= 3);
  const widths = specs.map((s) => s.width);
  // Ensure deduplicated & sorted
  assert.deepEqual(widths, [...new Set(widths)].sort((a, b) => a - b));
  // Every viewport explains why it was selected
  for (const s of specs) {
    assert.ok(s.selectionReason && s.selectionReason.length > 5);
  }
  // Single breakpoint fixture verifies bp-1, bp, bp+1 explicitly
  const single = buildSmartViewportSpecs([992], 8);
  const singleWidths = single.map((s) => s.width);
  assert.ok(singleWidths.includes(991), 'expected 991px (bp-1)');
  assert.ok(singleWidths.includes(992), 'expected 992px (bp)');
  assert.ok(singleWidths.includes(993), 'expected 993px (bp+1)');
});

// ---------------------------------------------------------------------------
// 3. LIVE PLAYWRIGHT INTEGRATION TESTS (WCAG, SUPPLEMENTAL, SMART/DEVICE/CUSTOM)
// ---------------------------------------------------------------------------

function startFixtureServer() {
  return new Promise((resolve) => {
    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>SitePulse Task 2 Fixture</title>
  <style>
    body { margin: 0; font-family: sans-serif; font-size: 16px; }
    .hero { padding: 16px; background: #fff; color: #111; }
    .wide-box { width: 420px; background: #eee; padding: 8px; }
    .tiny-btn { display: inline-block; width: 16px; height: 16px; }
    @media (min-width: 992px) {
      .hero { background: #f8fafc; }
    }
    @media (max-width: 600px) {
      .hero { padding: 12px; }
    }
  </style>
</head>
<body>
  <div id="dup">First</div>
  <div id="dup">Second</div>
  <div class="hero">
    <p>Hello Task 2 automated test page.</p>
    <img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/%3E" />
    <div class="wide-box">Potentially overflowing box on narrow mobile</div>
    <button class="tiny-btn" type="button"></button>
  </div>
</body>
</html>`;

    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

test('live browser: WCAG 2.0/2.1/2.2, best-practice separation, supplemental label, Smart/Device/Custom modes, screenshots', async () => {
  const { server, url } = await startFixtureServer();
  const browser = await launchAuditBrowser();

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'load' });

    const axe20 = await runAxeAudit(page, { wcagVersion: '2.0', wcagLevel: 'AA' });
    const axe21 = await runAxeAudit(page, { wcagVersion: '2.1', wcagLevel: 'AA' });
    const axe22 = await runAxeAudit(page, { wcagVersion: '2.2', wcagLevel: 'AA' });

    assert.equal(axe20.standard, 'WCAG 2.0 AA');
    assert.equal(axe21.standard, 'WCAG 2.1 AA');
    assert.equal(axe22.standard, 'WCAG 2.2 AA');
    assert.equal(axe22.axeVersion, getInstalledAxeVersion());
    assert.ok(Array.isArray(axe22.bestPracticeViolations));
    // Fixture lacks <main> landmark and <h1> -> best-practice rules must be separated from WCAG violations
    assert.ok(axe22.bestPracticeViolations.length >= 1, 'Expected best-practice rules separated');
    assert.ok(
      axe22.violations.every((v) => v.ruleType === 'wcag'),
      'WCAG violations list must contain only wcag rules'
    );
    assert.ok(
      axe22.bestPracticeViolations.every((v) => v.ruleType === 'best-practice'),
      'bestPracticeViolations list must contain only best-practice rules'
    );

    // Supplemental heuristic checks must never impersonate official WAVE
    const supp = await runWaveAudit(page, url, '', '2.2');
    assert.equal(supp.source, 'wave-heuristic-fallback');
    assert.equal(supp.label, 'SitePulse Supplemental Accessibility Checks');
    assert.match(supp.note || '', /not official WAVE/i);
    // Duplicate IDs under WCAG 2.2 are reported as alert (SC 4.1.2 review), not SC 4.1.1 error
    assert.ok(
      supp.items.some((i) => i.id === 'aria_dup_id_review' && i.category === 'alert'),
      'Expected WCAG 2.2 duplicate ID alert instead of obsolete SC 4.1.1 error'
    );

    await context.close();

    // Smart Scan discovers same-origin CSS @media breakpoints (600, 992) and captures screenshots
    const smart = await runViewportsAudit(browser, url, {
      mode: 'smart',
      includeScreenshots: true,
      allowPrivateUrls: true,
    });
    assert.equal(smart.mode, 'smart');
    assert.ok(smart.viewports.length <= 8 && smart.viewports.length >= 3);
    assert.ok(smart.discoveredBreakpoints?.includes(992));
    assert.ok(smart.discoveredBreakpoints?.includes(600));
    assert.ok(smart.breakpointDiscoveryNote?.length > 10);
    const mobileLike = smart.viewports.find((v) => v.width === 375) || smart.viewports.find((v) => v.width <= 375);
    assert.ok(mobileLike, 'Smart Scan should test a narrow mobile width');
    assert.ok(mobileLike.screenshotBase64, 'Clean screenshot missing');
    assert.ok(mobileLike.annotatedScreenshotBase64, 'Annotated screenshot missing');
    assert.ok(
      smart.viewports.some((v) => Boolean(v.fullPageScreenshotBase64)),
      'Expected full-page screenshot captured on at least one representative Smart Scan viewport'
    );
    assert.ok(mobileLike.selectionReason, 'selectionReason missing');
    // Every issue carries tested viewport dimensions
    for (const v of smart.viewports) {
      for (const issue of v.issues) {
        assert.equal(issue.viewportWidth, v.width);
        assert.equal(issue.viewportHeight, v.height);
      }
    }

    // Device Simulation mode uses Playwright device descriptors
    const deviceRes = await runViewportsAudit(browser, url, {
      mode: 'device',
      deviceNames: ['iPhone 14', 'Desktop Chrome'],
      includeScreenshots: true,
      allowPrivateUrls: true,
    });
    assert.equal(deviceRes.mode, 'device');
    assert.equal(deviceRes.viewports.length, 2);
    assert.equal(deviceRes.viewports[0].deviceName, 'iPhone 14');
    assert.equal(deviceRes.viewports[0].hasTouch, true);
    assert.equal(deviceRes.viewports[0].isMobile, true);
    assert.ok(deviceRes.viewports[0].screenshotBase64);

    // Custom Viewport mode respects dimensions & orientation
    const customRes = await runViewportsAudit(browser, url, {
      mode: 'custom',
      viewportWidth: 900,
      viewportHeight: 500,
      viewportOrientation: 'landscape',
      includeScreenshots: true,
      allowPrivateUrls: true,
    });
    assert.equal(customRes.mode, 'custom');
    assert.equal(customRes.viewports.length, 1);
    assert.equal(customRes.viewports[0].width, 900);
    assert.equal(customRes.viewports[0].height, 500);
    assert.equal(customRes.viewports[0].orientation, 'landscape');
    assert.ok(customRes.viewports[0].screenshotBase64);

    // Normalized findings carry supplemental label and viewport dimensions in evidence
    const normalized = buildNormalizedFindings({
      axe: axe22,
      wave: supp,
      viewports: smart,
      images: null,
      linksNetwork: null,
      lighthouse: null,
      seo: null,
    });
    assert.ok(
      normalized.some((f) => f.source === 'SitePulse Supplemental Accessibility Checks'),
      'Expected normalized finding source to use SitePulse Supplemental Accessibility Checks'
    );
    assert.ok(
      normalized.some((f) => f.category === 'viewport' && /viewport=\d+[×x]\d+/.test(f.evidence || '')),
      'Expected viewport finding evidence to include tested viewport dimensions'
    );

    // Standalone HTML report embeds the new Task 2 labels cleanly
    const mockReport = {
      schemaVersion: '1.2.0',
      id: 'task2-test',
      url,
      finalUrl: url,
      pageTitle: 'Task 2 Test',
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: 1200,
      overallScore: 80,
      overallGrade: 'B',
      categoryScores: [
        { id: 'accessibility', label: 'Accessibility Compliance', score: axe22.score, grade: 'B', status: 'needs-work' },
        { id: 'viewports', label: 'Responsive & Visual Quality', score: smart.score, grade: 'B', status: 'needs-work' },
      ],
      summary: {
        totalIssues: normalized.length,
        criticalIssues: 0,
        seriousIssues: 0,
        moderateIssues: 0,
        minorIssues: 0,
        httpStatus: 200,
      },
      accessibility: { axe: axe22, wave: supp },
      viewports: smart,
      images: null,
      linksNetwork: null,
      lighthouse: null,
      seo: null,
      aiRemediation: null,
      errors: [],
    };
    const htmlOut = renderHtmlReport(mockReport);
    assert.match(htmlOut, /Accessibility Compliance/);
    assert.match(htmlOut, /Responsive & Visual Quality/);
    assert.match(htmlOut, /SitePulse Supplemental Accessibility Checks/);
    assert.match(htmlOut, /Best-Practice Rules/);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

// ---------------------------------------------------------------------------
// 4. CLI COMPATIBILITY & NEW FLAGS
// ---------------------------------------------------------------------------

test('cli: --help lists Task 2 flags and existing CLI runs with new options', async () => {
  const { stdout: helpOut } = await execFileAsync('node', [
    path.join(ROOT, 'dist', 'cli.js'),
    '--help',
  ]);
  for (const flag of [
    '--wcag-version',
    '--wcag-level',
    '--viewport-mode',
    '--viewport-width',
    '--viewport-height',
    '--viewport-orientation',
  ]) {
    assert.ok(helpOut.includes(flag), `CLI help missing ${flag}`);
  }

  const { server, url } = await startFixtureServer();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitepulse-cli-task2-'));
  try {
    await execFileAsync('node', [
      path.join(ROOT, 'dist', 'cli.js'),
      url,
      '--no-lighthouse',
      '--no-ai',
      '--no-images',
      '--no-links',
      '--no-seo',
      '--wcag-version', '2.1',
      '--wcag-level', 'A',
      '--viewport-mode', 'custom',
      '--viewport-width', '800',
      '--viewport-height', '600',
      '--viewport-orientation', 'landscape',
      '--format', 'json',
      '--out', tmpDir,
    ]);
    const files = await fs.readdir(tmpDir);
    const jsonFile = files.find((f) => f.endsWith('.json'));
    assert.ok(jsonFile, 'CLI should write a JSON report');
    const report = JSON.parse(await fs.readFile(path.join(tmpDir, jsonFile), 'utf8'));
    assert.equal(report.schemaVersion, '1.4.0');
    assert.equal(report.accessibility.axe.standard, 'WCAG 2.1 A');
    assert.equal(report.accessibility.wave.label, 'SitePulse Supplemental Accessibility Checks');
    assert.equal(report.viewports.mode, 'custom');
    assert.equal(report.viewports.viewports[0].width, 800);
    assert.equal(report.viewports.viewports[0].height, 600);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
});
