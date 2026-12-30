import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AuditHistoryEntry, AuditReport, ReportFormat } from '../types.js';
import { renderCsvReport } from './csv-reporter.js';
import { renderHtmlReport } from './html-reporter.js';
import { renderJsonReport } from './json-reporter.js';

export const DEFAULT_RETENTION_HOURS = 24;
export const DEFAULT_MAX_REPORT_BYTES = 10 * 1024 * 1024; // 10 MB

export interface ReportAccessMetadata {
  id: string;
  createdAt: string;
  expiresAt: string;
  /** SHA-256 hash of the owner access token (never store raw token on disk). */
  tokenHash: string;
  /** Optional SHA-256 hash of a separate revocable read-only share token. */
  shareTokenHash?: string | null;
  shared?: boolean;
  sizeBytes: number;
}

export interface SaveReportOptions {
  retentionHours?: number;
  maxReportBytes?: number;
  /** Optional pre-generated access token (otherwise a fresh 192-bit random token is minted). */
  accessToken?: string;
}

export interface SaveReportResult {
  jsonPath?: string;
  htmlPath?: string;
  csvPath?: string;
  metaPath?: string;
  accessToken: string;
  expiresAt: string;
  sizeBytes: number;
}

export function hashAccessToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generateAccessToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function timingSafeTokenMatch(provided: string | undefined, expectedHash: string | null | undefined): boolean {
  if (!provided || !expectedHash) return false;
  const actualBuf = Buffer.from(hashAccessToken(provided), 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function isValidReportId(id: string): boolean {
  return /^[a-z0-9-]+$/i.test(id) && id.length <= 80;
}

function safeReportFile(absDir: string, filename: string): string {
  const resolved = path.resolve(absDir, filename);
  if (!resolved.startsWith(absDir + path.sep)) {
    throw new Error('Invalid report path');
  }
  return resolved;
}

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmpPath, filePath);
}

/**
 * Enforces maximum serialized report size by gracefully shedding heavy screenshot
 * payloads in order (fullPage -> annotated -> fold) before failing hard.
 */
function enforceReportSizeLimit(report: AuditReport, maxBytes: number): { report: AuditReport; json: string; sizeBytes: number } {
  let json = renderJsonReport(report, true);
  let sizeBytes = Buffer.byteLength(json, 'utf8');
  if (sizeBytes <= maxBytes) return { report, json, sizeBytes };

  // Shallow clone viewports array so caller isn't surprised
  const clone: AuditReport = {
    ...report,
    viewports: report.viewports
      ? { ...report.viewports, viewports: report.viewports.viewports.map((v) => ({ ...v })) }
      : null,
  };

  if (clone.viewports) {
    for (const v of clone.viewports.viewports) delete v.fullPageScreenshotBase64;
    json = renderJsonReport(clone, true);
    sizeBytes = Buffer.byteLength(json, 'utf8');
    if (sizeBytes <= maxBytes) return { report: clone, json, sizeBytes };

    for (const v of clone.viewports.viewports) delete v.annotatedScreenshotBase64;
    json = renderJsonReport(clone, true);
    sizeBytes = Buffer.byteLength(json, 'utf8');
    if (sizeBytes <= maxBytes) return { report: clone, json, sizeBytes };

    for (const v of clone.viewports.viewports) delete v.screenshotBase64;
    json = renderJsonReport(clone, true);
    sizeBytes = Buffer.byteLength(json, 'utf8');
    if (sizeBytes <= maxBytes) return { report: clone, json, sizeBytes };
  }

  // Try compact JSON (no pretty whitespace)
  json = renderJsonReport(clone, false);
  sizeBytes = Buffer.byteLength(json, 'utf8');
  if (sizeBytes <= maxBytes) return { report: clone, json, sizeBytes };

  throw new Error(`Report exceeds maximum allowed size limit (${Math.round(maxBytes / (1024 * 1024))} MB).`);
}

export async function ensureReportsDir(dir: string): Promise<string> {
  const abs = path.resolve(dir);
  await fs.mkdir(abs, { recursive: true, mode: 0o700 });
  return abs;
}

export async function deleteReportFiles(reportsDir: string, id: string): Promise<boolean> {
  if (!isValidReportId(id)) return false;
  const dir = await ensureReportsDir(reportsDir);
  let removed = false;
  for (const ext of ['.json', '.html', '.csv', '.meta.json']) {
    try {
      await fs.unlink(safeReportFile(dir, `${id}${ext}`));
      removed = true;
    } catch {
      // ignore missing files
    }
  }
  return removed;
}

export async function loadReportMetadata(reportsDir: string, id: string): Promise<ReportAccessMetadata | null> {
  if (!isValidReportId(id)) return null;
  const dir = await ensureReportsDir(reportsDir);
  try {
    const raw = await fs.readFile(safeReportFile(dir, `${id}.meta.json`), 'utf8');
    return JSON.parse(raw) as ReportAccessMetadata;
  } catch {
    return null;
  }
}

export async function isReportExpired(meta: ReportAccessMetadata | null): Promise<boolean> {
  if (!meta?.expiresAt) return false;
  return new Date(meta.expiresAt).getTime() <= Date.now();
}

export async function saveAuditReport(
  report: AuditReport,
  reportsDir: string,
  format: ReportFormat = 'both',
  options: SaveReportOptions = {}
): Promise<SaveReportResult> {
  if (!isValidReportId(report.id)) {
    throw new Error('Invalid report identifier');
  }
  const dir = await ensureReportsDir(reportsDir);
  const retentionHours = Math.max(0.001, options.retentionHours ?? Number(process.env.REPORT_RETENTION_HOURS || DEFAULT_RETENTION_HOURS));
  const maxReportBytes = Math.max(16 * 1024, options.maxReportBytes ?? Number(process.env.MAX_REPORT_BYTES || DEFAULT_MAX_REPORT_BYTES));

  const bounded = enforceReportSizeLimit(report, maxReportBytes);
  const accessToken = options.accessToken || generateAccessToken();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + retentionHours * 60 * 60 * 1000).toISOString();

  const out: SaveReportResult = {
    accessToken,
    expiresAt,
    sizeBytes: bounded.sizeBytes,
  };

  if (format === 'json' || format === 'both' || format === 'all') {
    const jsonPath = safeReportFile(dir, `${report.id}.json`);
    await atomicWriteFile(jsonPath, bounded.json);
    out.jsonPath = jsonPath;
  }

  if (format === 'html' || format === 'both' || format === 'all') {
    const htmlPath = safeReportFile(dir, `${report.id}.html`);
    await atomicWriteFile(htmlPath, renderHtmlReport(bounded.report));
    out.htmlPath = htmlPath;
  }

  if (format === 'csv' || format === 'all') {
    const csvPath = safeReportFile(dir, `${report.id}.csv`);
    await atomicWriteFile(csvPath, renderCsvReport(bounded.report));
    out.csvPath = csvPath;
  }

  const meta: ReportAccessMetadata = {
    id: report.id,
    createdAt: createdAt.toISOString(),
    expiresAt,
    tokenHash: hashAccessToken(accessToken),
    shareTokenHash: null,
    shared: false,
    sizeBytes: bounded.sizeBytes,
  };
  const metaPath = safeReportFile(dir, `${report.id}.meta.json`);
  await atomicWriteFile(metaPath, JSON.stringify(meta, null, 2));
  out.metaPath = metaPath;

  return out;
}

export async function verifyReportAccess(
  reportsDir: string,
  id: string,
  providedToken: string | undefined,
  options: { allowLegacyWithoutMeta?: boolean; requireOwner?: boolean } = {}
): Promise<{ ok: boolean; reason?: 'not_found' | 'expired' | 'unauthorized'; role?: 'owner' | 'shared' | 'legacy' }> {
  if (!isValidReportId(id)) return { ok: false, reason: 'not_found' };
  const meta = await loadReportMetadata(reportsDir, id);

  if (!meta) {
    if (options.allowLegacyWithoutMeta) {
      const dir = await ensureReportsDir(reportsDir);
      try {
        await fs.access(safeReportFile(dir, `${id}.json`));
        return { ok: true, role: 'legacy' };
      } catch {
        return { ok: false, reason: 'not_found' };
      }
    }
    return { ok: false, reason: 'not_found' };
  }

  if (await isReportExpired(meta)) {
    await deleteReportFiles(reportsDir, id);
    return { ok: false, reason: 'expired' };
  }

  if (timingSafeTokenMatch(providedToken, meta.tokenHash)) {
    return { ok: true, role: 'owner' };
  }

  if (!options.requireOwner && meta.shared && timingSafeTokenMatch(providedToken, meta.shareTokenHash)) {
    return { ok: true, role: 'shared' };
  }

  return { ok: false, reason: 'unauthorized' };
}

export async function setReportSharing(
  reportsDir: string,
  id: string,
  enabled: boolean
): Promise<{ shared: boolean; shareToken: string | null; expiresAt: string } | null> {
  const meta = await loadReportMetadata(reportsDir, id);
  if (!meta) return null;
  if (await isReportExpired(meta)) {
    await deleteReportFiles(reportsDir, id);
    return null;
  }
  const shareToken = enabled ? generateAccessToken() : null;
  const updated: ReportAccessMetadata = {
    ...meta,
    shared: enabled,
    shareTokenHash: shareToken ? hashAccessToken(shareToken) : null,
  };
  const dir = await ensureReportsDir(reportsDir);
  await atomicWriteFile(safeReportFile(dir, `${id}.meta.json`), JSON.stringify(updated, null, 2));
  return { shared: enabled, shareToken, expiresAt: updated.expiresAt };
}

export async function cleanupExpiredReports(reportsDir: string): Promise<number> {
  const dir = await ensureReportsDir(reportsDir);
  const files = await fs.readdir(dir);
  let deleted = 0;

  for (const file of files) {
    if (!file.endsWith('.meta.json')) continue;
    const id = file.slice(0, -'.meta.json'.length);
    const meta = await loadReportMetadata(dir, id);
    if (meta && (await isReportExpired(meta))) {
      await deleteReportFiles(dir, id);
      deleted++;
    }
  }
  return deleted;
}

export async function listSavedReports(reportsDir: string): Promise<AuditHistoryEntry[]> {
  const dir = await ensureReportsDir(reportsDir);
  const files = await fs.readdir(dir);
  const jsonFiles = files.filter((f) => f.endsWith('.json') && !f.endsWith('.meta.json'));
  const entries: AuditHistoryEntry[] = [];

  for (const file of jsonFiles) {
    try {
      const id = file.slice(0, -5);
      const meta = await loadReportMetadata(dir, id);
      if (meta && (await isReportExpired(meta))) {
        await deleteReportFiles(dir, id);
        continue;
      }
      const raw = await fs.readFile(safeReportFile(dir, file), 'utf8');
      const report = JSON.parse(raw) as AuditReport;
      if (!report.id || !report.url) continue;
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
        hasHtml: files.includes(`${id}.html`),
        hasJson: true,
        hasCsv: files.includes(`${id}.csv`),
      });
    } catch {
      // skip corrupted files
    }
  }

  entries.sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime());
  return entries.slice(0, 50);
}

export async function loadSavedReport(reportsDir: string, id: string): Promise<AuditReport | null> {
  if (!isValidReportId(id)) return null;
  const dir = await ensureReportsDir(reportsDir);
  const meta = await loadReportMetadata(dir, id);
  if (meta && (await isReportExpired(meta))) {
    await deleteReportFiles(dir, id);
    return null;
  }
  try {
    const raw = await fs.readFile(safeReportFile(dir, `${id}.json`), 'utf8');
    return JSON.parse(raw) as AuditReport;
  } catch {
    return null;
  }
}

export async function loadSavedHtmlPath(reportsDir: string, id: string): Promise<string | null> {
  if (!isValidReportId(id)) return null;
  const dir = await ensureReportsDir(reportsDir);
  const meta = await loadReportMetadata(dir, id);
  if (meta && (await isReportExpired(meta))) {
    await deleteReportFiles(dir, id);
    return null;
  }
  const htmlPath = safeReportFile(dir, `${id}.html`);
  try {
    await fs.access(htmlPath);
    return htmlPath;
  } catch {
    const report = await loadSavedReport(dir, id);
    if (!report) return null;
    await atomicWriteFile(htmlPath, renderHtmlReport(report));
    return htmlPath;
  }
}
