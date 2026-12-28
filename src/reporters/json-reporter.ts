import type { AuditReport } from '../types.js';

export function renderJsonReport(report: AuditReport, pretty = true): string {
  return JSON.stringify(report, null, pretty ? 2 : 0);
}
