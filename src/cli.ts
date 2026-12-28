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
  .version('1.0.0')
  .argument('<url>', 'Target URL to audit')
  .option('-f, --format <format>', 'Report format: html, json, or both', 'both')
  .option('-o, --out <dir>', 'Output directory for saved reports', process.env.REPORTS_DIR || './reports')
  .option('--no-lighthouse', 'Skip Lighthouse performance audit')
  .option('--no-ai', 'Skip AI explanations and suggested fixes')
  .option('--no-viewports', 'Skip Desktop/Tablet/Mobile viewport captures')
  .option('--no-images', 'Skip image audit')
  .option('--no-links', 'Skip broken link checks')
  .option('--no-seo', 'Skip basic SEO checks')
  .option('--no-axe', 'Skip axe-core WCAG 2.2 scan')
  .option('--no-wave', 'Skip WAVE scan')
  .option('--no-screenshots', 'Omit screenshots from viewport audit to reduce JSON size')
  .option('--max-links <number>', 'Maximum unique links to check', '60')
  .option('--wave-key <key>', 'WebAIM WAVE API key (overrides WAVE_API_KEY env)')
  .option('--gemini-key <key>', 'Google Gemini API key (overrides GEMINI_API_KEY env)')
  .option('--timeout <ms>', 'Navigation timeout in milliseconds', '30000')
  .option('--block-private', 'Block private, loopback, and metadata IP addresses (enabled by default on server)', false)
  .action(async (url: string, opts) => {
    const format = (['html', 'json', 'both'].includes(opts.format) ? opts.format : 'both') as ReportFormat;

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
          maxLinks: parseInt(opts.maxLinks, 10) || 60,
          waveApiKey: opts.waveKey,
          geminiApiKey: opts.geminiKey,
          timeoutMs: parseInt(opts.timeout, 10) || 30000,
          allowPrivateUrls: !opts.blockPrivate,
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
      console.log(`  Overall Score : ${report.overallScore}/100 (${report.overallGrade})`);
      console.log(`  Total Issues  : ${report.summary.totalIssues} (critical: ${report.summary.criticalIssues}, serious: ${report.summary.seriousIssues})`);
      for (const cat of report.categoryScores) {
        const val = cat.score === null ? 'SKIP' : `${String(cat.score).padStart(3)}/100 (${cat.grade})`;
        console.log(`    · ${cat.label.padEnd(26)} ${val}`);
      }
      console.log('');
      if (saved.htmlPath) console.log(`  HTML Report   : ${saved.htmlPath}`);
      if (saved.jsonPath) console.log(`  JSON Report   : ${saved.jsonPath}`);
      console.log('');
    } catch (err) {
      console.error(`\n  Error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    }
  });

program.parseAsync(process.argv);
