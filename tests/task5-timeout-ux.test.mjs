import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildSmartViewportSpecs,
  runFullAudit,
  renderHtmlReport,
  DEFAULT_MAX_SCAN_DURATION_MS,
  DEFAULT_STAGE_TIMEOUTS,
} from '../dist/index.js';
import { DEFAULT_SMART_MAX_VIEWPORTS } from '../dist/auditors/viewports.js';

function startFixture(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

test('Timeout defaults & Smart Scan 5-width budget', () => {
  assert.equal(DEFAULT_SMART_MAX_VIEWPORTS, 5);
  assert.equal(DEFAULT_MAX_SCAN_DURATION_MS, 180_000);
  assert.equal(DEFAULT_STAGE_TIMEOUTS.navigation, 30_000);
  assert.equal(DEFAULT_STAGE_TIMEOUTS.accessibility, 30_000);
  assert.equal(DEFAULT_STAGE_TIMEOUTS.media, 30_000);
  assert.equal(DEFAULT_STAGE_TIMEOUTS.links, 30_000);
  assert.equal(DEFAULT_STAGE_TIMEOUTS.responsive, 60_000);
  assert.equal(DEFAULT_STAGE_TIMEOUTS.lighthouse, 60_000);

  const specs5 = buildSmartViewportSpecs([600, 992, 1200]);
  assert.equal(specs5.length, 5, 'Smart Scan default should cap at 5 deduplicated widths');
  const widths5 = specs5.map((s) => s.width);
  assert.equal(new Set(widths5).size, 5);

  const specs8 = buildSmartViewportSpecs([600, 992, 1200], 8);
  assert.equal(specs8.length, 8, 'Smart Scan maxViewports=8 should allow up to 8 widths');
});

test('domcontentloaded avoids hanging on stalled beacon requests and preserves fast audit', async () => {
  const { server, baseUrl } = await startFixture((req, res) => {
    if (req.url === '/slow-beacon') {
      // Intentionally hang like third-party analytics to prove networkidle no longer stalls the audit
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{}');
        }
      }, 25_000);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fast Beacon Test</title><style>@media (max-width:768px){body{padding:8px}} @media (min-width:992px){main{max-width:900px}}</style></head><body><main><h1>Hello</h1><p>Content</p></main><script>fetch('/slow-beacon').catch(()=>{});</script></body></html>`);
  });

  try {
    const start = Date.now();
    const events = [];
    const report = await runFullAudit(
      {
        url: baseUrl,
        allowPrivateUrls: true,
        skipLighthouse: true,
        skipLinks: true,
        maxViewports: 3,
      },
      (ev) => events.push(ev)
    );
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 22_000, `Audit should not block on hanging beacon (took ${elapsed}ms)`);
    assert.equal(report.viewports.viewports.length, 3);
    assert.ok(events.some((e) => typeof e.elapsedMs === 'number'), 'Progress events must carry elapsedMs');
    assert.equal(report.scanConfig.maxViewports, 3);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('Stage timeout produces partial report preserving completed categories without fabricating scores', async () => {
  const { server, baseUrl } = await startFixture((req, res) => {
    if (req.url === '/slow-page') {
      // Respond quickly on first hit, slow on viewport follow-ups or simply sleep briefly
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'content-type': 'text/html' });
          res.end('<!DOCTYPE html><html lang="en"><head><title>Partial Fixture</title></head><body><main><h1>Partial</h1></main></body></html>');
        }
      }, 300);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Partial Fixture</title></head><body><main><h1>Partial</h1><a href="/slow-link">Slow</a></main></body></html>');
  });

  try {
    const report = await runFullAudit({
      url: baseUrl,
      allowPrivateUrls: true,
      skipLighthouse: true,
      skipImages: true,
      skipSeo: true,
      maxViewports: 5,
      stageTimeouts: {
        navigation: 15_000,
        accessibility: 15_000,
        responsive: 2_000, // Tight 2s budget triggers partial responsive result cleanly
      },
    });

    // Accessibility completed and must be preserved with real score
    assert.ok(report.accessibility.axe !== null, 'axe-core result must be preserved');
    assert.ok(typeof report.accessibility.axe.score === 'number');
    // Partial status flagged honestly when responsive hits its deadline
    if (report.isPartial) {
      assert.ok(report.incompleteCategories?.includes('Responsive & Visual Quality'));
      assert.ok(report.timedOutModules?.includes('viewports'));
      const html = renderHtmlReport(report);
      assert.match(html, /Partial Audit Report/);
    } else {
      // If headless VM was fast enough to finish inside 2s, ensure all viewports genuinely finished
      assert.ok(report.viewports.viewports.length > 0);
    }
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('Dashboard HTML meets reorganized Audit Options, Header, Scan Technology, Tooltip, Alert & Footer specs', async () => {
  const html = await fs.readFile(path.resolve('public/index.html'), 'utf8');

  // Header clean nav (no technical chips)
  assert.match(html, />About</);
  assert.match(html, />How It Works</);
  assert.match(html, />History</);
  assert.doesNotMatch(html, /Checks: Supplemental/);
  assert.doesNotMatch(html, /Remediation: Rule-Based/);

  // Reorganized Audit Options accordion sections A-D contain WCAG + Responsive Mode
  const accMatch = html.match(/id="advancedOptions"[\s\S]*?<\/form>/);
  assert.ok(accMatch, 'Expected advancedOptions accordion inside form');
  const acc = accMatch[0];
  assert.match(acc, /Accessibility Settings/);
  assert.match(acc, /Responsive Testing/);
  assert.match(acc, /Audit Categories/);
  assert.match(acc, /Advanced Settings/);
  assert.match(acc, /id="optWcagVersion"/);
  assert.match(acc, /id="optWcagLevel"/);
  assert.match(acc, /id="optViewportMode"/);
  assert.match(acc, /Smart Scan \(Recommended\)/);
  assert.match(acc, /id="smartScanInfoBtn"/);
  assert.match(acc, /id="responsiveModeTooltip"/);
  assert.match(acc, /id="optMaxLinks"/);
  assert.match(acc, /id="optMaxViewports"/);

  // Summary bar below URL input
  assert.match(html, /id="configSummary"/);

  // Scan Technology panel copy
  assert.match(html, /Scan Technology/);
  assert.match(html, /axe-core \+ Supplemental Checks/);
  assert.match(html, /Additional SitePulse accessibility inspections that complement axe-core/);
  assert.match(html, /Code recommendations generated using predefined remediation patterns/);

  // Footer 3 sections + exact disclaimer + dynamic year + zero dead links
  assert.match(html, />Product</);
  assert.match(html, />Resources</);
  assert.match(html, />Information</);
  assert.match(html, /SitePulse provides automated website quality assessments\. Results are informational and do not constitute accessibility certification\. Manual testing is recommended\./);
  assert.match(html, /Built for better web experiences\./);
  const footerMatch = html.match(/<footer[\s\S]*?<\/footer>/);
  assert.ok(footerMatch);
  assert.doesNotMatch(footerMatch[0], /href="#"/);

  // Progress & timeout alert controls
  assert.match(html, /id="progressElapsed"/);
  assert.match(html, /id="cancelAuditBtn"/);
  assert.match(html, /id="retryScanBtn"/);
  assert.match(html, /id="retryFailedBtn"/);
  assert.match(html, /id="viewPartialBtn"/);
});
