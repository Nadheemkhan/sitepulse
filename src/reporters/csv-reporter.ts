import { categoryLabelFor } from '../config/categories.js';
import type { AuditReport } from '../types.js';

function csvCell(value: unknown): string {
  let str = String(value ?? '');
  // Neutralize spreadsheet formula injection (CSV injection)
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function formatEngineVersions(report: AuditReport): string {
  const parts: string[] = [];
  if (report.engineVersions) {
    parts.push(`sitepulse=${report.engineVersions.sitepulse}`);
    parts.push(`node=${report.engineVersions.node}`);
    if (report.engineVersions.axeCore) parts.push(`axe-core=${report.engineVersions.axeCore}`);
    if (report.engineVersions.lighthouse) parts.push(`lighthouse=${report.engineVersions.lighthouse}`);
    if (report.engineVersions.wave) parts.push(`wave=${report.engineVersions.wave}`);
  } else {
    if (report.accessibility?.axe?.axeVersion) parts.push(`axe-core=${report.accessibility.axe.axeVersion}`);
    if (report.accessibility?.wave?.label) parts.push(`wave=${report.accessibility.wave.label}`);
    if (report.lighthouse) parts.push('lighthouse=included');
  }
  return parts.join('; ');
}

function formatAuditCategories(report: AuditReport): string {
  if (!report.categoryScores?.length) return '';
  return report.categoryScores
    .map((c) => `${c.label}: ${c.score === null ? (c.status === 'unavailable' ? 'N/A' : 'Skipped') : c.score}`)
    .join('; ');
}

function formatViewportsTested(report: AuditReport): string {
  if (!report.viewports?.viewports?.length) return '';
  return report.viewports.viewports.map((v) => `${v.label} [${v.width}x${v.height}]`).join('; ');
}

function formatScanErrors(report: AuditReport): string {
  if (!report.errors?.length) return '';
  return report.errors.map((e) => `${e.module}: ${e.message}`).join(' | ');
}

function formatFixSummary(report: AuditReport, selector?: string | null, ruleId?: string, category?: string): string {
  const fixes = report.aiRemediation?.fixes;
  if (!fixes?.length) return '';
  const match = fixes.find(
    (fx) =>
      (selector && fx.selector && fx.selector === selector) ||
      (ruleId && fx.title.toLowerCase().includes(ruleId.toLowerCase())) ||
      (category && fx.category === category && selector && fx.evidence?.includes(selector))
  );
  return match ? `${match.suggestedFix}${match.needsReview ? ' [Review required]' : ''}` : '';
}

function formatEngineSource(raw: string): string {
  const norm = raw.toLowerCase();
  if (norm === 'wave-api') return 'WebAIM WAVE API';
  if (norm === 'wave-heuristic-fallback' || norm === 'wave-heuristic') {
    return 'SitePulse Supplemental Accessibility Checks';
  }
  if (norm === 'axe' || norm === 'axe-core') return 'axe-core';
  if (norm === 'lighthouse') return 'Lighthouse';
  return raw;
}

export function renderCsvReport(report: AuditReport): string {
  const headers = [
    'Report ID',
    'Scanned URL',
    'Scan Timestamp',
    'WCAG Version',
    'WCAG Level',
    'Testing Mode',
    'Viewports Tested',
    'Audit Categories',
    'Engine Versions',
    'Finding ID',
    'Category',
    'Severity',
    'Status',
    'Confidence',
    'Rule ID',
    'Engine Source',
    'Title',
    'Description',
    'Selector',
    'Evidence',
    'WCAG Criteria',
    'Viewport',
    'Affected Nodes',
    'Requires Manual Review',
    'Suggested Fix',
    'Scan Errors',
  ];

  const reportId = report.id;
  const scannedUrl = report.finalUrl || report.url;
  const timestamp = report.completedAt || report.startedAt || '';
  const wcagVersion = report.scanConfig?.wcagVersion || report.accessibility?.axe?.wcagVersion || '';
  const wcagLevel = report.scanConfig?.wcagLevel || report.accessibility?.axe?.conformanceLevel || '';
  const testingMode = report.scanConfig?.viewportMode || report.viewports?.mode || '';
  const viewportsTested = formatViewportsTested(report);
  const auditCategories = formatAuditCategories(report);
  const engineVersions = formatEngineVersions(report);
  const scanErrors = formatScanErrors(report);

  const metaCols = [
    reportId,
    scannedUrl,
    timestamp,
    wcagVersion,
    wcagLevel,
    testingMode,
    viewportsTested,
    auditCategories,
    engineVersions,
  ];

  const rows: string[] = [headers.map(csvCell).join(',')];

  if (report.findings && report.findings.length > 0) {
    for (const f of report.findings) {
      const sourceLabel = (f.sources?.length ? f.sources : [f.source]).map(formatEngineSource).join('; ');
      const suggestedFix = formatFixSummary(report, f.selector, f.ruleId, f.category) || f.recommendation;
      rows.push(
        [
          ...metaCols,
          f.id,
          categoryLabelFor(f.category),
          f.severity,
          f.status,
          f.confidence,
          f.ruleId,
          sourceLabel,
          f.title,
          f.description,
          f.selector ?? '',
          f.evidence ?? '',
          f.wcagCriteria?.join('; ') ?? '',
          f.viewport ?? '',
          f.affectedNodesCount ?? '',
          f.requiresManualReview ? 'Yes' : 'No',
          suggestedFix,
          scanErrors,
        ]
          .map(csvCell)
          .join(',')
      );
    }
  } else if (report.accessibility?.axe?.violations?.length) {
    // Fallback for legacy reports without normalized findings
    for (const v of report.accessibility.axe.violations) {
      rows.push(
        [
          ...metaCols,
          v.id,
          categoryLabelFor('accessibility'),
          v.impact,
          'Confirmed',
          'High',
          v.id,
          'axe-core',
          v.help,
          v.description,
          v.nodes[0]?.target.join(' ') ?? '',
          `nodes=${v.nodeCount}`,
          v.wcagCriteria.join('; '),
          '',
          v.nodeCount,
          'No',
          v.helpUrl,
          scanErrors,
        ]
          .map(csvCell)
          .join(',')
      );
    }
  } else {
    // Always export at least one metadata/status row (including partial scan errors if present)
    rows.push(
      [
        ...metaCols,
        '',
        '',
        'Informational',
        report.errors?.length ? 'Unverified' : 'Passed',
        'High',
        report.errors?.length ? 'scan-errors' : 'no-findings',
        'SitePulse',
        report.errors?.length ? 'Scan completed with partial module error(s)' : 'No findings recorded',
        report.errors?.length
          ? 'One or more audit modules encountered errors; see Scan Errors column.'
          : 'Zero automated findings were recorded. Manual WCAG review is still required.',
        '',
        '',
        '',
        '',
        0,
        'Yes',
        report.errors?.length ? 'Review errors and re-run affected audit categories.' : '',
        scanErrors,
      ]
        .map(csvCell)
        .join(',')
    );
  }

  return rows.join('\r\n') + '\r\n';
}
