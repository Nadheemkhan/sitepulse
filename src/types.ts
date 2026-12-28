export type AuditModuleId =
  | 'page-load'
  | 'accessibility-axe'
  | 'accessibility-wave'
  | 'viewports'
  | 'images'
  | 'links-network'
  | 'lighthouse'
  | 'seo'
  | 'ai-remediation';

export type ImpactLevel = 'critical' | 'serious' | 'moderate' | 'minor' | 'info';

export type ReportFormat = 'html' | 'json' | 'both';

export interface AuditOptions {
  url: string;
  skipLighthouse?: boolean;
  skipAi?: boolean;
  skipViewports?: boolean;
  skipImages?: boolean;
  skipLinks?: boolean;
  skipSeo?: boolean;
  skipAxe?: boolean;
  skipWave?: boolean;
  maxLinks?: number;
  waveApiKey?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  includeScreenshots?: boolean;
  timeoutMs?: number;
  allowPrivateUrls?: boolean;
  allowedHosts?: string[];
}

export interface ProgressEvent {
  module: AuditModuleId | 'orchestrator';
  status: 'pending' | 'running' | 'completed' | 'skipped' | 'failed';
  message: string;
  progress: number; // 0..100
  timestamp: string;
}

export interface AxeViolationNode {
  target: string[];
  html: string;
  failureSummary?: string;
}

export interface AxeViolation {
  id: string;
  impact: ImpactLevel;
  description: string;
  help: string;
  helpUrl: string;
  tags: string[];
  wcagCriteria: string[];
  nodes: AxeViolationNode[];
  nodeCount: number;
}

export interface AxeAuditResult {
  tool: 'axe-core';
  standard: 'WCAG 2.2 (A/AA)';
  passesCount: number;
  incompleteCount: number;
  inapplicableCount: number;
  violationCount: number;
  totalAffectedNodes: number;
  impactCounts: Record<'critical' | 'serious' | 'moderate' | 'minor', number>;
  violations: AxeViolation[];
  incomplete: Array<{
    id: string;
    impact: ImpactLevel;
    help: string;
    nodeCount: number;
  }>;
  score: number;
  error?: string;
}

export interface WaveItem {
  id: string;
  category: 'error' | 'contrast' | 'alert' | 'feature' | 'structural' | 'aria';
  description: string;
  count: number;
  selectors?: string[];
  details?: string;
  wcagHint?: string;
}

export interface WaveAuditResult {
  tool: 'wave';
  source: 'wave-api' | 'wave-heuristic-fallback';
  note?: string;
  summary: {
    error: number;
    contrast: number;
    alert: number;
    feature: number;
    structural: number;
    aria: number;
  };
  items: WaveItem[];
  score: number;
  error?: string;
}

export interface ViewportIssue {
  type: 'horizontal-overflow' | 'small-tap-target' | 'small-text' | 'clipped-element' | 'viewport-meta' | 'image-overflow';
  severity: ImpactLevel;
  message: string;
  selector?: string;
  detail?: string;
}

export interface ViewportResult {
  name: 'desktop' | 'tablet' | 'mobile';
  label: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
  isMobile: boolean;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  hasHorizontalOverflow: boolean;
  overflowPx: number;
  smallTapTargetsCount: number;
  smallTextElementsCount: number;
  overflowingElementsCount: number;
  issues: ViewportIssue[];
  screenshotBase64?: string;
  annotatedScreenshotBase64?: string;
  highlightedElementsCount?: number;
  screenshotMimeType?: string;
  fullPageScreenshotBase64?: string;
  score: number;
}

export interface ViewportsAuditResult {
  viewports: ViewportResult[];
  hasViewportMeta: boolean;
  viewportMetaContent: string | null;
  score: number;
  error?: string;
}

export interface ImageIssue {
  type:
    | 'missing-alt'
    | 'empty-alt-check'
    | 'suspicious-alt'
    | 'missing-dimensions'
    | 'broken-image'
    | 'legacy-format'
    | 'oversized-dimensions'
    | 'upscaled'
    | 'large-file-size'
    | 'missing-lazy-load';
  severity: ImpactLevel;
  message: string;
}

export interface ImageItem {
  src: string;
  resolvedSrc: string;
  alt: string | null;
  altStatus: 'present' | 'empty' | 'missing';
  naturalWidth: number;
  naturalHeight: number;
  renderedWidth: number;
  renderedHeight: number;
  hasExplicitDimensions: boolean;
  loadingAttr: string | null;
  format: string;
  contentType: string | null;
  fileSizeBytes: number | null;
  fileSizeFormatted: string;
  isLoaded: boolean;
  issues: ImageIssue[];
}

export interface ImagesAuditResult {
  totalImages: number;
  brokenCount: number;
  missingAltCount: number;
  emptyAltCount: number;
  missingDimensionsCount: number;
  legacyFormatCount: number;
  largeFileCount: number;
  oversizedCount: number;
  totalSizeBytes: number;
  totalSizeFormatted: string;
  formatBreakdown: Record<string, number>;
  inlineSvgCount: number;
  inlineSvgMissingTitleCount: number;
  images: ImageItem[];
  score: number;
  error?: string;
}

export interface LinkCheckResult {
  url: string;
  text: string;
  isExternal: boolean;
  status: number | null;
  ok: boolean;
  redirected: boolean;
  finalUrl?: string;
  responseTimeMs: number | null;
  error?: string;
}

export interface NetworkFailure {
  url: string;
  method: string;
  resourceType: string;
  status: number | null;
  statusText: string;
  errorText?: string;
}

export interface ConsoleErrorItem {
  type: string;
  text: string;
  location?: string;
}

export interface LinksNetworkAuditResult {
  totalLinksFound: number;
  linksChecked: number;
  brokenLinksCount: number;
  redirectedLinksCount: number;
  externalLinksCount: number;
  failedRequestsCount: number;
  consoleErrorsCount: number;
  links: LinkCheckResult[];
  failedRequests: NetworkFailure[];
  consoleErrors: ConsoleErrorItem[];
  score: number;
  error?: string;
}

export interface LighthouseMetric {
  id: string;
  title: string;
  displayValue: string;
  numericValue: number | null;
  score: number | null;
}

export interface LighthouseOpportunity {
  id: string;
  title: string;
  description: string;
  displayValue?: string;
  savingsMs?: number;
  savingsBytes?: number;
  score: number | null;
}

export interface LighthouseAuditResult {
  scores: {
    performance: number | null;
    accessibility: number | null;
    bestPractices: number | null;
    seo: number | null;
  };
  metrics: LighthouseMetric[];
  opportunities: LighthouseOpportunity[];
  diagnostics: Array<{
    id: string;
    title: string;
    displayValue?: string;
    score: number | null;
  }>;
  score: number;
  error?: string;
}

export interface SeoCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  value: string | null;
  recommendation: string;
  category: 'meta' | 'content' | 'social' | 'technical';
}

export interface SeoAuditResult {
  title: string | null;
  metaDescription: string | null;
  canonicalUrl: string | null;
  lang: string | null;
  robots: string | null;
  h1Count: number;
  h1Texts: string[];
  headingOutline: Array<{ level: number; text: string }>;
  openGraph: Record<string, string>;
  twitterCard: Record<string, string>;
  hasFavicon: boolean;
  structuredDataTypes: string[];
  robotsTxtStatus: number | null;
  sitemapXmlStatus: number | null;
  wordCount: number;
  checks: SeoCheckItem[];
  score: number;
  error?: string;
}

export interface AiFixItem {
  id: string;
  category: 'accessibility' | 'viewport' | 'images' | 'links' | 'performance' | 'seo';
  severity: ImpactLevel;
  title: string;
  source: string;
  selector?: string;
  explanation: string;
  impact: string;
  suggestedFix: string;
  codeSnippet?: string;
  wcagOrStandard?: string;
  needsReview?: boolean;
  reviewReason?: string;
}

export interface AiRemediationResult {
  provider: 'gemini' | 'azure-openai' | 'built-in-engine';
  model?: string;
  note?: string;
  executiveSummary: string;
  topPriorities: string[];
  fixes: AiFixItem[];
  error?: string;
}

export interface CategoryScore {
  id: 'accessibility' | 'viewports' | 'images' | 'links' | 'performance' | 'seo';
  label: string;
  score: number | null;
  grade: string;
  status: 'good' | 'needs-work' | 'poor' | 'skipped';
}

export interface AuditReport {
  schemaVersion: '1.0.0';
  id: string;
  url: string;
  finalUrl: string;
  pageTitle: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  overallScore: number;
  overallGrade: string;
  categoryScores: CategoryScore[];
  summary: {
    totalIssues: number;
    criticalIssues: number;
    seriousIssues: number;
    moderateIssues: number;
    minorIssues: number;
    httpStatus: number | null;
  };
  accessibility: {
    axe: AxeAuditResult | null;
    wave: WaveAuditResult | null;
  };
  viewports: ViewportsAuditResult | null;
  images: ImagesAuditResult | null;
  linksNetwork: LinksNetworkAuditResult | null;
  lighthouse: LighthouseAuditResult | null;
  seo: SeoAuditResult | null;
  aiRemediation: AiRemediationResult | null;
  errors: Array<{ module: string; message: string }>;
}

export interface AuditHistoryEntry {
  id: string;
  url: string;
  pageTitle: string;
  completedAt: string;
  durationMs: number;
  overallScore: number;
  overallGrade: string;
  totalIssues: number;
  criticalIssues: number;
  hasHtml: boolean;
  hasJson: boolean;
}
