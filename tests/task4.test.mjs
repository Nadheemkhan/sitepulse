import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  assertSafeTargetUrl,
  isLocalOrPrivateUrl,
  isPrivateOrReservedIp,
  safeFetch,
  safeHref,
  saveAuditReport,
  verifyReportAccess,
  setReportSharing,
  deleteReportFiles,
  cleanupExpiredReports,
  renderCsvReport,
  renderHtmlReport,
  runFullAudit,
} from '../dist/index.js';

function startFixtureServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return await res.json();
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server at ${baseUrl} did not become ready within ${timeoutMs}ms`);
}

function makeSampleReport(overrides = {}) {
  return {
    schemaVersion: '1.4.0',
    id: 'audit-test-task4-001',
    url: 'https://example.com',
    finalUrl: 'https://example.com',
    pageTitle: 'Task 4 Test <script>alert(1)</script>',
    startedAt: '2026-12-30T00:00:00.000Z',
    completedAt: '2026-12-30T00:00:05.000Z',
    durationMs: 5000,
    overallScore: 88,
    overallGrade: 'B+',
    categoryScores: [
      { id: 'accessibility', label: 'Accessibility Compliance', score: 88, grade: 'B+', status: 'good' },
      { id: 'performance', label: 'Performance & Core Web Vitals', score: null, grade: 'N/A', status: 'skipped' },
    ],
    categoryDurationsMs: { 'page-load': 450, 'accessibility-axe': 320 },
    engineVersions: {
      sitepulse: '1.4.0',
      node: process.version,
      axeCore: '4.14.1',
      wave: 'SitePulse Supplemental Accessibility Checks',
    },
    scanConfig: { wcagVersion: '2.2', wcagLevel: 'AA', viewportMode: 'smart', maxLinks: 50 },
    summary: {
      totalIssues: 1,
      criticalIssues: 0,
      seriousIssues: 1,
      moderateIssues: 0,
      minorIssues: 0,
      httpStatus: 200,
    },
    findings: [
      {
        id: 'f-1',
        category: 'accessibility',
        ruleId: 'button-name',
        source: 'axe-core',
        sources: ['axe-core', 'wave-heuristic-fallback'],
        severity: 'Serious',
        status: 'Confirmed',
        confidence: 'High',
        title: '=CMD("calc") Button lacks accessible name',
        description: 'Untrusted <b>html</b> and \u2028 line separator',
        selector: '#btn',
        evidence: 'outerHTML=<button></button>',
        wcagCriteria: ['wcag412'],
        affectedNodesCount: 2,
        requiresManualReview: true,
        recommendation: 'Add aria-label="Describe action"',
      },
    ],
    accessibility: { axe: null, wave: null },
    viewports: null,
    images: null,
    linksNetwork: null,
    lighthouse: null,
    seo: null,
    aiRemediation: null,
    errors: [{ module: 'lighthouse', message: 'Timed out after 15s' }],
    ...overrides,
  };
}

test('Task 4 SSRF: blocks loopback, RFC1918, metadata, NAT64, internal hosts, embedded creds, and unsafe schemes', async () => {
  const blockedIps = [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.5.4',
    '192.168.1.10',
    '169.254.169.254',
    '100.64.0.1',
    '192.0.0.1',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '64:ff9b::127.0.0.1',
    '2001:db8::1',
    '100::1',
  ];
  for (const ip of blockedIps) {
    assert.equal(isPrivateOrReservedIp(ip), true, `Expected IP ${ip} to be blocked`);
  }
  assert.equal(isPrivateOrReservedIp('93.184.216.34'), false);

  const blockedUrls = [
    'http://localhost:3000/',
    'http://127.0.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://[::ffff:7f00:1]/',
    'http://metadata/',
    'http://intranet/',
    'http://api.internal/',
    'http://service.cluster.local/',
  ];
  for (const url of blockedUrls) {
    assert.equal(isLocalOrPrivateUrl(url), true, `Expected URL ${url} to be flagged private/internal`);
    await assert.rejects(() => assertSafeTargetUrl(url, { allowPrivate: false }), `Expected ${url} to reject`);
  }
  await assert.rejects(() => assertSafeTargetUrl('http://user:pass@example.com/', { allowPrivate: false }), /credentials/i);
  await assert.rejects(() => assertSafeTargetUrl('ftp://example.com/', { allowPrivate: false }), /http|protocol/i);

  assert.equal(safeHref('javascript:alert(1)'), '#');
  assert.equal(safeHref('data:text/html,<script>alert(1)</script>'), '#');
  assert.equal(safeHref('https://example.com/docs'), 'https://example.com/docs');
  assert.equal(safeHref('#section'), '#section');
});

test('Task 4 safeFetch: blocks redirects to private IPs and enforces maxBodyBytes cap', async () => {
  const { server, baseUrl } = await startFixtureServer((req, res) => {
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('A'.repeat(4096));
      return;
    }
    res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
    res.end();
  });
  try {
    // Reject private URL directly when allowPrivate=false
    await assert.rejects(() => safeFetch(`${baseUrl}/big`, { allowPrivate: false, maxBodyBytes: 1024 }));
    // Block redirect hop to disallowed metadata endpoint even when initial hop is allowed
    await assert.rejects(
      () => safeFetch(`${baseUrl}/redirect`, { allowPrivate: true, allowedHosts: ['127.0.0.1'], maxBodyBytes: 1024 }),
      /not in the configured ALLOWED_HOSTS allowlist|blocked|metadata/i
    );
    // Test body cap enforcement directly
    const bounded = await safeFetch(`${baseUrl}/big`, { allowPrivate: true, maxBodyBytes: 128 });
    assert.equal(bounded.status, 200);
    assert.ok(bounded.body.length <= 128, 'Body should be capped at maxBodyBytes');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('Task 4 Report Privacy: token auth, no raw token on disk, sharing/revocation, deletion, expiration, and size shedding', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitepulse-t4-storage-'));
  try {
    const bigBase64 = 'A'.repeat(120_000);
    const report = makeSampleReport({
      id: 'audit-priv-001',
      viewports: {
        mode: 'custom',
        score: 90,
        hasViewportMeta: true,
        viewportMetaContent: 'width=device-width',
        viewports: [
          {
            name: 'custom-800x600',
            label: 'Custom (800×600)',
            width: 800,
            height: 600,
            deviceScaleFactor: 1,
            isMobile: false,
            hasTouch: false,
            hasHorizontalOverflow: false,
            overflowPx: 0,
            smallTapTargetsCount: 0,
            smallTextElementsCount: 0,
            score: 90,
            issues: [],
            screenshotBase64: bigBase64.slice(0, 10_000),
            annotatedScreenshotBase64: bigBase64.slice(0, 50_000),
            fullPageScreenshotBase64: bigBase64,
          },
        ],
      },
    });

    const saved = await saveAuditReport(report, tmpDir, 'all', {
      retentionHours: 24,
      maxReportBytes: 40_000,
    });
    assert.ok(saved.accessToken.length >= 24);
    assert.ok(saved.sizeBytes <= 40_000, 'Oversized screenshots should be shed to fit maxReportBytes');

    // Raw token must never appear in .meta.json
    const metaRaw = await fs.readFile(saved.metaPath, 'utf8');
    assert.equal(metaRaw.includes(saved.accessToken), false);

    // Access checks
    assert.equal((await verifyReportAccess(tmpDir, report.id, undefined)).ok, false);
    assert.equal((await verifyReportAccess(tmpDir, report.id, 'wrong-token')).reason, 'unauthorized');
    assert.equal((await verifyReportAccess(tmpDir, report.id, saved.accessToken)).role, 'owner');

    // Share / revoke lifecycle
    const shareOn = await setReportSharing(tmpDir, report.id, true);
    assert.ok(shareOn?.shareToken);
    assert.equal((await verifyReportAccess(tmpDir, report.id, shareOn.shareToken)).role, 'shared');
    assert.equal(
      (await verifyReportAccess(tmpDir, report.id, shareOn.shareToken, { requireOwner: true })).ok,
      false,
      'Share token must not grant owner permissions'
    );
    await setReportSharing(tmpDir, report.id, false);
    assert.equal((await verifyReportAccess(tmpDir, report.id, shareOn.shareToken)).ok, false);

    // Expiration cleanup
    const meta = JSON.parse(await fs.readFile(saved.metaPath, 'utf8'));
    meta.expiresAt = new Date(Date.now() - 60_000).toISOString();
    await fs.writeFile(saved.metaPath, JSON.stringify(meta));
    const cleaned = await cleanupExpiredReports(tmpDir);
    assert.equal(cleaned, 1);
    assert.equal((await verifyReportAccess(tmpDir, report.id, saved.accessToken)).reason, 'not_found');

    // Delete files helper
    const saved2 = await saveAuditReport(makeSampleReport({ id: 'audit-del-002' }), tmpDir, 'both');
    assert.equal(await deleteReportFiles(tmpDir, 'audit-del-002'), true);
    assert.equal((await verifyReportAccess(tmpDir, 'audit-del-002', saved2.accessToken)).ok, false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Task 4 Exports: enriched CSV metadata, formula neutralization, HTML CSP, XSS escaping, and safeHref', () => {
  const report = makeSampleReport({ url: 'javascript:alert(1)' });
  const csv = renderCsvReport(report);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /Report ID/);
  assert.match(lines[0], /WCAG Version/);
  assert.match(lines[0], /Engine Versions/);
  assert.match(lines[0], /Suggested Fix/);
  assert.match(lines[0], /Scan Errors/);
  assert.match(lines[1], /axe-core; SitePulse Supplemental Accessibility Checks/);
  assert.match(lines[1], /'=CMD\(""calc""\)/);
  assert.match(lines[1], /lighthouse: Timed out after 15s/);

  const html = renderHtmlReport(report);
  assert.match(html, /http-equiv="Content-Security-Policy"/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /\\u003cscript\\u003ealert\(1\)\\u003c\/script\\u003e/);
  assert.match(html, /\\u2028/);
  assert.doesNotMatch(html, /href="javascript:alert\(1\)"/i);
  assert.match(html, /href="#"/);
});

test('Task 4 Orchestrator: supports AbortSignal cancellation and real stage-based progress', async () => {
  const { server, baseUrl } = await startFixtureServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!DOCTYPE html><html lang="en"><head><title>T4 Page</title></head><body><main><h1>Hello</h1></main></body></html>');
  });
  try {
    const preAborted = new AbortController();
    preAborted.abort(new Error('Cancelled immediately'));
    await assert.rejects(
      () =>
        runFullAudit({
          url: baseUrl,
          allowPrivateUrls: true,
          skipLighthouse: true,
          skipViewports: true,
          signal: preAborted.signal,
        }),
      /cancel/i
    );

    const events = [];
    const report = await runFullAudit(
      {
        url: baseUrl,
        allowPrivateUrls: true,
        skipLighthouse: true,
        skipViewports: true,
        skipAi: true,
      },
      (ev) => events.push(ev)
    );
    assert.equal(report.schemaVersion, '1.4.0');
    assert.ok(report.engineVersions?.sitepulse === '1.4.0');
    assert.ok(report.categoryDurationsMs?.['page-load'] >= 0);
    assert.ok(report.scanConfig?.wcagVersion === '2.2');
    const doneEvent = events.find((e) => e.completedStages !== undefined && e.totalStages !== undefined);
    assert.ok(doneEvent, 'Progress events should report real completedStages/totalStages');
    assert.ok(doneEvent.totalStages > 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('Task 4 End-to-End Server: security headers, private history, auth tokens, exports, sharing, cancellation, and rate limit', async () => {
  const tmpReports = await fs.mkdtemp(path.join(os.tmpdir(), 'sitepulse-t4-srv-'));
  const { server: fixtureServer, baseUrl: fixtureUrl } = await startFixtureServer((req, res) => {
    if (req.url === '/slow') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'content-type': 'text/html' });
          res.end('<html lang="en"><head><title>Slow</title></head><body><h1>Slow</h1></body></html>');
        }
      }, 4000);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!DOCTYPE html><html lang="en"><head><title>Workflow</title></head><body><main><h1>SitePulse E2E</h1></main></body></html>');
  });

  // Allocate an ephemeral port
  const srvPort = await new Promise((resolve) => {
    const tmp = http.createServer().listen(0, '127.0.0.1', () => {
      const p = tmp.address().port;
      tmp.close(() => resolve(p));
    });
  });
  const srvBase = `http://127.0.0.1:${srvPort}`;
  const child = spawn('node', ['dist/server.js'], {
    env: {
      ...process.env,
      PORT: String(srvPort),
      REPORTS_DIR: tmpReports,
      ALLOW_PRIVATE_URLS: 'true',
      ENABLE_PUBLIC_HISTORY: 'false',
      ALLOW_LEGACY_PUBLIC_REPORTS: 'false',
      RATE_LIMIT_MAX_REQUESTS: '3',
      RATE_LIMIT_WINDOW_MS: '60000',
    },
    stdio: 'ignore',
  });

  try {
    const health = await waitForHealth(srvBase);
    assert.equal(health.ok, true);
    assert.equal(health.version, '1.4.0');
    assert.equal(health.privacy.publicHistoryEnabled, false);
    assert.equal('chromePath' in health.integrations, false, 'Health endpoint must not leak binary paths');

    // Security headers & non-enumerable history
    const histRes = await fetch(`${srvBase}/api/audits`);
    assert.equal(histRes.status, 403);
    assert.equal(histRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(histRes.headers.get('x-frame-options'), 'DENY');
    assert.ok(histRes.headers.get('content-security-policy'));

    // Full workflow: POST -> SSE -> GET -> Exports -> Share -> Revoke -> Delete
    const startRes = await fetch(`${srvBase}/api/audits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: fixtureUrl,
        skipLighthouse: true,
        skipViewports: true,
        skipImages: true,
        skipLinks: true,
        skipSeo: true,
        skipAi: true,
      }),
    });
    assert.equal(startRes.status, 202);
    const job = await startRes.json();
    assert.ok(job.accessToken);
    assert.ok(job.cancelUrl);

    // Unauthorized SSE rejected
    const badStream = await fetch(`${srvBase}${job.streamUrl}`);
    assert.equal(badStream.status, 403);

    // Authorized SSE stream completes
    const streamRes = await fetch(`${srvBase}${job.streamUrl}?token=${encodeURIComponent(job.accessToken)}`);
    assert.equal(streamRes.status, 200);
    const sseText = await streamRes.text();
    assert.match(sseText, /event: progress/);
    assert.match(sseText, /event: done/);
    const doneMatch = sseText.match(/event: done\ndata: (.+)\n/);
    assert.ok(doneMatch, 'Expected done event payload');
    const donePayload = JSON.parse(doneMatch[1]);
    const reportId = donePayload.reportId;

    // Report access control
    assert.equal((await fetch(`${srvBase}/api/audits/${reportId}`)).status, 401);
    assert.equal((await fetch(`${srvBase}/api/audits/${reportId}?token=bad`)).status, 403);
    const reportRes = await fetch(`${srvBase}/api/audits/${reportId}`, {
      headers: { Authorization: `Bearer ${job.accessToken}` },
    });
    assert.equal(reportRes.status, 200);
    assert.equal(reportRes.headers.get('x-report-access-role'), 'owner');

    // Exports
    const csvRes = await fetch(`${srvBase}/api/audits/${reportId}/export/csv?token=${encodeURIComponent(job.accessToken)}`);
    assert.equal(csvRes.status, 200);
    assert.match(await csvRes.text(), /Report ID/);

    const htmlRes = await fetch(`${srvBase}/api/audits/${reportId}/export/html?token=${encodeURIComponent(job.accessToken)}`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-security-policy') || '', /default-src 'none'/);

    const jsonRes = await fetch(`${srvBase}/api/audits/${reportId}/export/json?token=${encodeURIComponent(job.accessToken)}`);
    assert.equal(jsonRes.status, 200);

    // Share / read-only enforcement / revoke / delete
    const shareRes = await fetch(`${srvBase}/api/audits/${reportId}/share`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${job.accessToken}` },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(shareRes.status, 200);
    const shareData = await shareRes.json();
    assert.equal(shareData.shared, true);
    const sharedRead = await fetch(`${srvBase}/api/audits/${reportId}?token=${encodeURIComponent(shareData.shareToken)}`);
    assert.equal(sharedRead.status, 200);
    assert.equal(sharedRead.headers.get('x-report-access-role'), 'shared');
    const sharedDelete = await fetch(`${srvBase}/api/audits/${reportId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${shareData.shareToken}` },
    });
    assert.equal(sharedDelete.status, 403);

    await fetch(`${srvBase}/api/audits/${reportId}/share`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${job.accessToken}` },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(
      (await fetch(`${srvBase}/api/audits/${reportId}?token=${encodeURIComponent(shareData.shareToken)}`)).status,
      403
    );

    const delRes = await fetch(`${srvBase}/api/audits/${reportId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${job.accessToken}` },
    });
    assert.equal(delRes.status, 200);
    assert.equal(
      (await fetch(`${srvBase}/api/audits/${reportId}`, { headers: { Authorization: `Bearer ${job.accessToken}` } })).status,
      404
    );

    // Start slow job (#2 of 3) & cancel it
    const slowRes = await fetch(`${srvBase}/api/audits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: `${fixtureUrl}/slow`, skipLighthouse: true, skipViewports: true }),
    });
    assert.equal(slowRes.status, 202);
    const slowJob = await slowRes.json();
    const cancelRes = await fetch(`${srvBase}${slowJob.cancelUrl}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${slowJob.accessToken}` },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).status, 'cancelled');

    // Job #3 allowed, Job #4 rate-limited (429 + Retry-After)
    const r3 = await fetch(`${srvBase}/api/audits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'javascript:alert(1)' }),
    });
    assert.equal(r3.status, 400);

    const r4 = await fetch(`${srvBase}/api/audits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: fixtureUrl }),
    });
    assert.equal(r4.status, 429);
    assert.ok(r4.headers.get('retry-after'));
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
    await fs.rm(tmpReports, { recursive: true, force: true });
    await new Promise((r) => fixtureServer.close(r));
  }
});
