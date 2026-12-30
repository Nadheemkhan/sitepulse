export { runFullAudit, DEFAULT_MAX_SCAN_DURATION_MS, DEFAULT_STAGE_TIMEOUTS } from './orchestrator.js';
export { renderCsvReport } from './reporters/csv-reporter.js';
export { renderHtmlReport } from './reporters/html-reporter.js';
export { renderJsonReport } from './reporters/json-reporter.js';
export {
  saveAuditReport,
  listSavedReports,
  loadSavedReport,
  verifyReportAccess,
  setReportSharing,
  deleteReportFiles,
  cleanupExpiredReports,
} from './reporters/storage.js';
export { safeFetch, safeHref, assertSafeTargetUrl, isPrivateOrReservedIp, isLocalOrPrivateUrl } from './utils/url.js';
export { CATEGORY_LABELS, REMEDIATION_LABEL, categoryLabelFor } from './config/categories.js';
export { buildNormalizedFindings, deduplicateFindings, summarizeFindings } from './utils/findings.js';
export { computeWeightedOverallScore, buildScoringMetadata, scoreToGrade, SCORING_DISCLAIMER } from './utils/scoring.js';
export { classifyImageStatus, computeImagesScore } from './auditors/images.js';
export { classifyLinkStatus, computeLinksScore } from './auditors/links-network.js';
export { resolveWcagConfig, validateWcagVersion, validateWcagLevel, SUPPORTED_WCAG_VERSIONS, SUPPORTED_WCAG_LEVELS } from './config/wcag.js';
export {
  validateViewportMode,
  validateCustomViewport,
  validateOrientation,
  validateDeviceNames,
  extractBreakpointsFromMediaTexts,
  buildSmartViewportSpecs,
  DEVICE_PRESETS,
} from './auditors/viewports.js';
export type * from './types.js';
