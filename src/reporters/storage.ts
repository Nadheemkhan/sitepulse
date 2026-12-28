import fs from 'node:fs/promises';
import path from 'node:path';
import type { AuditHistoryEntry, AuditReport, ReportFormat } from '../types.js';
import { renderHtmlReport } from './html-reporter.js';
import { renderJsonReport } from './json-reporter.js';

export async function ensureReportsDir(dir: string): Promise<string> {
  const abs = path.resolve(dir);
  await fs.mkdir(abs, { recursive: true });
  return abs;
}

export async function saveAuditReport(
  report: AuditReport,
  reportsDir: string,
  format: ReportFormat = 'both'
): Promise<{ jsonPath?: string; htmlPath?: string }> {
  const dir = await ensureReportsDir(reportsDir);
  const out: { jsonPath?: string; htmlPath?: string } = {};

  if (format === 'json' || format === 'both') {
    const jsonPath = path.join(dir, `${report.id}.json`);
    await fs.writeFile(jsonPath, renderJsonReport(report, true), 'utf8');
    out.jsonPath = jsonPath;
  }

  if (format === 'html' || format === 'both') {
    const htmlPath = path.join(dir, `${report.id}.html`);
    await fs.writeFile(htmlPath, renderHtmlReport(report), 'utf8');
    out.htmlPath = htmlPath;
  }

  return out;
}

export async function listSavedReports(reportsDir: string): Promise<AuditHistoryEntry[]> {
  const dir = await ensureReportsDir(reportsDir);
  const files = await fs.readdir(dir);
  const jsonFiles = files.filter((f) => f.endsWith('.json'));
  const entries: AuditHistoryEntry[] = [];

  for (const file of jsonFiles) {
    try {
      const id = file.slice(0, -5);
      const raw = await fs.readFile(path.join(dir, file), 'utf8');
      const report = JSON.parse(raw) as AuditReport;
      if (!report.id || !report.url) continue;
      const hasHtml = files.includes(`${id}.html`);
      entries.push({
        id: report.id,
        url: report.url,
        pageTitle: report.pageTitle || report.url,
        completedAt: report.completedAt,
        durationMs: report.durationMs,
        overallScore: report.overallScore,
        overallGrade: report.overallGrade,
        totalIssues: report.summary?.totalIssues ?? 0,
        criticalIssues: report.summary?.criticalIssues ?? 0,
        hasHtml,
        hasJson: true,
      });
    } catch {
      // skip corrupted files
    }
  }

  entries.sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime());
  return entries.slice(0, 50);
}

export async function loadSavedReport(reportsDir: string, id: string): Promise<AuditReport | null> {
  if (!/^[a-z0-9-]+$/i.test(id)) return null;
  const dir = await ensureReportsDir(reportsDir);
  try {
    const raw = await fs.readFile(path.join(dir, `${id}.json`), 'utf8');
    return JSON.parse(raw) as AuditReport;
  } catch {
    return null;
  }
}

export async function loadSavedHtmlPath(reportsDir: string, id: string): Promise<string | null> {
  if (!/^[a-z0-9-]+$/i.test(id)) return null;
  const dir = await ensureReportsDir(reportsDir);
  const htmlPath = path.join(dir, `${id}.html`);
  try {
    await fs.access(htmlPath);
    return htmlPath;
  } catch {
    // Regenerate HTML from JSON if missing
    const report = await loadSavedReport(reportsDir, id);
    if (!report) return null;
    await fs.writeFile(htmlPath, renderHtmlReport(report), 'utf8');
    return htmlPath;
  }
}
