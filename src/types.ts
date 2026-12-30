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

export type ReportFormat = 'html' | 'json' | 'csv' | 'both' | 'all';

// Normalized finding model enums (kept separate across severity, status, and confidence)
export type FindingSeverity = 'Critical' | 'Serious' | 'Moderate' | 'Minor' | 'Informational';
export type FindingStatus = 'Confirmed' | 'Potential' | 'Needs Review' | 'Unverified' | 'Passed' | 'Skipped';
export type FindingConfidence = 'High' | 'Medium' | 'Low';
export type FindingCategory =
  | 'accessibility'
  | 'viewport'
  | 'images'
  | 'links'
  | 'network'
  | 'performance'
  | 'seo';

export interface NormalizedFinding {
  id: string;
  category: FindingCategory;
  ruleId: string;
  source: string;
  sources?: string[];
  severity: FindingSeverity;
  status: FindingStatus;
  confidence: FindingConfidence;
  title: string;
  description: string;
  selector?: string;
  evidence?: string;
  recommendation: string;
  requiresManualReview: boolean;
  affectedNodesCount?: number;
  wcagCriteria?: string[];
  viewport?: string;
}

export interface FindingsSummary {
  /** Number of unique deduplicated rule-level findings (excludes Passed/Skipped). */
  totalFindings: number;
  /** Number of DOM nodes reported across findings that track node counts (kept separate from rule counts). */
  totalAffectedNodes: number;
  bySeverity: Record<FindingSeverity, number>;
  byStatus: Record<FindingStatus, number>;
  byConfidence: Record<FindingConfidence, number>;
}

export interface ScoringMetadata {
  /** Identifies SitePulse scores as proprietary quality indicators, not WCAG certification. */
  disclaimer: string;
  formula: string;
  weights: Record<CategoryScore['id'], number>;
  includedCategories: CategoryScore['id'][];
  excludedCategories: Array<{ id: CategoryScore['id']; reason: 'skipped' | 'unavailable' }>;
  unverifiedExcludedFromPenalties: boolean;
}

export type ViewportMode = 'smart' | 'device' | 'custom';
export type ViewportOrientation = 'portrait' | 'landscape';

export interface StageTimeoutsConfig {
  navigation?: number;
  accessibility?: number;
  media?: number;
  links?: number;
  seo?: number;
  responsive?: number;
  lighthouse?: number;
  ai?: number;
}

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
  maxViewports?: number;
  waveApiKey?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  includeScreenshots?: boolean;
  timeoutMs?: number;
  stageTimeouts?: StageTimeoutsConfig;
  allowPrivateUrls?: boolean;
  allowedHosts?: string[];
  wcagVersion?: '2.0' | '2.1' | '2.2';
  wcagLevel?: 'A' | 'AA' | 'AAA';
  viewportMode?: ViewportMode;
  viewportWidth?: number;
  viewportHeight?: number;
  viewportOrientation?: ViewportOrientation;
  deviceNames?: string[];
  signal?: AbortSignal;
  maxScanDurationMs?: number;
}

export interface ProgressEvent {
  module: AuditModuleId | 'orchestrator';
  status: 'pending' | 'running' | 'completed' | 'skipped' | 'failed' | 'incomplete';
  message: string;
  progress: number; // 0..100 computed from actual completed stages
  completedStages?: number;
  totalStages?: number;
  elapsedMs?: number;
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
  ruleType?: 'wcag' | 'best-practice';
  nodes: AxeViolationNode[];
  nodeCount: number;
}

export interface AxeAuditResult {
  tool: 'axe-core';
  standard: string;
  wcagVersion?: '2.0' | '2.1' | '2.2';
  conformanceLevel?: 'A' | 'AA' | 'AAA';
  axeVersion?: string;
  tagsUsed?: string[];
  unsupportedTagNotes?: string[];
  excludedObsoleteCriteria?: string[];
  manualVerificationRequirements?: string[];
  untestedSuccessCriteria?: string[];
  complianceDisclaimer?: string;
  passesCount: number;
  incompleteCount: number;
  inapplicableCount: number;
  violationCount: number;
  bestPracticeViolationCount?: number;
  totalAffectedNodes: number;
  impactCounts: Record<'critical' | 'serious' | 'moderate' | 'minor', number>;
  violations: AxeViolation[];
  bestPracticeViolations?: AxeViolation[];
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
  /** Clear engine label: "WebAIM WAVE API" vs "SitePulse Supplemental Accessibility Checks". */
  label?: string;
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
  type:
    | 'horizontal-overflow'
    | 'small-tap-target'
    | 'small-text'
    | 'text-clipping'
    | 'element-overlap'
    | 'fixed-obstruction'
    | 'clipped-element'
    | 'viewport-meta'
    | 'image-overflow';
  severity: ImpactLevel;
  status?: 'Confirmed' | 'Needs Review';
  message: string;
  selector?: string;
  detail?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  viewportLabel?: string;
}

export interface ViewportResult {
  name: string;
  label: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch?: boolean;
  selectionReason?: string;
  deviceName?: string;
  orientation?: ViewportOrientation;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  hasHorizontalOverflow: boolean;
  overflowPx: number;
  smallTapTargetsCount: number;
  smallTextElementsCount: number;
  textClippingCount?: number;
  overlapCount?: number;
  fixedObstructionCount?: number;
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
  mode?: ViewportMode;
  viewports: ViewportResult[];
  failedViewports?: Array<{
    label: string;
    width: number;
    height: number;
    reason: string;
  }>;
  hasViewportMeta: boolean;
  viewportMetaContent: string | null;
  discoveredBreakpoints?: number[];
  stylesheetsInspected?: number;
  stylesheetsInaccessible?: number;
  breakpointDiscoveryNote?: string;
  score: number | null;
  error?: string;
}

export type ImageLoadStatus =
  | 'Loaded'
  | 'Confirmed Broken'
  | 'Pending'
  | 'Lazy Loading Not Triggered'
  | 'Access Blocked'
  | 'Unverified';

export interface ImageIssue {
  type:
    | 'missing-alt'
    | 'empty-alt-check'
    | 'suspicious-alt'
    | 'missing-dimensions'
    | 'broken-image'
    | 'image-pending'
    | 'image-lazy-untriggered'
    | 'image-access-blocked'
    | 'image-unverified'
    | 'legacy-format'
    | 'oversized-dimensions'
    | 'upscaled'
    | 'large-file-size'
    | 'missing-lazy-load'
    | 'lcp-lazy-loading'
    | 'picture-fallback';
  severity: ImpactLevel;
  message: string;
}

export interface ImageItem {
  src: string;
  resolvedSrc: string;
  alt: string | null;
  altStatus: 'present' | 'empty' | 'missing';
  altQualityNote?: string;
  naturalWidth: number;
  naturalHeight: number;
  renderedWidth: number;
  renderedHeight: number;
  hasExplicitDimensions: boolean;
  loadingAttr: string | null;
  decodingAttr?: string | null;
  isLazy?: boolean;
  isBelowFold?: boolean;
  isLikelyLcp?: boolean;
  inPicture?: boolean;
  hasSrcset?: boolean;
  sizesAttr?: string | null;
  format: string;
  contentType: string | null;
  fileSizeBytes: number | null;
  fileSizeFormatted: string;
  isLoaded: boolean;
  loadStatus?: ImageLoadStatus;
  httpStatus?: number | null;
  evidence?: string;
  issues: ImageIssue[];
}

export interface VideoMediaItem {
  src: string | null;
  selector: string;
  hasControls: boolean;
  autoplay: boolean;
  muted: boolean;
  hasCaptionTrack: boolean;
  captionTrackCount: number;
  hasPoster: boolean;
  loadStatus: 'Loaded' | 'Confirmed Broken' | 'Unverified' | 'Pending';
  httpStatus: number | null;
  evidence: string;
  issues: Array<{
    type: 'video-missing-captions' | 'broken-video' | 'video-autoplay' | 'video-missing-controls' | 'video-unverified';
    severity: ImpactLevel;
    status: 'Confirmed' | 'Needs Review' | 'Unverified';
    message: string;
  }>;
}

export interface AudioMediaItem {
  src: string | null;
  selector: string;
  hasControls: boolean;
  autoplay: boolean;
  loadStatus: 'Loaded' | 'Confirmed Broken' | 'Unverified' | 'Pending';
  httpStatus: number | null;
  evidence: string;
  transcriptStatus: 'Manual Review Required';
  issues: Array<{
    type: 'audio-transcript-review' | 'broken-audio' | 'audio-autoplay' | 'audio-missing-controls';
    severity: ImpactLevel;
    status: 'Confirmed' | 'Needs Review' | 'Unverified';
    message: string;
  }>;
}

export interface SvgMediaItem {
  selector: string;
  isHidden: boolean;
  hasAccessibleName: boolean;
  width: number;
  height: number;
}

export interface ImagesAuditResult {
  totalImages: number;
  loadedCount?: number;
  /** Counts ONLY images classified as "Confirmed Broken". */
  brokenCount: number;
  pendingCount?: number;
  lazyNotTriggeredCount?: number;
  blockedCount?: number;
  unverifiedCount?: number;
  missingAltCount: number;
  emptyAltCount: number;
  missingDimensionsCount: number;
  legacyFormatCount: number;
  largeFileCount: number;
  oversizedCount: number;
  totalSizeBytes: number;
  totalSizeFormatted: string;
  formatBreakdown: Record<string, number>;
  pictureCount?: number;
  inlineSvgCount: number;
  inlineSvgMissingTitleCount: number;
  inlineSvgs?: SvgMediaItem[];
  videoCount?: number;
  videosMissingCaptionsCount?: number;
  audioCount?: number;
  audiosNeedingTranscriptCount?: number;
  brokenMediaCount?: number;
  videos?: VideoMediaItem[];
  audios?: AudioMediaItem[];
  images: ImageItem[];
  score: number | null;
  error?: string;
}

export type LinkStatus =
  | 'Working'
  | 'Confirmed Broken'
  | 'Redirected'
  | 'Access Restricted'
  | 'Rate Limited'
  | 'Timed Out'
  | 'Network Error'
  | 'Unverified'
  | 'Skipped';

export interface LinkCheckResult {
  url: string;
  text: string;
  isExternal: boolean;
  status: number | null;
  ok: boolean;
  classification?: LinkStatus;
  redirected: boolean;
  finalUrl?: string;
  redirectChain?: string[];
  retryCount?: number;
  fragmentId?: string;
  fragmentValid?: boolean;
  evidence?: string;
  responseTimeMs: number | null;
  error?: string;
}

export interface ExcludedLinkItem {
  url: string;
  text: string;
  reason: string;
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
  /** Counts ONLY links classified as "Confirmed Broken". */
  brokenLinksCount: number;
  workingLinksCount?: number;
  redirectedLinksCount: number;
  accessRestrictedLinksCount?: number;
  rateLimitedLinksCount?: number;
  timedOutLinksCount?: number;
  networkErrorLinksCount?: number;
  unverifiedLinksCount?: number;
  skippedLinksCount?: number;
  excludedByLimitCount?: number;
  excludedLinks?: ExcludedLinkItem[];
  externalLinksCount: number;
  failedRequestsCount: number;
  consoleErrorsCount: number;
  links: LinkCheckResult[];
  failedRequests: NetworkFailure[];
  consoleErrors: ConsoleErrorItem[];
  score: number | null;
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
  score: number | null;
  error?: string;
}

export type SeoCheckClassification = 'error' | 'warning' | 'opportunity' | 'pass';

export interface SeoCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  classification?: SeoCheckClassification;
  value: string | null;
  recommendation: string;
  details?: string;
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
  classificationCounts?: Record<SeoCheckClassification, number>;
  checks: SeoCheckItem[];
  score: number | null;
  error?: string;
}

export interface AiFixItem {
  id: string;
  category: 'accessibility' | 'viewport' | 'images' | 'links' | 'performance' | 'seo';
  severity: ImpactLevel;
  title: string;
  source: string;
  label?: 'Rule-Based' | 'AI-Assisted';
  status?: FindingStatus;
  confidence?: FindingConfidence;
  selector?: string;
  evidence?: string;
  explanation: string;
  impact: string;
  suggestedFix: string;
  codeSnippet?: string;
  codeLanguage?: 'html' | 'css' | 'javascript' | 'twig';
  drupalTwigSnippet?: string;
  verificationInstructions?: string;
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
  status: 'good' | 'needs-work' | 'poor' | 'skipped' | 'unavailable';
}

export interface AuditReport {
  schemaVersion: '1.0.0' | '1.1.0' | '1.2.0' | '1.3.0' | '1.4.0';
  id: string;
  url: string;
  finalUrl: string;
  pageTitle: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  categoryDurationsMs?: Record<string, number>;
  engineVersions?: {
    sitepulse: string;
    node: string;
    axeCore?: string;
    lighthouse?: string;
    wave?: string;
  };
  scanConfig?: {
    wcagVersion: '2.0' | '2.1' | '2.2';
    wcagLevel: 'A' | 'AA' | 'AAA';
    viewportMode: ViewportMode;
    maxLinks: number;
    maxViewports?: number;
  };
  /** True when one or more enabled categories timed out or could not finish. */
  isPartial?: boolean;
  incompleteCategories?: string[];
  timedOutModules?: string[];
  /** Proprietary SitePulse quality indicator (0–100), or null when no categories are available. Not WCAG certification. */
  overallScore: number | null;
  overallGrade: string;
  categoryScores: CategoryScore[];
  scoringMethodology?: ScoringMetadata;
  summary: {
    totalIssues: number;
    criticalIssues: number;
    seriousIssues: number;
    moderateIssues: number;
    minorIssues: number;
    confirmedIssues?: number;
    potentialIssues?: number;
    needsReviewIssues?: number;
    unverifiedIssues?: number;
    affectedNodesTotal?: number;
    httpStatus: number | null;
  };
  findings?: NormalizedFinding[];
  findingsSummary?: FindingsSummary;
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
  overallScore: number | null;
  overallGrade: string;
  totalIssues: number;
  criticalIssues: number;
  hasHtml: boolean;
  hasJson: boolean;
  hasCsv?: boolean;
}
