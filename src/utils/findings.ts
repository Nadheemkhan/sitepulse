import type {
  AxeAuditResult,
  FindingConfidence,
  FindingSeverity,
  FindingStatus,
  FindingsSummary,
  ImagesAuditResult,
  ImpactLevel,
  LighthouseAuditResult,
  LinksNetworkAuditResult,
  NormalizedFinding,
  SeoAuditResult,
  ViewportsAuditResult,
  WaveAuditResult,
} from '../types.js';

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  Critical: 0,
  Serious: 1,
  Moderate: 2,
  Minor: 3,
  Informational: 4,
};

const STATUS_RANK: Record<FindingStatus, number> = {
  Confirmed: 0,
  'Needs Review': 1,
  Potential: 2,
  Unverified: 3,
  Skipped: 4,
  Passed: 5,
};

const CONFIDENCE_RANK: Record<FindingConfidence, number> = {
  High: 0,
  Medium: 1,
  Low: 2,
};

export function mapImpactToSeverity(impact: ImpactLevel | undefined): FindingSeverity {
  switch (impact) {
    case 'critical':
      return 'Critical';
    case 'serious':
      return 'Serious';
    case 'moderate':
      return 'Moderate';
    case 'minor':
      return 'Minor';
    default:
      return 'Informational';
  }
}

/**
 * Canonical rule aliases so overlapping findings from axe-core, WAVE,
 * Images, Viewports, Network, and SEO engines merge into a single record
 * instead of inflating defect counts.
 */
const CANONICAL_RULE_MAP: Record<string, string> = {
  // Accessibility alt text
  'image-alt': 'missing-image-alt',
  'alt_missing': 'missing-image-alt',
  'missing-alt': 'missing-image-alt',
  'alt_suspicious': 'suspicious-image-alt',
  'suspicious-alt': 'suspicious-image-alt',
  // Color contrast
  'color-contrast': 'color-contrast',
  'contrast': 'color-contrast',
  // Form labels
  'label': 'missing-form-label',
  'label_missing': 'missing-form-label',
  // Accessible names
  'button-name': 'empty-button',
  'button_empty': 'empty-button',
  'link-name': 'empty-link',
  'link_empty': 'empty-link',
  // Document language & title
  'html-has-lang': 'missing-html-lang',
  'lang_missing': 'missing-html-lang',
  'seo-lang': 'missing-html-lang',
  'document-title': 'missing-document-title',
  'title_invalid': 'missing-document-title',
  'seo-title': 'missing-document-title',
  // Landmarks & headings
  'landmark-one-main': 'missing-main-landmark',
  'region_missing': 'missing-main-landmark',
  'heading-order': 'skipped-heading-level',
  'heading_skipped': 'skipped-heading-level',
  'seo-headings': 'skipped-heading-level',
  'page-has-heading-one': 'missing-h1',
  'h1_missing': 'missing-h1',
  'seo-h1': 'missing-h1',
  // Mobile viewport meta
  'meta-viewport': 'missing-viewport-meta',
  'seo-viewport': 'missing-viewport-meta',
  'viewport-meta': 'missing-viewport-meta',
  // Touch target size
  'target-size': 'small-tap-target',
  'small-tap-target': 'small-tap-target',
};

function canonicalKeyFor(finding: NormalizedFinding): string {
  const canonicalRule = CANONICAL_RULE_MAP[finding.ruleId] || finding.ruleId;
  // Network/link/image URL-scoped findings deduplicate per resource URL (normalized without trailing whitespace)
  if (canonicalRule === 'confirmed-broken-image' || canonicalRule === 'failed-request' || canonicalRule === 'confirmed-broken-link') {
    const resource = (finding.selector || finding.evidence || '').trim().toLowerCase();
    // Broken image + 404/410 image network request share one defect key
    if (canonicalRule === 'confirmed-broken-image' || canonicalRule === 'failed-request') {
      return `resource-failure::${resource}`;
    }
    return `${canonicalRule}::${resource}`;
  }
  return canonicalRule;
}

export function deduplicateFindings(findings: NormalizedFinding[]): NormalizedFinding[] {
  const merged = new Map<string, NormalizedFinding>();

  for (const item of findings) {
    const key = canonicalKeyFor(item);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        ...item,
        sources: item.sources ? Array.from(new Set(item.sources)) : [item.source],
      });
      continue;
    }

    const sources = Array.from(new Set([...(existing.sources || [existing.source]), item.source, ...(item.sources || [])]));
    const severity =
      SEVERITY_RANK[item.severity] < SEVERITY_RANK[existing.severity] ? item.severity : existing.severity;
    const status =
      STATUS_RANK[item.status] < STATUS_RANK[existing.status] ? item.status : existing.status;
    const confidence =
      CONFIDENCE_RANK[item.confidence] < CONFIDENCE_RANK[existing.confidence] ? item.confidence : existing.confidence;

    // Preserve the most specific non-empty selector and keep node counts max'd (NOT summed across duplicate engines!)
    const selector = existing.selector || item.selector;
    const affectedNodesCount =
      existing.affectedNodesCount !== undefined || item.affectedNodesCount !== undefined
        ? Math.max(existing.affectedNodesCount ?? 0, item.affectedNodesCount ?? 0)
        : undefined;

    const evidenceParts = [existing.evidence, item.evidence].filter(
      (part): part is string => Boolean(part && part.trim())
    );
    const uniqueEvidence = Array.from(new Set(evidenceParts)).join(' | ');

    // Prefer Confirmed/High-confidence primary description & recommendation
    const preferIncoming =
      CONFIDENCE_RANK[item.confidence] < CONFIDENCE_RANK[existing.confidence] ||
      ((existing.source.startsWith('WAVE') || existing.source.startsWith('SitePulse Supplemental')) && item.source === 'axe-core');

    merged.set(key, {
      ...existing,
      source: preferIncoming ? item.source : existing.source,
      sources,
      severity,
      status,
      confidence,
      title: preferIncoming ? item.title : existing.title,
      description: preferIncoming ? item.description : existing.description,
      selector,
      evidence: uniqueEvidence || undefined,
      recommendation: preferIncoming ? item.recommendation : existing.recommendation,
      requiresManualReview: existing.requiresManualReview || item.requiresManualReview,
      affectedNodesCount,
    });
  }

  return Array.from(merged.values()).sort(
    (a, b) =>
      STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence]
  );
}

export interface FindingBuildInput {
  axe: AxeAuditResult | null;
  wave: WaveAuditResult | null;
  viewports: ViewportsAuditResult | null;
  images: ImagesAuditResult | null;
  linksNetwork: LinksNetworkAuditResult | null;
  lighthouse: LighthouseAuditResult | null;
  seo: SeoAuditResult | null;
}

export function buildNormalizedFindings(input: FindingBuildInput): NormalizedFinding[] {
  const raw: NormalizedFinding[] = [];
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  // 1. axe-core violations (rule-level, affectedNodesCount kept strictly separate)
  if (input.axe) {
    for (const v of input.axe.violations) {
      raw.push({
        id: nextId('f-axe'),
        category: 'accessibility',
        ruleId: v.id,
        source: 'axe-core',
        severity: mapImpactToSeverity(v.impact),
        status: 'Confirmed',
        confidence: 'High',
        title: v.help,
        description: v.description,
        selector: v.nodes[0]?.target.join(' '),
        evidence: `${v.nodeCount} affected node(s)${v.wcagCriteria.length ? `; ${v.wcagCriteria.join(', ')}` : ''}`,
        recommendation: v.nodes[0]?.failureSummary || `Remediate per axe-core guidance: ${v.helpUrl}`,
        requiresManualReview: ['image-alt', 'label', 'button-name', 'link-name'].includes(v.id),
        affectedNodesCount: v.nodeCount,
        wcagCriteria: v.wcagCriteria.length ? v.wcagCriteria : undefined,
      });
    }
    for (const inc of input.axe.incomplete) {
      raw.push({
        id: nextId('f-axe-inc'),
        category: 'accessibility',
        ruleId: `incomplete-${inc.id}`,
        source: 'axe-core',
        severity: mapImpactToSeverity(inc.impact),
        status: 'Needs Review',
        confidence: 'Low',
        title: inc.help,
        description: 'Automated check could not conclusively determine pass or fail.',
        evidence: `${inc.nodeCount} node(s) flagged incomplete by axe-core`,
        recommendation: 'Manually inspect the flagged elements to confirm WCAG compliance.',
        requiresManualReview: true,
        affectedNodesCount: inc.nodeCount,
      });
    }
  }

  // 2. WAVE API or SitePulse Supplemental Accessibility Checks
  if (input.wave) {
    const isApi = input.wave.source === 'wave-api';
    const engineLabel = input.wave.label || (isApi ? 'WebAIM WAVE API' : 'SitePulse Supplemental Accessibility Checks');
    for (const item of input.wave.items) {
      if (item.category === 'feature' || item.category === 'structural' || item.category === 'aria') {
        continue; // informational features/landmarks are not defects
      }
      const status: FindingStatus =
        item.category === 'error'
          ? isApi ? 'Confirmed' : 'Potential'
          : 'Needs Review';
      const severity: FindingSeverity =
        item.category === 'error' ? 'Serious' : item.category === 'contrast' ? 'Moderate' : 'Minor';
      raw.push({
        id: nextId('f-wave'),
        category: 'accessibility',
        ruleId: item.id,
        source: engineLabel,
        severity,
        status,
        confidence: isApi ? 'High' : item.category === 'contrast' ? 'Low' : 'Medium',
        title: item.description,
        description: item.details || item.description,
        selector: item.selectors?.[0],
        evidence: `${item.count} occurrence(s)${item.wcagHint ? `; ${item.wcagHint}` : ''}`,
        recommendation: 'Inspect affected elements and update semantics, labels, or contrast ratios.',
        requiresManualReview: status !== 'Confirmed',
        affectedNodesCount: item.count,
        wcagCriteria: item.wcagHint ? [item.wcagHint] : undefined,
      });
    }
  }

  // 3. Viewports (Responsive & Visual Quality)
  if (input.viewports) {
    for (const vp of input.viewports.viewports) {
      for (const issue of vp.issues) {
        const isOverflow = issue.type === 'horizontal-overflow' || issue.type === 'image-overflow';
        const isReviewOnly =
          issue.status === 'Needs Review' ||
          issue.type === 'small-text' ||
          issue.type === 'text-clipping' ||
          issue.type === 'element-overlap' ||
          issue.type === 'fixed-obstruction';
        const dims = `${issue.viewportWidth ?? vp.width}×${issue.viewportHeight ?? vp.height}`;
        raw.push({
          id: nextId('f-vp'),
          category: 'viewport',
          ruleId: issue.type === 'horizontal-overflow' ? `horizontal-overflow-${vp.name}` : issue.type,
          source: `Responsive (${dims})`,
          severity: mapImpactToSeverity(issue.severity),
          status: isReviewOnly ? 'Needs Review' : 'Confirmed',
          confidence: isOverflow || issue.type === 'viewport-meta' ? 'High' : isReviewOnly ? 'Low' : 'Medium',
          title: `${vp.label}: ${issue.type.replace(/-/g, ' ')}`,
          description: issue.message,
          selector: issue.selector || issue.detail,
          evidence: `viewport=${dims}${issue.detail ? `; ${issue.detail}` : ''}`,
          viewport: dims,
          wcagCriteria:
            issue.type === 'horizontal-overflow' || issue.type === 'image-overflow'
              ? ['WCAG 1.4.10']
              : issue.type === 'small-tap-target'
                ? ['WCAG 2.5.8']
                : undefined,
          recommendation: isOverflow
            ? 'Replace fixed widths with max-width: 100% and min-width: 0 on flex/grid children. Avoid hiding overflow with overflow-x: hidden.'
            : issue.type === 'viewport-meta'
              ? 'Ensure <meta name="viewport" content="width=device-width, initial-scale=1.0" /> without disabling zoom.'
              : issue.type === 'fixed-obstruction'
                ? 'Reduce height of fixed/sticky banners or headers so primary content remains accessible.'
                : 'Inspect at the reported viewport size and adjust spacing, wrapping, or hit areas.',
          requiresManualReview: isOverflow || isReviewOnly,
        });
      }
    }
  }

  // 4. Images (distinguishing Confirmed Broken vs Pending vs Lazy Not Triggered vs Access Blocked vs Unverified)
  if (input.images) {
    for (const img of input.images.images) {
      const status = img.loadStatus ?? (img.isLoaded ? 'Loaded' : 'Unverified');
      const imgUrlKey = img.resolvedSrc || img.src;

      if (status === 'Confirmed Broken') {
        raw.push({
          id: nextId('f-img'),
          category: 'images',
          ruleId: 'confirmed-broken-image',
          source: 'Image Auditor',
          severity: 'Critical',
          status: 'Confirmed',
          confidence: 'High',
          title: `Broken image: ${img.src}`,
          description: 'Image failed to load with verified broken evidence.',
          selector: imgUrlKey,
          evidence: img.evidence || `HTTP ${img.httpStatus ?? 'unknown'}; naturalWidth=0`,
          recommendation: 'Fix the image path/URL, confirm asset deployment, or remove the broken reference.',
          requiresManualReview: false,
          affectedNodesCount: 1,
        });
      } else if (status === 'Access Blocked') {
        raw.push({
          id: nextId('f-img'),
          category: 'images',
          ruleId: `image-access-blocked::${imgUrlKey.toLowerCase()}`,
          source: 'Image Auditor',
          severity: 'Informational',
          status: 'Unverified',
          confidence: 'Medium',
          title: `Image access blocked: ${img.src}`,
          description: 'Image request was restricted (401/403/429 or WAF), so load status could not be confirmed broken.',
          selector: imgUrlKey,
          evidence: img.evidence || `HTTP ${img.httpStatus ?? 'unknown'}`,
          recommendation: 'Check hotlink protection, signed URLs, or WAF rules before treating as broken.',
          requiresManualReview: true,
          affectedNodesCount: 1,
        });
      } else if (status === 'Pending') {
        raw.push({
          id: nextId('f-img'),
          category: 'images',
          ruleId: `image-pending::${imgUrlKey.toLowerCase()}`,
          source: 'Image Auditor',
          severity: 'Informational',
          status: 'Unverified',
          confidence: 'Low',
          title: `Image still pending: ${img.src}`,
          description: 'Image had not finished loading before the audit wait window elapsed.',
          selector: imgUrlKey,
          evidence: img.evidence || 'complete=false after wait timeout',
          recommendation: 'Re-run with a longer timeout or verify slow CDN response times.',
          requiresManualReview: true,
          affectedNodesCount: 1,
        });
      } else if (status === 'Lazy Loading Not Triggered') {
        raw.push({
          id: nextId('f-img'),
          category: 'images',
          ruleId: `image-lazy-untriggered::${imgUrlKey.toLowerCase()}`,
          source: 'Image Auditor',
          severity: 'Informational',
          status: 'Skipped',
          confidence: 'Medium',
          title: `Lazy image not triggered: ${img.src}`,
          description: 'Off-screen lazy-loaded image was never requested by the browser during initial load.',
          selector: imgUrlKey,
          evidence: img.evidence || `loading=${img.loadingAttr || 'lazy/data-src'}; below fold`,
          recommendation: 'Scroll or visually inspect below-the-fold content to verify lazy asset loading.',
          requiresManualReview: false,
          affectedNodesCount: 1,
        });
      } else if (status === 'Unverified') {
        raw.push({
          id: nextId('f-img'),
          category: 'images',
          ruleId: `image-unverified::${imgUrlKey.toLowerCase()}`,
          source: 'Image Auditor',
          severity: 'Informational',
          status: 'Unverified',
          confidence: 'Low',
          title: `Image unverified: ${img.src}`,
          description: 'Could not verify whether this image loaded cleanly or failed permanently.',
          selector: imgUrlKey,
          evidence: img.evidence || 'No conclusive HTTP 200/404/410 evidence available',
          recommendation: 'Verify asset availability in a normal browser session.',
          requiresManualReview: true,
          affectedNodesCount: 1,
        });
      }

      for (const issue of img.issues) {
        if (
          issue.type === 'broken-image' ||
          issue.type === 'image-pending' ||
          issue.type === 'image-lazy-untriggered' ||
          issue.type === 'image-access-blocked' ||
          issue.type === 'image-unverified' ||
          issue.type === 'missing-lazy-load' ||
          issue.type === 'empty-alt-check'
        ) {
          continue;
        }
        raw.push({
          id: nextId('f-img-iss'),
          category: 'images',
          ruleId: issue.type,
          source: 'Image Auditor',
          severity: mapImpactToSeverity(issue.severity),
          status: issue.type === 'suspicious-alt' ? 'Needs Review' : 'Confirmed',
          confidence: issue.type === 'missing-alt' || issue.type === 'missing-dimensions' ? 'High' : 'Medium',
          title: issue.message,
          description: issue.message,
          selector: imgUrlKey,
          evidence: `format=${img.format}; size=${img.fileSizeFormatted}; natural=${img.naturalWidth}x${img.naturalHeight}; rendered=${img.renderedWidth}x${img.renderedHeight}`,
          recommendation:
            issue.type === 'missing-alt'
              ? 'Add descriptive alt text or alt="" if purely decorative.'
              : issue.type === 'suspicious-alt'
                ? 'Replace generic or filename-like alt text with a concise description of the image’s purpose, or alt="" if decorative.'
                : issue.type === 'missing-dimensions'
                  ? 'Set explicit width and height attributes matching the image aspect ratio.'
                  : issue.type === 'lcp-lazy-loading'
                    ? 'Remove loading="lazy" from likely above-the-fold LCP images and consider fetchpriority="high".'
                    : 'Optimize image dimensions and consider modern WebP/AVIF formats.',
          requiresManualReview: issue.type === 'missing-alt' || issue.type === 'suspicious-alt' || issue.type === 'lcp-lazy-loading',
          wcagCriteria: issue.type === 'missing-alt' || issue.type === 'suspicious-alt' ? ['WCAG 1.1.1'] : undefined,
          affectedNodesCount: 1,
        });
      }
    }

    for (const v of input.images.videos || []) {
      for (const issue of v.issues) {
        raw.push({
          id: nextId('f-vid'),
          category: 'images',
          ruleId: issue.type,
          source: 'Media & Asset Quality',
          severity: mapImpactToSeverity(issue.severity),
          status: issue.status,
          confidence: issue.type === 'broken-video' ? 'High' : 'Medium',
          title: issue.type.replace(/-/g, ' '),
          description: issue.message,
          selector: v.selector,
          evidence: v.evidence,
          recommendation:
            issue.type === 'video-missing-captions'
              ? 'Add a WebVTT <track kind="captions"> for speech/dialogue and manually verify caption accuracy.'
              : issue.type === 'broken-video'
                ? 'Verify the video source URL, MIME type, and codec compatibility.'
                : 'Review autoplay and playback control accessibility.',
          requiresManualReview: issue.status !== 'Confirmed',
          wcagCriteria:
            issue.type === 'video-missing-captions'
              ? ['WCAG 1.2.2']
              : issue.type === 'video-autoplay'
                ? ['WCAG 1.4.2', 'WCAG 2.2.2']
                : undefined,
          affectedNodesCount: 1,
        });
      }
    }

    for (const a of input.images.audios || []) {
      for (const issue of a.issues) {
        raw.push({
          id: nextId('f-aud'),
          category: 'images',
          ruleId: issue.type,
          source: 'Media & Asset Quality',
          severity: mapImpactToSeverity(issue.severity),
          status: issue.status,
          confidence: issue.type === 'broken-audio' ? 'High' : 'Medium',
          title: issue.type.replace(/-/g, ' '),
          description: issue.message,
          selector: a.selector,
          evidence: a.evidence,
          recommendation:
            issue.type === 'audio-transcript-review'
              ? 'Provide a linked or expandable text transcript for audio-only content (verify manually).'
              : issue.type === 'broken-audio'
                ? 'Verify the audio source URL and supported format.'
                : 'Ensure accessible playback/pause controls exist.',
          requiresManualReview: issue.status !== 'Confirmed',
          wcagCriteria: issue.type === 'audio-transcript-review' ? ['WCAG 1.2.1'] : issue.type === 'audio-autoplay' ? ['WCAG 1.4.2'] : undefined,
          affectedNodesCount: 1,
        });
      }
    }
  }

  // 5. Links & Network
  if (input.linksNetwork) {
    for (const link of input.linksNetwork.links) {
      const cls = link.classification ?? (link.ok ? (link.redirected ? 'Redirected' : 'Working') : 'Unverified');
      if (cls === 'Working') continue;

      if (cls === 'Confirmed Broken') {
        raw.push({
          id: nextId('f-link'),
          category: 'links',
          ruleId: 'confirmed-broken-link',
          source: 'Link Checker',
          severity: 'Critical',
          status: 'Confirmed',
          confidence: 'High',
          title: `Broken link: ${link.text}`,
          description: `Destination returned confirmed broken status (${link.status ?? link.error}).`,
          selector: link.url,
          evidence: link.evidence || `HTTP ${link.status ?? 'N/A'}`,
          recommendation: 'Update the link to a valid URL, add a 301 redirect, or remove the link.',
          requiresManualReview: false,
          affectedNodesCount: 1,
        });
      } else if (cls === 'Redirected') {
        raw.push({
          id: nextId('f-link'),
          category: 'links',
          ruleId: `redirected-link::${link.url.toLowerCase()}`,
          source: 'Link Checker',
          severity: 'Informational',
          status: 'Confirmed',
          confidence: 'High',
          title: `Redirected link: ${link.text}`,
          description: `Link redirected to ${link.finalUrl || 'another URL'}.`,
          selector: link.url,
          evidence: link.evidence || `HTTP ${link.status} -> ${link.finalUrl}`,
          recommendation: 'Consider updating the href directly to the final destination URL to avoid extra hops.',
          requiresManualReview: false,
          affectedNodesCount: 1,
        });
      } else if (cls === 'Access Restricted' || cls === 'Rate Limited' || cls === 'Timed Out' || cls === 'Network Error' || cls === 'Unverified') {
        raw.push({
          id: nextId('f-link'),
          category: 'links',
          ruleId: `link-${cls.toLowerCase().replace(/\s+/g, '-')}::${link.url.toLowerCase()}`,
          source: 'Link Checker',
          severity: cls === 'Access Restricted' || cls === 'Rate Limited' ? 'Informational' : 'Minor',
          status: 'Unverified',
          confidence: cls === 'Timed Out' ? 'Low' : 'Medium',
          title: `${cls}: ${link.text}`,
          description: `Link could not be confirmed working or broken (${cls}).`,
          selector: link.url,
          evidence: link.evidence || link.error || `HTTP ${link.status ?? 'N/A'}`,
          recommendation:
            cls === 'Access Restricted'
              ? 'Verify manually in a browser; many sites block automated link checkers (401/403).'
              : cls === 'Rate Limited'
                ? 'Target rate-limited the checker (429). Re-check later or lower concurrency.'
                : 'Retry verification; transient timeouts or network errors are not counted as confirmed broken links.',
          requiresManualReview: true,
          affectedNodesCount: 1,
        });
      } else if (cls === 'Skipped') {
        raw.push({
          id: nextId('f-link'),
          category: 'links',
          ruleId: `link-skipped::${link.url.toLowerCase()}`,
          source: 'Link Checker',
          severity: 'Informational',
          status: 'Skipped',
          confidence: 'High',
          title: `Skipped link: ${link.text}`,
          description: link.evidence || 'Skipped by security policy or scan configuration.',
          selector: link.url,
          evidence: link.evidence,
          recommendation: 'No action required unless you intended to scan this host.',
          requiresManualReview: false,
          affectedNodesCount: 1,
        });
      }
    }

    for (const req of input.linksNetwork.failedRequests) {
      const isConfirmedFailure = req.status === 404 || req.status === 410;
      const isRestricted = req.status === 401 || req.status === 403 || req.status === 429;
      raw.push({
        id: nextId('f-net'),
        category: 'network',
        ruleId: isConfirmedFailure ? 'failed-request' : `network-unverified::${req.url.toLowerCase()}`,
        source: 'Network Monitor',
        severity: isConfirmedFailure ? 'Serious' : isRestricted ? 'Informational' : 'Minor',
        status: isConfirmedFailure ? 'Confirmed' : 'Unverified',
        confidence: isConfirmedFailure ? 'High' : 'Medium',
        title: `Failed ${req.resourceType} request (${req.status ?? req.errorText ?? 'error'})`,
        description: `${req.method} ${req.url} returned ${req.status ?? req.errorText ?? 'network failure'}.`,
        selector: req.url,
        evidence: `status=${req.status ?? 'null'}; text=${req.statusText}; type=${req.resourceType}`,
        recommendation: isConfirmedFailure
          ? 'Verify the requested asset/endpoint URL and restore or remove the broken reference.'
          : 'Confirm whether this request failure is caused by WAF/CORS/transient network conditions.',
        requiresManualReview: !isConfirmedFailure,
        affectedNodesCount: 1,
      });
    }
  }

  // 6. Lighthouse opportunities
  if (input.lighthouse) {
    for (const opp of input.lighthouse.opportunities) {
      raw.push({
        id: nextId('f-lh'),
        category: 'performance',
        ruleId: opp.id,
        source: 'Lighthouse',
        severity: (opp.score ?? 100) < 50 ? 'Serious' : 'Moderate',
        status: 'Potential',
        confidence: 'Medium',
        title: opp.title,
        description: opp.description,
        evidence: opp.displayValue || (opp.savingsMs ? `Est. savings ~${opp.savingsMs}ms` : undefined),
        recommendation: `Optimize "${opp.title}" to improve loading and responsiveness metrics.`,
        requiresManualReview: false,
      });
    }
  }

  // 7. SEO Essentials
  if (input.seo) {
    for (const chk of input.seo.checks) {
      const cls = chk.classification ?? (chk.status === 'fail' ? 'error' : chk.status === 'warn' ? 'warning' : 'pass');
      if (cls === 'pass') continue;
      raw.push({
        id: nextId('f-seo'),
        category: 'seo',
        ruleId: chk.id,
        source: 'SEO Essentials',
        severity: cls === 'error' ? 'Moderate' : cls === 'warning' ? 'Minor' : 'Informational',
        status: cls === 'error' ? 'Confirmed' : cls === 'warning' ? 'Needs Review' : 'Potential',
        confidence: cls === 'error' ? 'High' : 'Medium',
        title: `${cls === 'error' ? 'Missing' : cls === 'opportunity' ? 'Opportunity:' : 'Review'} ${chk.label}`,
        description: chk.recommendation,
        evidence: chk.value || 'Missing',
        recommendation: chk.recommendation,
        requiresManualReview: cls !== 'error' || ['seo-title', 'seo-description', 'seo-h1'].includes(chk.id),
      });
    }
  }

  return deduplicateFindings(raw);
}

export function summarizeFindings(findings: NormalizedFinding[]): FindingsSummary {
  const bySeverity: Record<FindingSeverity, number> = {
    Critical: 0,
    Serious: 0,
    Moderate: 0,
    Minor: 0,
    Informational: 0,
  };
  const byStatus: Record<FindingStatus, number> = {
    Confirmed: 0,
    Potential: 0,
    'Needs Review': 0,
    Unverified: 0,
    Passed: 0,
    Skipped: 0,
  };
  const byConfidence: Record<FindingConfidence, number> = {
    High: 0,
    Medium: 0,
    Low: 0,
  };

  let totalFindings = 0;
  let totalAffectedNodes = 0;

  for (const f of findings) {
    byStatus[f.status]++;
    if (f.status === 'Passed' || f.status === 'Skipped') continue;
    totalFindings++;
    bySeverity[f.severity]++;
    byConfidence[f.confidence]++;
    if (typeof f.affectedNodesCount === 'number' && Number.isFinite(f.affectedNodesCount)) {
      totalAffectedNodes += f.affectedNodesCount;
    }
  }

  return {
    totalFindings,
    totalAffectedNodes,
    bySeverity,
    byStatus,
    byConfidence,
  };
}
