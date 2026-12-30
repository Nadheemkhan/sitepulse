#!/usr/bin/env node
import 'dotenv/config';
import { Command } from 'commander';
import { runFullAudit } from './orchestrator.js';
import { saveAuditReport } from './reporters/storage.js';
import type { ReportFormat } from './types.js';

const program = new Command();

program
  .name('sitepulse')
  .description('SitePulse — Automated WCAG 2.2 accessibility, responsive UI, image, links, Lighthouse, SEO, and AI remediation auditor.')
  .version('1.4.0')
  .argument('<url>', 'Target URL to audit')
  .option('-f, --format <format>', 'Report format: html, json, csv, both, or all', 'both')
  .option('-o, --out <dir>', 'Output directory for saved reports', process.env.REPORTS_DIR || './reports')
  .option('--no-lighthouse', 'Skip Performance & Core Web Vitals (Lighthouse) audit')
  .option('--no-ai', 'Skip Smart Remediation explanations and suggested fixes')
  .option('--no-viewports', 'Skip Responsive & Visual Quality viewport captures')
  .option('--no-images', 'Skip Media & Asset Quality audit')
  .option('--no-links', 'Skip Link Integrity & Network Health checks')
  .option('--no-seo', 'Skip SEO Essentials checks')
  .option('--no-axe', 'Skip Accessibility Compliance (axe-core) scan')
  .option('--no-wave', 'Skip supplemental accessibility / optional WebAIM WAVE scan')
  .option('--no-screenshots', 'Omit screenshots from viewport audit to reduce JSON size')
  .option('--max-links <number>', 'Maximum unique links to check', '50')
  .option('--max-viewports <number>', 'Maximum adaptive viewport widths for Smart Scan (1-8)', '5')
  .option('--max-duration <ms>', 'Maximum total scan duration in milliseconds', '180000')
  .option('--wave-key <key>', 'WebAIM WAVE API key (overrides WAVE_API_KEY env)')
  .option('--gemini-key <key>', 'Google Gemini API key (overrides GEMINI_API_KEY env)')
  .option('--timeout <ms>', 'Navigation timeout in milliseconds', '30000')
  .option('--wcag-version <version>', 'WCAG version: 2.0, 2.1, or 2.2', '2.2')
  .option('--wcag-level <level>', 'WCAG conformance level: A, AA, or AAA', 'AA')
  .option('--viewport-mode <mode>', 'Responsive testing mode: smart, device, or custom', 'smart')
  .option('--viewport-width <px>', 'Custom viewport width in pixels (requires --viewport-mode custom)')
  .option('--viewport-height <px>', 'Custom viewport height in pixels (requires --viewport-mode custom)')
  .option('--viewport-orientation <orientation>', 'Custom viewport orientation: portrait or landscape')
  .option('--block-private', 'Block private, loopback, and metadata IP addresses (enabled by default on server)', false)
  .action(async (url: string, opts) => {
    const format = (['html', 'json', 'csv', 'both', 'all'].includes(opts.format) ? opts.format : 'both') as ReportFormat;

    console.log('');
    console.log(`  SitePulse · Starting audit for ${url}`);
    console.log('  ──────────────────────────────────────────────────────────');

    try {
      const report = await runFullAudit(
        {
          url,
          skipLighthouse: opts.lighthouse === false,
          skipAi: opts.ai === false,
          skipViewports: opts.viewports === false,
          skipImages: opts.images === false,
          skipLinks: opts.links === false,
          skipSeo: opts.seo === false,
          skipAxe: opts.axe === false,
          skipWave: opts.wave === false,
          includeScreenshots: opts.screenshots !== false,
          maxLinks: parseInt(opts.maxLinks, 10) || 50,
          maxViewports: parseInt(opts.maxViewports, 10) || 5,
          maxScanDurationMs: parseInt(opts.maxDuration, 10) || 180000,
          waveApiKey: opts.waveKey,
          geminiApiKey: opts.geminiKey,
          timeoutMs: parseInt(opts.timeout, 10) || 30000,
          allowPrivateUrls: !opts.blockPrivate,
          wcagVersion: opts.wcagVersion,
          wcagLevel: opts.wcagLevel,
          viewportMode: opts.viewportMode,
          viewportWidth: opts.viewportWidth !== undefined ? Number(opts.viewportWidth) : undefined,
          viewportHeight: opts.viewportHeight !== undefined ? Number(opts.viewportHeight) : undefined,
          viewportOrientation: opts.viewportOrientation,
        },
        (ev) => {
          const icon =
            ev.status === 'completed'
              ? '✓'
              : ev.status === 'failed'
                ? '✗'
                : ev.status === 'skipped'
                  ? '–'
                  : '…';
          console.log(`  [${String(ev.progress).padStart(3)}%] ${icon} ${ev.message}`);
        }
      );

      const saved = await saveAuditReport(report, opts.out, format);

      console.log('');
      console.log('  Audit Summary');
      console.log('  ──────────────────────────────────────────────────────────');
      const overallLabel = report.overallScore === null ? 'N/A' : `${report.overallScore}/100 (${report.overallGrade})`;
      console.log(`  Overall Score : ${overallLabel}  [proprietary quality indicator, not WCAG certification]`);
      console.log(`  Rule Findings : ${report.summary.totalIssues} (confirmed: ${report.summary.confirmedIssues ?? '—'}, needs review: ${report.summary.needsReviewIssues ?? '—'}, unverified: ${report.summary.unverifiedIssues ?? '—'})`);
      console.log(`  Critical/Ser. : ${report.summary.criticalIssues} critical, ${report.summary.seriousIssues} serious${report.summary.affectedNodesTotal !== undefined ? ` · ${report.summary.affectedNodesTotal} affected node(s)` : ''}`);
      for (const cat of report.categoryScores) {
        const val = cat.score === null ? (cat.status === 'unavailable' ? 'N/A' : 'SKIP') : `${String(cat.score).padStart(3)}/100 (${cat.grade})`;
        console.log(`    · ${cat.label.padEnd(32)} ${val}`);
      }
      console.log('');
      if (saved.htmlPath) console.log(`  HTML Report   : ${saved.htmlPath}`);
      if (saved.jsonPath) console.log(`  JSON Report   : ${saved.jsonPath}`);
      if (saved.csvPath) console.log(`  CSV Report    : ${saved.csvPath}`);
      console.log('');
    } catch (err) {
      console.error(`\n  Error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    }
  });

program.parseAsync(process.argv);
