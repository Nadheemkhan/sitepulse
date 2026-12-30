import type { Page } from 'playwright-core';
import type { SeoAuditResult, SeoCheckItem } from '../types.js';
import { clampScore } from '../utils/scoring.js';
import { safeFetch, safeOrigin, truncateText } from '../utils/url.js';

export interface SeoAuditOptions {
  allowPrivateUrls?: boolean;
  allowedHosts?: string[];
  signal?: AbortSignal;
}

async function checkFileStatus(url: string, options: SeoAuditOptions): Promise<number | null> {
  try {
    const res = await safeFetch(url, {
      method: 'GET',
      timeoutMs: 5000,
      maxRedirects: 3,
      maxBodyBytes: 1024, // only need HTTP status, avoid buffering large sitemaps
      allowPrivate: options.allowPrivateUrls ?? false,
      allowedHosts: options.allowedHosts,
      signal: options.signal,
    });
    return res.status;
  } catch {
    return null;
  }
}

export async function runSeoAudit(
  page: Page,
  url: string,
  options: SeoAuditOptions = {}
): Promise<SeoAuditResult> {
  const origin = safeOrigin(url);

  const data = await page.evaluate(() => {
    const getMeta = (selector: string): string | null =>
      document.querySelector(selector)?.getAttribute('content')?.trim() || null;

    const title = document.title?.trim() || null;
    const metaDescription = getMeta('meta[name="description" i]');
    const canonicalUrl = document.querySelector('link[rel="canonical" i]')?.getAttribute('href')?.trim() || null;
    const lang = document.documentElement.getAttribute('lang')?.trim() || null;
    const robots = getMeta('meta[name="robots" i]');
    const viewport = getMeta('meta[name="viewport" i]');

    const headingEls = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    const h1Els = headingEls.filter((h) => h.tagName === 'H1');
    const h1Texts = h1Els.map((h) => (h.textContent || '').replace(/\s+/g, ' ').trim()).slice(0, 5);
    const headingOutline = headingEls.slice(0, 30).map((h) => ({
      level: parseInt(h.tagName.slice(1), 10),
      text: (h.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    }));

    const openGraph: Record<string, string> = {};
    document.querySelectorAll('meta[property^="og:" i]').forEach((el) => {
      const prop = el.getAttribute('property')?.toLowerCase();
      const val = el.getAttribute('content')?.trim();
      if (prop && val) openGraph[prop] = val;
    });

    const twitterCard: Record<string, string> = {};
    document.querySelectorAll('meta[name^="twitter:" i], meta[property^="twitter:" i]').forEach((el) => {
      const name = (el.getAttribute('name') || el.getAttribute('property') || '').toLowerCase();
      const val = el.getAttribute('content')?.trim();
      if (name && val) twitterCard[name] = val;
    });

    const hasFavicon = Boolean(
      document.querySelector('link[rel*="icon" i]')?.getAttribute('href')
    );

    const structuredDataTypes: string[] = [];
    document.querySelectorAll('script[type="application/ld+json"]').forEach((script) => {
      try {
        const parsed = JSON.parse(script.textContent || '');
        const extract = (node: unknown) => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node)) {
            node.forEach(extract);
            return;
          }
          const rec = node as Record<string, unknown>;
          if (typeof rec['@type'] === 'string') structuredDataTypes.push(rec['@type']);
          else if (Array.isArray(rec['@type'])) structuredDataTypes.push(...rec['@type'].map(String));
          if (Array.isArray(rec['@graph'])) rec['@graph'].forEach(extract);
        };
        extract(parsed);
      } catch {
        // invalid JSON-LD
      }
    });

    const bodyText = (document.body?.innerText || '').trim();
    const wordCount = bodyText ? bodyText.split(/\s+/).length : 0;

    return {
      title,
      metaDescription,
      canonicalUrl,
      lang,
      robots,
      viewport,
      h1Count: h1Els.length,
      h1Texts,
      headingOutline,
      openGraph,
      twitterCard,
      hasFavicon,
      structuredDataTypes: Array.from(new Set(structuredDataTypes)),
      wordCount,
    };
  });

  const [robotsTxtStatus, sitemapXmlStatus] = origin
    ? await Promise.all([
        checkFileStatus(`${origin}/robots.txt`, options),
        checkFileStatus(`${origin}/sitemap.xml`, options),
      ])
    : [null, null];

  const checks: SeoCheckItem[] = [];

  // Title (length is guidance only, not a strict standard)
  if (!data.title) {
    checks.push({
      id: 'seo-title',
      label: 'Page title',
      status: 'fail',
      classification: 'error',
      value: null,
      recommendation: 'Add a unique, descriptive <title> element describing the page topic.',
      category: 'meta',
    });
  } else if (data.title.length < 25 || data.title.length > 65) {
    checks.push({
      id: 'seo-title',
      label: 'Page title',
      status: 'warn',
      classification: 'opportunity',
      value: `${data.title} (${data.title.length} chars)`,
      recommendation: 'Title is present. Character length (~30–60 chars) is a display guideline rather than a strict standard; confirm it reads clearly in search snippets without losing key terms.',
      category: 'meta',
    });
  } else {
    checks.push({
      id: 'seo-title',
      label: 'Page title',
      status: 'pass',
      classification: 'pass',
      value: `${data.title} (${data.title.length} chars)`,
      recommendation: 'Page title is present and concise for typical search snippet widths.',
      category: 'meta',
    });
  }

  // Meta Description (length is an optimization guideline, not a strict standard)
  if (!data.metaDescription) {
    checks.push({
      id: 'seo-description',
      label: 'Meta description',
      status: 'warn',
      classification: 'opportunity',
      value: null,
      recommendation: 'Add a concise <meta name="description"> summarizing the page. Search engines may rewrite snippets, so this is an optimization opportunity rather than a strict error.',
      category: 'meta',
    });
  } else if (data.metaDescription.length < 70 || data.metaDescription.length > 170) {
    checks.push({
      id: 'seo-description',
      label: 'Meta description',
      status: 'warn',
      classification: 'opportunity',
      value: `${truncateText(data.metaDescription, 120)} (${data.metaDescription.length} chars)`,
      recommendation: 'Meta description is present. Length (~120–160 chars) is a loose display guideline, not a strict ranking rule; review clarity and relevance.',
      category: 'meta',
    });
  } else {
    checks.push({
      id: 'seo-description',
      label: 'Meta description',
      status: 'pass',
      classification: 'pass',
      value: `${truncateText(data.metaDescription, 120)} (${data.metaDescription.length} chars)`,
      recommendation: 'Meta description is present and reads comfortably for typical snippets.',
      category: 'meta',
    });
  }

  // H1 (multiple H1s are valid in HTML5 and NOT automatically failed)
  if (data.h1Count === 0) {
    checks.push({
      id: 'seo-h1',
      label: 'Heading structure (H1)',
      status: 'warn',
      classification: 'warning',
      value: '0 found',
      recommendation: 'Consider adding a descriptive <h1> summarizing the main page topic for readers and assistive technology.',
      category: 'content',
    });
  } else if (data.h1Count > 1) {
    checks.push({
      id: 'seo-h1',
      label: 'Heading structure (H1)',
      status: 'warn',
      classification: 'opportunity',
      value: `${data.h1Count} found`,
      recommendation: 'Multiple <h1> elements are not an automatic SEO failure. Review whether each represents a distinct major section or whether demoting secondary headings improves clarity.',
      category: 'content',
    });
  } else {
    checks.push({
      id: 'seo-h1',
      label: 'Heading structure (H1)',
      status: 'pass',
      classification: 'pass',
      value: data.h1Texts[0] || '1 found',
      recommendation: 'Page has a single clear <h1> heading.',
      category: 'content',
    });
  }

  // Skipped heading levels
  let skippedLevels = false;
  for (let i = 1; i < data.headingOutline.length; i++) {
    if (data.headingOutline[i].level > data.headingOutline[i - 1].level + 1) {
      skippedLevels = true;
      break;
    }
  }
  checks.push({
    id: 'seo-headings',
    label: 'Heading hierarchy',
    status: skippedLevels ? 'warn' : data.headingOutline.length > 0 ? 'pass' : 'warn',
    classification: skippedLevels ? 'warning' : data.headingOutline.length > 0 ? 'pass' : 'warning',
    value: skippedLevels ? 'Skipped heading level detected' : `${data.headingOutline.length} headings found`,
    recommendation: skippedLevels
      ? 'Avoid skipping heading levels (e.g., jumping from <h2> directly to <h4>) to keep document outline navigation clear.'
      : data.headingOutline.length > 0
        ? 'Heading hierarchy follows sequential nesting.'
        : 'Add structured headings (<h2>, <h3>) to organize page content.',
    category: 'content',
  });

  // Canonical
  checks.push({
    id: 'seo-canonical',
    label: 'Canonical URL',
    status: data.canonicalUrl ? 'pass' : 'warn',
    classification: data.canonicalUrl ? 'pass' : 'opportunity',
    value: data.canonicalUrl,
    recommendation: data.canonicalUrl
      ? 'Canonical link tag helps clarify the preferred URL for search engines.'
      : 'Consider adding <link rel="canonical" href="..."> to consolidate duplicate URLs or query parameters.',
    category: 'technical',
  });

  // HTML lang
  checks.push({
    id: 'seo-lang',
    label: 'HTML language',
    status: data.lang ? 'pass' : 'fail',
    classification: data.lang ? 'pass' : 'error',
    value: data.lang,
    recommendation: data.lang
      ? 'Document language is properly declared.'
      : 'Add a valid BCP 47 lang attribute on <html> (e.g., <html lang="en">).',
    category: 'technical',
  });

  // Viewport meta
  checks.push({
    id: 'seo-viewport',
    label: 'Viewport meta',
    status: data.viewport ? 'pass' : 'fail',
    classification: data.viewport ? 'pass' : 'error',
    value: data.viewport,
    recommendation: data.viewport
      ? 'Viewport meta tag is configured for responsive rendering.'
      : 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.',
    category: 'technical',
  });

  // Robots meta noindex warning
  const hasNoindex = data.robots ? /noindex/i.test(data.robots) : false;
  checks.push({
    id: 'seo-robots-meta',
    label: 'Robots directives',
    status: hasNoindex ? 'warn' : 'pass',
    classification: hasNoindex ? 'warning' : 'pass',
    value: data.robots || 'Indexable (default)',
    recommendation: hasNoindex
      ? 'Page contains a noindex directive — verify this is intentional for production.'
      : 'Page allows search engine indexing.',
    category: 'technical',
  });

  // Open Graph (missing social metadata is an opportunity, NOT a critical SEO failure)
  const ogKeys = ['og:title', 'og:description', 'og:image'].filter((k) => Boolean(data.openGraph[k]));
  checks.push({
    id: 'seo-og',
    label: 'Open Graph',
    status: ogKeys.length === 3 ? 'pass' : 'warn',
    classification: ogKeys.length === 3 ? 'pass' : 'opportunity',
    value: ogKeys.length ? `${ogKeys.join(', ')} (${ogKeys.length}/3)` : 'Missing (optional social metadata)',
    recommendation:
      ogKeys.length === 3
        ? 'Core Open Graph metadata is ready for social sharing.'
        : 'Missing Open Graph tags are not a critical SEO failure. Add og:title, og:description, and og:image for richer social previews.',
    category: 'social',
  });

  // Twitter / X metadata (opportunity, NOT a critical SEO failure)
  const hasTwitter = Boolean(data.twitterCard['twitter:card']);
  checks.push({
    id: 'seo-twitter',
    label: 'Twitter / X metadata',
    status: hasTwitter ? 'pass' : 'warn',
    classification: hasTwitter ? 'pass' : 'opportunity',
    value: data.twitterCard['twitter:card'] || 'Missing (optional social metadata)',
    recommendation: hasTwitter
      ? 'Twitter/X card meta tag is configured.'
      : 'Optional: add <meta name="twitter:card" content="summary_large_image"> to enhance link previews on X.',
    category: 'social',
  });

  // Favicon
  checks.push({
    id: 'seo-favicon',
    label: 'Favicon',
    status: data.hasFavicon ? 'pass' : 'warn',
    classification: data.hasFavicon ? 'pass' : 'opportunity',
    value: data.hasFavicon ? 'Present' : 'Not detected',
    recommendation: data.hasFavicon
      ? 'Favicon link tag detected.'
      : 'Optional: add a <link rel="icon"> so browsers and search results display your brand icon.',
    category: 'technical',
  });

  // Structured data
  checks.push({
    id: 'seo-schema',
    label: 'Structured data (JSON-LD)',
    status: data.structuredDataTypes.length > 0 ? 'pass' : 'warn',
    classification: data.structuredDataTypes.length > 0 ? 'pass' : 'opportunity',
    value: data.structuredDataTypes.length ? data.structuredDataTypes.join(', ') : 'None found',
    recommendation:
      data.structuredDataTypes.length > 0
        ? 'JSON-LD schema markup detected for rich search features.'
        : 'Optimization opportunity: consider adding schema.org JSON-LD markup (e.g., Organization, Article, Product) where relevant.',
    category: 'technical',
  });

  // robots.txt & sitemap.xml
  checks.push({
    id: 'seo-robots-txt',
    label: 'robots.txt',
    status: robotsTxtStatus === 200 ? 'pass' : 'warn',
    classification: robotsTxtStatus === 200 ? 'pass' : 'warning',
    value: robotsTxtStatus ? `HTTP ${robotsTxtStatus}` : 'Unreachable',
    recommendation:
      robotsTxtStatus === 200
        ? 'robots.txt is accessible.'
        : 'Verify whether /robots.txt is accessible to guide search engine crawlers.',
    category: 'technical',
  });

  checks.push({
    id: 'seo-sitemap',
    label: 'Sitemap',
    status: sitemapXmlStatus === 200 ? 'pass' : 'warn',
    classification: sitemapXmlStatus === 200 ? 'pass' : 'opportunity',
    value: sitemapXmlStatus ? `HTTP ${sitemapXmlStatus}` : 'Unreachable',
    recommendation:
      sitemapXmlStatus === 200
        ? 'sitemap.xml is accessible.'
        : 'Consider publishing an XML sitemap at /sitemap.xml (or referencing it in robots.txt) to help crawlers discover URLs.',
    category: 'technical',
  });

  // Word count (contextual note only)
  checks.push({
    id: 'seo-word-count',
    label: 'Visible text volume',
    status: data.wordCount >= 150 ? 'pass' : 'warn',
    classification: data.wordCount >= 150 ? 'pass' : 'opportunity',
    value: `${data.wordCount} words`,
    recommendation:
      data.wordCount >= 150
        ? 'Page contains substantial readable content.'
        : 'Low visible word count may suit utility/app pages; for editorial pages, verify the core topic is clearly explained.',
    category: 'content',
  });

  const classificationCounts = {
    error: checks.filter((c) => c.classification === 'error').length,
    warning: checks.filter((c) => c.classification === 'warning').length,
    opportunity: checks.filter((c) => c.classification === 'opportunity').length,
    pass: checks.filter((c) => c.classification === 'pass').length,
  };

  // Errors weigh heaviest; warnings moderately; optional opportunities lightly
  const points = checks.reduce((sum, c) => {
    if (c.classification === 'pass') return sum + 1;
    if (c.classification === 'opportunity') return sum + 0.8;
    if (c.classification === 'warning') return sum + 0.5;
    return sum;
  }, 0);
  const score = clampScore((points / checks.length) * 100);

  return {
    title: data.title,
    metaDescription: data.metaDescription,
    canonicalUrl: data.canonicalUrl,
    lang: data.lang,
    robots: data.robots,
    h1Count: data.h1Count,
    h1Texts: data.h1Texts,
    headingOutline: data.headingOutline,
    openGraph: data.openGraph,
    twitterCard: data.twitterCard,
    hasFavicon: data.hasFavicon,
    structuredDataTypes: data.structuredDataTypes,
    robotsTxtStatus,
    sitemapXmlStatus,
    wordCount: data.wordCount,
    classificationCounts,
    checks,
    score,
  };
}
