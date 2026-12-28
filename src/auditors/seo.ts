import type { Page } from 'playwright-core';
import type { SeoAuditResult, SeoCheckItem } from '../types.js';
import { clampScore } from '../utils/scoring.js';
import { safeOrigin, truncateText } from '../utils/url.js';

async function checkFileStatus(url: string): Promise<number | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, { method: 'GET', redirect: 'follow', signal: controller.signal });
    return res.status;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function runSeoAudit(page: Page, url: string): Promise<SeoAuditResult> {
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
        checkFileStatus(`${origin}/robots.txt`),
        checkFileStatus(`${origin}/sitemap.xml`),
      ])
    : [null, null];

  const checks: SeoCheckItem[] = [];

  // Title
  if (!data.title) {
    checks.push({
      id: 'seo-title',
      label: 'Title tag',
      status: 'fail',
      value: null,
      recommendation: 'Add a unique, descriptive <title> between 30 and 60 characters.',
      category: 'meta',
    });
  } else if (data.title.length < 25 || data.title.length > 65) {
    checks.push({
      id: 'seo-title',
      label: 'Title tag length',
      status: 'warn',
      value: `${data.title} (${data.title.length} chars)`,
      recommendation: 'Ideal title length is 30–60 characters so it does not truncate in search snippets.',
      category: 'meta',
    });
  } else {
    checks.push({
      id: 'seo-title',
      label: 'Title tag',
      status: 'pass',
      value: `${data.title} (${data.title.length} chars)`,
      recommendation: 'Title length is well-balanced for search results.',
      category: 'meta',
    });
  }

  // Meta Description
  if (!data.metaDescription) {
    checks.push({
      id: 'seo-description',
      label: 'Meta description',
      status: 'fail',
      value: null,
      recommendation: 'Add a compelling <meta name="description"> (120–160 chars) to improve search click-through rate.',
      category: 'meta',
    });
  } else if (data.metaDescription.length < 70 || data.metaDescription.length > 170) {
    checks.push({
      id: 'seo-description',
      label: 'Meta description length',
      status: 'warn',
      value: `${truncateText(data.metaDescription, 120)} (${data.metaDescription.length} chars)`,
      recommendation: 'Aim for 120–160 characters for optimal SERP snippet display.',
      category: 'meta',
    });
  } else {
    checks.push({
      id: 'seo-description',
      label: 'Meta description',
      status: 'pass',
      value: `${truncateText(data.metaDescription, 120)} (${data.metaDescription.length} chars)`,
      recommendation: 'Meta description length looks good.',
      category: 'meta',
    });
  }

  // H1
  if (data.h1Count === 0) {
    checks.push({
      id: 'seo-h1',
      label: 'Primary H1 heading',
      status: 'fail',
      value: '0 found',
      recommendation: 'Include a single descriptive <h1> summarizing the main topic of the page.',
      category: 'content',
    });
  } else if (data.h1Count > 1) {
    checks.push({
      id: 'seo-h1',
      label: 'Primary H1 heading',
      status: 'warn',
      value: `${data.h1Count} found`,
      recommendation: 'Prefer a single primary <h1> per page for clear content hierarchy.',
      category: 'content',
    });
  } else {
    checks.push({
      id: 'seo-h1',
      label: 'Primary H1 heading',
      status: 'pass',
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
    value: skippedLevels ? 'Skipped heading level detected' : `${data.headingOutline.length} headings found`,
    recommendation: skippedLevels
      ? 'Avoid skipping levels (e.g., jumping from <h2> directly to <h4>).'
      : 'Heading hierarchy follows sequential nesting.',
    category: 'content',
  });

  // Canonical
  checks.push({
    id: 'seo-canonical',
    label: 'Canonical URL',
    status: data.canonicalUrl ? 'pass' : 'warn',
    value: data.canonicalUrl,
    recommendation: data.canonicalUrl
      ? 'Canonical link tag helps prevent duplicate content issues.'
      : 'Add <link rel="canonical" href="..."> to designate the preferred URL.',
    category: 'technical',
  });

  // HTML lang
  checks.push({
    id: 'seo-lang',
    label: 'HTML lang attribute',
    status: data.lang ? 'pass' : 'fail',
    value: data.lang,
    recommendation: data.lang
      ? 'Document language is properly declared.'
      : 'Add a lang attribute on <html> (e.g., <html lang="en">).',
    category: 'technical',
  });

  // Viewport meta
  checks.push({
    id: 'seo-viewport',
    label: 'Mobile viewport meta',
    status: data.viewport ? 'pass' : 'fail',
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
    label: 'Indexability (robots meta)',
    status: hasNoindex ? 'warn' : 'pass',
    value: data.robots || 'Indexable (default)',
    recommendation: hasNoindex
      ? 'Page contains noindex directive — verify this is intentional for production.'
      : 'Page is allowed to be indexed by search engines.',
    category: 'technical',
  });

  // Open Graph
  const ogKeys = ['og:title', 'og:description', 'og:image'].filter((k) => Boolean(data.openGraph[k]));
  checks.push({
    id: 'seo-og',
    label: 'Open Graph tags',
    status: ogKeys.length === 3 ? 'pass' : ogKeys.length > 0 ? 'warn' : 'fail',
    value: ogKeys.length ? `${ogKeys.join(', ')} (${ogKeys.length}/3)` : 'Missing',
    recommendation:
      ogKeys.length === 3
        ? 'Core Open Graph metadata is ready for social sharing.'
        : 'Add og:title, og:description, and og:image tags for rich link previews.',
    category: 'social',
  });

  // Twitter Card
  const hasTwitter = Boolean(data.twitterCard['twitter:card']);
  checks.push({
    id: 'seo-twitter',
    label: 'Twitter / X Card',
    status: hasTwitter ? 'pass' : 'warn',
    value: data.twitterCard['twitter:card'] || 'Missing',
    recommendation: hasTwitter
      ? 'Twitter card meta tag is configured.'
      : 'Add <meta name="twitter:card" content="summary_large_image"> for richer X/Twitter previews.',
    category: 'social',
  });

  // Favicon
  checks.push({
    id: 'seo-favicon',
    label: 'Favicon',
    status: data.hasFavicon ? 'pass' : 'warn',
    value: data.hasFavicon ? 'Present' : 'Not detected',
    recommendation: data.hasFavicon
      ? 'Favicon link tag detected.'
      : 'Add a <link rel="icon"> so browsers and search results display your brand icon.',
    category: 'technical',
  });

  // Structured data
  checks.push({
    id: 'seo-schema',
    label: 'Structured data (JSON-LD)',
    status: data.structuredDataTypes.length > 0 ? 'pass' : 'warn',
    value: data.structuredDataTypes.length ? data.structuredDataTypes.join(', ') : 'None found',
    recommendation:
      data.structuredDataTypes.length > 0
        ? 'JSON-LD schema markup detected for rich search features.'
        : 'Consider adding schema.org JSON-LD markup (e.g., Organization, Article, Product).',
    category: 'technical',
  });

  // robots.txt & sitemap.xml
  checks.push({
    id: 'seo-robots-txt',
    label: 'robots.txt',
    status: robotsTxtStatus === 200 ? 'pass' : 'warn',
    value: robotsTxtStatus ? `HTTP ${robotsTxtStatus}` : 'Unreachable',
    recommendation:
      robotsTxtStatus === 200
        ? 'robots.txt is accessible.'
        : 'Provide a /robots.txt file to guide search engine crawlers.',
    category: 'technical',
  });

  checks.push({
    id: 'seo-sitemap',
    label: 'sitemap.xml',
    status: sitemapXmlStatus === 200 ? 'pass' : 'warn',
    value: sitemapXmlStatus ? `HTTP ${sitemapXmlStatus}` : 'Unreachable',
    recommendation:
      sitemapXmlStatus === 200
        ? 'sitemap.xml is accessible.'
        : 'Publish an XML sitemap at /sitemap.xml to help search engines discover URLs.',
    category: 'technical',
  });

  // Word count
  checks.push({
    id: 'seo-word-count',
    label: 'Visible text volume',
    status: data.wordCount >= 150 ? 'pass' : 'warn',
    value: `${data.wordCount} words`,
    recommendation:
      data.wordCount >= 150
        ? 'Page contains substantial readable content.'
        : 'Thin content (< 150 words) may rank poorly; ensure core topic is well-explained.',
    category: 'content',
  });

  const points = checks.reduce((sum, c) => sum + (c.status === 'pass' ? 1 : c.status === 'warn' ? 0.55 : 0), 0);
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
    checks,
    score,
  };
}
