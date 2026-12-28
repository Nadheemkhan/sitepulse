import type { AiFixItem, AiRemediationResult, AuditReport, ImpactLevel } from '../types.js';
import { truncateText } from '../utils/url.js';

interface PlaybookEntry {
  explanation: string;
  impact: string;
  suggestedFix: string;
  codeSnippet: string;
  needsReview?: boolean;
  reviewReason?: string;
}

const AXE_PLAYBOOK: Record<string, PlaybookEntry> = {
  'image-alt': {
    explanation: 'Images without an alt attribute cannot be described to screen reader users or shown as fallback text when loading fails.',
    impact: 'Blind and low-vision users miss critical visual information; search engines also lose image context.',
    suggestedFix: 'Add concise, descriptive alt text describing the image’s purpose. Use alt="" only for purely decorative graphics.',
    codeSnippet: `<img src="hero.webp" alt="Describe what this image conveys" width="800" height="500" />`,
    needsReview: true,
    reviewReason: 'Replace the placeholder alt text based on whether the image conveys meaning or is purely decorative.',
  },
  'color-contrast': {
    explanation: 'Foreground text does not have sufficient luminance contrast against its background (minimum 4.5:1 for normal text, 3:1 for large text).',
    impact: 'Users with low vision, color blindness, or reading in bright sunlight struggle to read the content.',
    suggestedFix: 'Darken the text color or lighten the background until the contrast ratio meets WCAG AA (4.5:1+).',
    codeSnippet: `/* Before: #94a3b8 on #ffffff (~2.5:1 - fails) */\n/* After:  #475569 on #ffffff (~7.5:1 - passes AAA) */\n.muted-text { color: #475569; }`,
  },
  'label': {
    explanation: 'A form input lacks a programmatically associated <label>, aria-label, or aria-labelledby attribute.',
    impact: 'Screen readers announce only "edit text" with no context about what the user should enter.',
    suggestedFix: 'Associate a visible <label for="input-id"> element with every form field.',
    codeSnippet: `<label for="email">Work email</label>\n<input id="email" name="email" type="email" autocomplete="email" />`,
    needsReview: true,
    reviewReason: 'Confirm the label matches the actual field purpose and preserves your form layout.',
  },
  'link-name': {
    explanation: 'An anchor (<a>) element has no discernible text or accessible label (commonly icon-only links).',
    impact: 'Assistive tech users hear "link" with no destination or purpose.',
    suggestedFix: 'Add descriptive visible text or an aria-label attribute to icon-only links, and hide decorative icons with aria-hidden="true".',
    codeSnippet: `<a href="https://github.com/org/repo" aria-label="Describe link destination">\n  <svg aria-hidden="true">...</svg>\n</a>`,
    needsReview: true,
    reviewReason: 'The correct accessible name depends on the link’s actual destination.',
  },
  'button-name': {
    explanation: 'A <button> element lacks visible text or an accessible label.',
    impact: 'Screen reader and voice-control users cannot tell what action clicking the button triggers.',
    suggestedFix: 'Provide clear button text or an aria-label describing the action, and add aria-hidden="true" to decorative icons.',
    codeSnippet: `<button type="button" aria-label="Describe button action">\n  <svg aria-hidden="true">...</svg>\n</button>`,
    needsReview: true,
    reviewReason: 'Replace the placeholder aria-label with the button’s real action (e.g., "Next slide", "Close dialog").',
  },
  'html-has-lang': {
    explanation: 'The <html> root element is missing a valid lang attribute.',
    impact: 'Screen readers cannot select the correct pronunciation ruleset for the page language.',
    suggestedFix: 'Add a BCP 47 language code to the opening <html> tag.',
    codeSnippet: `<html lang="en">`,
  },
  'document-title': {
    explanation: 'The page is missing a descriptive <title> element inside <head>.',
    impact: 'Screen readers announce the raw URL first, and browser tabs and search results lose clarity.',
    suggestedFix: 'Add a concise, unique <title> tag that identifies both the page and site.',
    codeSnippet: `<head>\n  <title>Pricing Plans — Brand Name</title>\n</head>`,
  },
  'landmark-one-main': {
    explanation: 'The document lacks a primary <main> landmark region.',
    impact: 'Keyboard and screen reader users cannot quickly jump past repeated navigation to core content.',
    suggestedFix: 'Wrap the primary page content in a single <main> element.',
    codeSnippet: `<header>...</header>\n<main id="main-content">\n  <h1>Page Heading</h1>\n  ...\n</main>\n<footer>...</footer>`,
  },
  'heading-order': {
    explanation: 'Heading levels skip one or more tiers (for example, jumping from <h1> directly to <h3>).',
    impact: 'Breaks the logical document outline used by screen reader heading navigation.',
    suggestedFix: 'Keep heading ranks strictly sequential (h1 → h2 → h3) and control visual size with CSS.',
    codeSnippet: `<h1>Overview</h1>\n<h2 class="text-sm">Key Metrics</h2>`,
  },
  'target-size': {
    explanation: 'Interactive controls are smaller than the WCAG 2.2 minimum target size of 24×24 CSS pixels.',
    impact: 'Users with motor impairments or on touchscreens frequently mis-tap small controls.',
    suggestedFix: 'Increase button/link padding so hit areas are at least 24×24px (ideally 44×44px on mobile).',
    codeSnippet: `.icon-btn {\n  min-width: 44px;\n  min-height: 44px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n}`,
  },
  'region': {
    explanation: 'Some visible content is placed outside semantic HTML5/ARIA landmark regions.',
    impact: 'Screen reader users navigating by landmarks may miss orphaned content.',
    suggestedFix: 'Place all page content inside <header>, <nav>, <main>, <aside>, or <footer>.',
    codeSnippet: `<main>\n  <section aria-labelledby="intro-heading">\n    <h2 id="intro-heading">Introduction</h2>\n  </section>\n</main>`,
  },
};

function buildDeterministicFixes(report: Omit<AuditReport, 'aiRemediation'>): AiFixItem[] {
  const fixes: AiFixItem[] = [];
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  // 1. axe-core WCAG 2.2 violations
  if (report.accessibility.axe) {
    for (const v of report.accessibility.axe.violations.slice(0, 10)) {
      const playbook = AXE_PLAYBOOK[v.id];
      fixes.push({
        id: nextId('axe'),
        category: 'accessibility',
        severity: v.impact,
        title: v.help,
        source: `axe-core (${v.id})`,
        selector: v.nodes[0]?.target.join(' '),
        explanation: playbook?.explanation || v.description,
        impact: playbook?.impact || `Affects ${v.nodeCount} element(s) on the page under ${v.wcagCriteria.join(', ') || 'WCAG 2.2 / best practices'}.`,
        suggestedFix: playbook?.suggestedFix || (v.nodes[0]?.failureSummary || `Review and remediate per axe guidance: ${v.helpUrl}`),
        codeSnippet: playbook?.codeSnippet || v.nodes[0]?.html,
        wcagOrStandard: v.wcagCriteria.join(', ') || 'WCAG 2.2',
        needsReview: playbook?.needsReview,
        reviewReason: playbook?.reviewReason,
      });
    }
  }

  // 2. WAVE errors & contrast not already covered by axe
  if (report.accessibility.wave) {
    const waveErrors = report.accessibility.wave.items.filter((i) => i.category === 'error' || i.category === 'contrast');
    for (const item of waveErrors.slice(0, 5)) {
      const dup = fixes.some(
        (f) =>
          (item.id === 'alt_missing' && f.source.includes('image-alt')) ||
          (item.id === 'contrast' && f.source.includes('color-contrast')) ||
          (item.id === 'label_missing' && f.source.includes('(label)')) ||
          (item.id === 'lang_missing' && f.source.includes('html-has-lang')) ||
          (item.id === 'button_empty' && f.source.includes('button-name')) ||
          (item.id === 'link_empty' && f.source.includes('link-name'))
      );
      if (dup) continue;
      const needsReview = ['alt_missing', 'alt_suspicious', 'label_missing', 'button_empty', 'link_empty'].includes(item.id);
      fixes.push({
        id: nextId('wave'),
        category: 'accessibility',
        severity: item.category === 'error' ? 'serious' : 'moderate',
        title: `${item.description} (${item.count})`,
        source: `WAVE (${item.id})`,
        selector: item.selectors?.[0],
        explanation: `WAVE flagged ${item.count} occurrence(s) of "${item.description}"${item.details ? `: ${item.details}` : ''}.`,
        impact: 'Degrades assistive technology compatibility and WCAG 2.2 conformance.',
        suggestedFix: 'Inspect the affected elements and update semantic HTML, ARIA attributes, or contrast ratios.',
        wcagOrStandard: item.wcagHint || 'WCAG 2.2',
        needsReview,
        reviewReason: needsReview ? 'Verify the correct accessible label or alt text based on the element’s actual purpose.' : undefined,
      });
    }
  }

  // 3. Viewport issues
  if (report.viewports) {
    for (const vp of report.viewports.viewports) {
      for (const issue of vp.issues) {
        if (issue.type === 'horizontal-overflow') {
          fixes.push({
            id: nextId('vp'),
            category: 'viewport',
            severity: issue.severity,
            title: `Fix horizontal overflow on ${vp.label}`,
            source: `Viewport (${vp.name})`,
            selector: issue.detail || undefined,
            explanation: issue.message,
            impact: 'Causes awkward side-scrolling on smaller screens and degrades mobile UX and Core Web Vitals.',
            suggestedFix: 'Identify the exact overflowing element and replace fixed widths with max-width: 100% and min-width: 0 on flex/grid children. Avoid applying overflow-x: hidden to body/html, which masks real layout defects.',
            codeSnippet: `/* Investigate the overflowing container & flex/grid children */\n.content-container {\n  max-width: 100%;\n  min-width: 0;\n  box-sizing: border-box;\n}\nimg, video, svg { max-width: 100%; height: auto; }\npre, table { display: block; max-width: 100%; overflow-x: auto; }`,
            wcagOrStandard: 'WCAG 1.4.10 Reflow',
            needsReview: true,
            reviewReason: 'Check the highlighted element in the Viewports screenshot before changing layout widths; do not hide overflow globally with overflow-x: hidden.',
          });
        } else if (issue.type === 'viewport-meta') {
          fixes.push({
            id: nextId('vp'),
            category: 'viewport',
            severity: 'critical',
            title: 'Add responsive viewport meta tag',
            source: 'Viewport (mobile)',
            explanation: issue.message,
            impact: 'Mobile browsers zoom out to emulate a desktop viewport, making text unreadable without pinch-zoom.',
            suggestedFix: 'Add the standard responsive viewport meta tag inside <head>.',
            codeSnippet: `<meta name="viewport" content="width=device-width, initial-scale=1.0" />`,
            wcagOrStandard: 'Mobile Usability',
          });
        } else if (issue.type === 'small-tap-target' && vp.name === 'mobile') {
          fixes.push({
            id: nextId('vp'),
            category: 'viewport',
            severity: 'serious',
            title: `Enlarge small tap targets on mobile (${vp.smallTapTargetsCount})`,
            source: 'Viewport (mobile)',
            selector: issue.selector,
            explanation: issue.message,
            impact: 'Users on touch devices struggle to tap controls accurately, failing WCAG 2.2 Target Size.',
            suggestedFix: 'Apply minimum 44×44px touch targets (at minimum 24×24px) via padding or min-width/min-height.',
            codeSnippet: `button, a.btn { min-height: 44px; min-width: 44px; padding: 10px 14px; }`,
            wcagOrStandard: 'WCAG 2.2 SC 2.5.8',
          });
        }
      }
    }
  }

  // 4. Images
  if (report.images) {
    if (report.images.brokenCount > 0) {
      const broken = report.images.images.find((i) => !i.isLoaded);
      fixes.push({
        id: nextId('img'),
        category: 'images',
        severity: 'critical',
        title: `Repair ${report.images.brokenCount} broken image(s)`,
        source: 'Image Auditor',
        selector: broken?.src,
        explanation: 'One or more <img> tags failed to load or returned zero natural dimensions.',
        impact: 'Broken visuals reduce trust and leave empty gaps in the layout.',
        suggestedFix: 'Verify the image URL, asset build path, CORS headers, and add fallback error handling if needed.',
      });
    }
    if (report.images.missingDimensionsCount > 0) {
      fixes.push({
        id: nextId('img'),
        category: 'images',
        severity: 'moderate',
        title: `Set explicit width & height on ${report.images.missingDimensionsCount} image(s)`,
        source: 'Image Auditor',
        explanation: 'Images missing intrinsic width and height attributes cause the browser to reflow the page once loaded.',
        impact: 'Increases Cumulative Layout Shift (CLS), hurting both reading experience and Lighthouse score.',
        suggestedFix: 'Add width and height attributes matching natural aspect ratio, paired with CSS height: auto.',
        codeSnippet: `<img src="banner.webp" alt="Product overview" width="1200" height="630" style="max-width:100%;height:auto;" />`,
        wcagOrStandard: 'Core Web Vitals (CLS)',
      });
    }
    if (report.images.legacyFormatCount > 0 || report.images.largeFileCount > 0) {
      fixes.push({
        id: nextId('img'),
        category: 'images',
        severity: report.images.largeFileCount > 0 ? 'serious' : 'minor',
        title: 'Optimize heavy / legacy image formats to WebP or AVIF',
        source: 'Image Auditor',
        explanation: `Found ${report.images.legacyFormatCount} legacy-format image(s) and ${report.images.largeFileCount} oversized payload(s) (>250 KB). Total image weight is ${report.images.totalSizeFormatted}.`,
        impact: 'Large images delay Largest Contentful Paint (LCP) and consume unnecessary bandwidth.',
        suggestedFix: 'Serve compressed WebP/AVIF via <picture> and provide responsive srcset widths.',
        codeSnippet: `<picture>\n  <source srcset="hero-800.avif 800w, hero-1400.avif 1400w" type="image/avif" />\n  <source srcset="hero-800.webp 800w, hero-1400.webp 1400w" type="image/webp" />\n  <img src="hero-800.jpg" alt="Hero visual" width="1400" height="700" loading="lazy" />\n</picture>`,
        wcagOrStandard: 'Core Web Vitals (LCP)',
      });
    }
  }

  // 5. Links & network
  if (report.linksNetwork) {
    if (report.linksNetwork.brokenLinksCount > 0) {
      const sample = report.linksNetwork.links.filter((l) => !l.ok).slice(0, 3);
      fixes.push({
        id: nextId('link'),
        category: 'links',
        severity: 'critical',
        title: `Fix ${report.linksNetwork.brokenLinksCount} broken link(s)`,
        source: 'Link Checker',
        selector: sample.map((s) => `${s.url} (${s.status ?? s.error})`).join(', '),
        explanation: 'Crawled hyperlinks returned HTTP 4xx/5xx errors or failed to connect.',
        impact: 'Creates dead ends for visitors, harms brand credibility, and wastes search engine crawl budget.',
        suggestedFix: 'Update broken URLs to valid destinations, add 301 redirects for moved pages, or remove obsolete links.',
      });
    }
    if (report.linksNetwork.failedRequestsCount > 0) {
      const sample = report.linksNetwork.failedRequests[0];
      fixes.push({
        id: nextId('net'),
        category: 'links',
        severity: 'serious',
        title: `Resolve ${report.linksNetwork.failedRequestsCount} failed network request(s)`,
        source: 'Network Monitor',
        selector: sample ? `${sample.method} ${truncateText(sample.url, 80)} (${sample.status ?? sample.errorText})` : undefined,
        explanation: 'Browser requests for page assets or API calls failed during load.',
        impact: 'Missing stylesheets, scripts, fonts, or API data can break interactivity or page styling.',
        suggestedFix: 'Check server routes, CDN asset paths, CORS policies, and remove references to retired third-party scripts.',
      });
    }
  }

  // 6. Lighthouse opportunities
  if (report.lighthouse) {
    for (const opp of report.lighthouse.opportunities.slice(0, 4)) {
      fixes.push({
        id: nextId('lh'),
        category: 'performance',
        severity: (opp.score ?? 100) < 50 ? 'serious' : 'moderate',
        title: opp.title,
        source: `Lighthouse (${opp.id})`,
        explanation: opp.description,
        impact: opp.displayValue || (opp.savingsMs ? `Potential savings of ~${opp.savingsMs}ms.` : 'Impacts page load speed and responsiveness.'),
        suggestedFix: `Address "${opp.title}" by deferring non-critical assets, compressing payloads, or tightening cache headers.`,
        wcagOrStandard: 'Lighthouse Performance',
      });
    }
  }

  // 7. SEO failures
  if (report.seo) {
    const failChecks = report.seo.checks.filter((c) => c.status === 'fail');
    for (const chk of failChecks.slice(0, 5)) {
      let snippet: string | undefined;
      if (chk.id === 'seo-description') {
        snippet = `<meta name="description" content="Concise 120–160 character summary of what this page offers." />`;
      } else if (chk.id === 'seo-og') {
        snippet = `<meta property="og:title" content="Page Title" />\n<meta property="og:description" content="Social preview summary" />\n<meta property="og:image" content="https://example.com/og-image.png" />`;
      } else if (chk.id === 'seo-title') {
        snippet = `<title>Primary Topic — Brand Name</title>`;
      } else if (chk.id === 'seo-h1') {
        snippet = `<h1>Clear Primary Heading Describing This Page</h1>`;
      }
      fixes.push({
        id: nextId('seo'),
        category: 'seo',
        severity: 'moderate',
        title: `Missing ${chk.label}`,
        source: `SEO Auditor (${chk.id})`,
        explanation: chk.recommendation,
        impact: 'Reduces search engine visibility, snippet quality, or social link previews.',
        suggestedFix: chk.recommendation,
        codeSnippet: snippet,
        wcagOrStandard: 'Technical SEO',
        needsReview: ['seo-title', 'seo-description', 'seo-h1', 'seo-og'].includes(chk.id),
        reviewReason: 'Customize the placeholder copy to accurately reflect this page’s content.',
      });
    }
  }

  const rank: Record<ImpactLevel, number> = { critical: 0, serious: 1, moderate: 2, minor: 3, info: 4 };
  fixes.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return fixes;
}

function buildExecutiveSummary(report: Omit<AuditReport, 'aiRemediation'>, fixes: AiFixItem[]): {
  summary: string;
  priorities: string[];
} {
  const crit = fixes.filter((f) => f.severity === 'critical').length;
  const ser = fixes.filter((f) => f.severity === 'serious').length;
  const summary =
    fixes.length === 0
      ? `This audit of ${report.url} achieved a strong overall score of ${report.overallScore}/100 (${report.overallGrade}) with no critical or major issues detected across the enabled checks.`
      : `Audited ${report.url} with an overall score of ${report.overallScore}/100 (${report.overallGrade}). Identified ${crit} critical and ${ser} serious remediation item(s) across accessibility, responsive UI, images, links, performance, and SEO. Prioritize the highest-severity fixes below for the fastest user-experience and compliance gains.`;

  const priorities = fixes.slice(0, 4).map((f) => `${f.title} (${f.category.toUpperCase()} — ${f.severity})`);
  return { summary, priorities };
}

function buildAuditPrompt(report: Omit<AuditReport, 'aiRemediation'>): string {
  const compactContext = {
    url: report.url,
    overallScore: report.overallScore,
    overallGrade: report.overallGrade,
    categoryScores: report.categoryScores,
    axeViolations: report.accessibility.axe?.violations.slice(0, 10).map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      wcag: v.wcagCriteria,
      nodeCount: v.nodeCount,
      sampleHtml: v.nodes[0]?.html,
      selector: v.nodes[0]?.target.join(' '),
    })),
    waveSummary: report.accessibility.wave?.summary,
    viewportIssues: report.viewports?.viewports.map((vp) => ({
      name: vp.name,
      overflowPx: vp.overflowPx,
      smallTapTargets: vp.smallTapTargetsCount,
      issues: vp.issues.map((i) => i.message),
    })),
    imagesSummary: report.images
      ? {
          total: report.images.totalImages,
          broken: report.images.brokenCount,
          missingAlt: report.images.missingAltCount,
          missingDimensions: report.images.missingDimensionsCount,
          legacyFormat: report.images.legacyFormatCount,
          largeFiles: report.images.largeFileCount,
          totalSize: report.images.totalSizeFormatted,
        }
      : null,
    linksSummary: report.linksNetwork
      ? {
          brokenLinks: report.linksNetwork.links.filter((l) => !l.ok).slice(0, 6),
          failedRequests: report.linksNetwork.failedRequests.slice(0, 5),
        }
      : null,
    lighthouseScores: report.lighthouse?.scores,
    lighthouseOpportunities: report.lighthouse?.opportunities.slice(0, 6),
    seoFailures: report.seo?.checks.filter((c) => c.status !== 'pass').slice(0, 8),
  };

  return `You are a principal web accessibility (WCAG 2.2), performance, UI, and SEO engineer.
Analyze this automated website audit JSON and return STRICT JSON ONLY (no markdown fences) matching this exact schema:
{
  "executiveSummary": "2-3 clear sentences summarizing site health, biggest risks, and immediate impact",
  "topPriorities": ["priority 1", "priority 2", "priority 3", "priority 4"],
  "fixes": [
    {
      "category": "accessibility|viewport|images|links|performance|seo",
      "severity": "critical|serious|moderate|minor",
      "title": "short action-oriented title",
      "source": "e.g. axe-core (color-contrast)",
      "selector": "optional css selector or url",
      "explanation": "plain-English root cause explanation",
      "impact": "who is affected and why it matters",
      "suggestedFix": "step-by-step concrete remediation (never advise overflow-x: hidden as a fix for horizontal overflow)",
      "codeSnippet": "copy-pasteable HTML/CSS/JS fix snippet",
      "wcagOrStandard": "e.g. WCAG 2.2 SC 1.4.3 or Core Web Vitals",
      "needsReview": true,
      "reviewReason": "brief note when a developer should confirm the exact label, alt text, or layout change"
    }
  ]
}
Include up to 12 highest-impact fixes. Tailor code snippets to the real findings.
Audit data:
${JSON.stringify(compactContext)}`;
}

function parseAiJson(
  rawText: string,
  report: Omit<AuditReport, 'aiRemediation'>,
  baselineFixes: AiFixItem[],
  meta: { provider: 'gemini' | 'azure-openai'; model: string; note: string }
): AiRemediationResult {
  const cleanJson = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const parsed = JSON.parse(cleanJson) as {
    executiveSummary?: string;
    topPriorities?: string[];
    fixes?: Array<Partial<AiFixItem>>;
  };

  const parsedFixes: AiFixItem[] = (parsed.fixes || []).map((f, idx) => ({
    id: `ai-${idx + 1}`,
    category: (['accessibility', 'viewport', 'images', 'links', 'performance', 'seo'].includes(String(f.category))
      ? f.category
      : 'accessibility') as AiFixItem['category'],
    severity: (['critical', 'serious', 'moderate', 'minor', 'info'].includes(String(f.severity))
      ? f.severity
      : 'moderate') as ImpactLevel,
    title: f.title || 'Recommended fix',
    source: f.source || (meta.provider === 'azure-openai' ? 'Azure OpenAI' : 'Gemini AI'),
    selector: f.selector,
    explanation: f.explanation || '',
    impact: f.impact || '',
    suggestedFix: f.suggestedFix || '',
    codeSnippet: f.codeSnippet,
    wcagOrStandard: f.wcagOrStandard,
    needsReview: Boolean(f.needsReview),
    reviewReason: f.reviewReason,
  }));

  const fallbackSummary = buildExecutiveSummary(report, baselineFixes);

  return {
    provider: meta.provider,
    model: meta.model,
    note: meta.note,
    executiveSummary: parsed.executiveSummary || fallbackSummary.summary,
    topPriorities: Array.isArray(parsed.topPriorities) && parsed.topPriorities.length > 0
      ? parsed.topPriorities.slice(0, 5)
      : fallbackSummary.priorities,
    fixes: parsedFixes.length > 0 ? parsedFixes : baselineFixes,
  };
}

async function callAzureOpenAi(
  report: Omit<AuditReport, 'aiRemediation'>,
  baselineFixes: AiFixItem[],
  config: { endpoint: string; apiKey: string; deployment: string; apiVersion: string }
): Promise<AiRemediationResult> {
  const base = config.endpoint.replace(/\/+$/, '');
  const url = `${base}/openai/deployments/${encodeURIComponent(config.deployment)}/chat/completions?api-version=${encodeURIComponent(config.apiVersion)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'api-key': config.apiKey,
      },
      signal: controller.signal,
      body: JSON.stringify({
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'You are a principal web accessibility, responsive UI, performance, and SEO engineer. Respond strictly with valid JSON.' },
          { role: 'user', content: buildAuditPrompt(report) },
        ],
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Azure OpenAI HTTP ${res.status}: ${truncateText(body, 180)}`);
    }

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawText = payload.choices?.[0]?.message?.content;
    if (!rawText) throw new Error('Azure OpenAI returned empty content.');

    return parseAiJson(rawText, report, baselineFixes, {
      provider: 'azure-openai',
      model: config.deployment,
      note: `Explanations and code fixes generated via Azure OpenAI (${config.deployment}).`,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function callGemini(
  report: Omit<AuditReport, 'aiRemediation'>,
  baselineFixes: AiFixItem[],
  apiKey: string,
  model: string
): Promise<AiRemediationResult> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts: [{ text: buildAuditPrompt(report) }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Gemini API HTTP ${res.status}: ${truncateText(body, 180)}`);
    }

    const payload = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = payload.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) throw new Error('Gemini API returned empty content.');

    return parseAiJson(rawText, report, baselineFixes, {
      provider: 'gemini',
      model,
      note: `Explanations and code fixes generated live via Google Gemini (${model}).`,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function runAiRemediation(
  report: Omit<AuditReport, 'aiRemediation'>,
  options: { geminiApiKey?: string; geminiModel?: string } = {}
): Promise<AiRemediationResult> {
  const baselineFixes = buildDeterministicFixes(report);
  const { summary, priorities } = buildExecutiveSummary(report, baselineFixes);

  // 1. Prefer Azure OpenAI when configured (enterprise-approved endpoint)
  const azureEndpoint = (process.env.AZURE_OPENAI_ENDPOINT ?? '').trim();
  const azureApiKey = (process.env.AZURE_OPENAI_API_KEY ?? '').trim();
  const azureDeployment = (process.env.AZURE_OPENAI_DEPLOYMENT ?? '').trim();
  const azureApiVersion = (process.env.AZURE_OPENAI_API_VERSION ?? '2024-10-21').trim();

  if (azureEndpoint && azureApiKey && azureDeployment) {
    try {
      return await callAzureOpenAi(report, baselineFixes, {
        endpoint: azureEndpoint,
        apiKey: azureApiKey,
        deployment: azureDeployment,
        apiVersion: azureApiVersion,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        provider: 'built-in-engine',
        note: `Azure OpenAI call failed (${msg}); generated fixes using the built-in remediation engine.`,
        executiveSummary: summary,
        topPriorities: priorities,
        fixes: baselineFixes,
        error: msg,
      };
    }
  }

  // 2. Otherwise use Google Gemini when configured
  const apiKey = (options.geminiApiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  const model = (options.geminiModel ?? process.env.GEMINI_MODEL ?? 'gemini-2.5-flash').trim();

  if (apiKey) {
    try {
      return await callGemini(report, baselineFixes, apiKey, model);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        provider: 'built-in-engine',
        note: `Gemini API call failed (${msg}); generated fixes using the built-in remediation engine.`,
        executiveSummary: summary,
        topPriorities: priorities,
        fixes: baselineFixes,
        error: msg,
      };
    }
  }

  // 3. Zero-key built-in remediation engine
  return {
    provider: 'built-in-engine',
    note: 'Using the built-in WCAG 2.2 / performance / SEO remediation engine (no API key required). Set GEMINI_API_KEY or AZURE_OPENAI_* to enable live LLM explanations.',
    executiveSummary: summary,
    topPriorities: priorities,
    fixes: baselineFixes,
  };
}
