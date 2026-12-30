import type { Page } from 'playwright-core';
import type { WaveAuditResult, WaveItem } from '../types.js';
import { clampScore } from '../utils/scoring.js';
import { assertSafeTargetUrl, isLocalOrPrivateUrl } from '../utils/url.js';

interface WaveApiCategory {
  count?: number;
  items?: Record<
    string,
    {
      id: string;
      description: string;
      count: number;
      selectors?: string[];
    }
  >;
}

interface WaveApiResponse {
  status?: { success?: boolean; error?: string; httpstatuscode?: number };
  categories?: {
    error?: WaveApiCategory;
    contrast?: WaveApiCategory;
    alert?: WaveApiCategory;
    feature?: WaveApiCategory;
    structure?: WaveApiCategory;
    aria?: WaveApiCategory;
  };
}

function scoreFromSummary(summary: WaveAuditResult['summary']): number {
  const penalty = summary.error * 10 + summary.contrast * 6 + Math.min(summary.alert * 1.5, 24);
  return clampScore(100 - penalty);
}

async function runWaveApi(url: string, apiKey: string, externalSignal?: AbortSignal): Promise<WaveAuditResult> {
  const endpoint = new URL('https://wave.webaim.org/api/request');
  endpoint.searchParams.set('key', apiKey);
  endpoint.searchParams.set('url', url);
  endpoint.searchParams.set('reporttype', '4');

  const controller = new AbortController();
  const onAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) onAbort();
    else externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(endpoint.toString(), { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`WAVE API responded with HTTP ${res.status}`);
    }
    const data = (await res.json()) as WaveApiResponse;
    if (!data.status?.success) {
      throw new Error(data.status?.error || 'WAVE API returned unsuccessful status');
    }

    const cat = data.categories || {};
    const summary: WaveAuditResult['summary'] = {
      error: cat.error?.count || 0,
      contrast: cat.contrast?.count || 0,
      alert: cat.alert?.count || 0,
      feature: cat.feature?.count || 0,
      structural: cat.structure?.count || 0,
      aria: cat.aria?.count || 0,
    };

    const items: WaveItem[] = [];
    const mapping: Array<[keyof NonNullable<WaveApiResponse['categories']>, WaveItem['category']]> = [
      ['error', 'error'],
      ['contrast', 'contrast'],
      ['alert', 'alert'],
      ['feature', 'feature'],
      ['structure', 'structural'],
      ['aria', 'aria'],
    ];

    for (const [apiKeyName, normCategory] of mapping) {
      const group = cat[apiKeyName]?.items || {};
      for (const entry of Object.values(group)) {
        if (entry && entry.count > 0) {
          items.push({
            id: entry.id,
            category: normCategory,
            description: entry.description,
            count: entry.count,
            selectors: entry.selectors?.slice(0, 8),
          });
        }
      }
    }

    return {
      tool: 'wave',
      source: 'wave-api',
      label: 'WebAIM WAVE API',
      note: 'Scanned using the official WebAIM WAVE API (reporttype=4).',
      summary,
      items,
      score: scoreFromSummary(summary),
    };
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
  }
}

async function runWaveHeuristicFallback(
  page: Page,
  reason: string,
  wcagVersion: '2.0' | '2.1' | '2.2' = '2.2'
): Promise<WaveAuditResult> {
  const result = await page.evaluate((activeWcagVersion: string) => {
    const items: Array<{
      id: string;
      category: 'error' | 'contrast' | 'alert' | 'feature' | 'structural' | 'aria';
      description: string;
      count: number;
      selectors?: string[];
      details?: string;
      wcagHint?: string;
    }> = [];

    const getSelector = (el: Element): string => {
      if (el.id) return `#${el.id}`;
      const tag = el.tagName.toLowerCase();
      const cls =
        typeof el.className === 'string' && el.className.trim()
          ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
          : '';
      return `${tag}${cls}`;
    };

    const push = (
      id: string,
      category: 'error' | 'contrast' | 'alert' | 'feature' | 'structural' | 'aria',
      description: string,
      els: Element[],
      wcagHint?: string,
      details?: string
    ) => {
      if (els.length === 0) return;
      items.push({
        id,
        category,
        description,
        count: els.length,
        selectors: els.slice(0, 6).map(getSelector),
        wcagHint,
        details,
      });
    };

    // 1. Missing document language
    if (!document.documentElement.getAttribute('lang')?.trim()) {
      push('lang_missing', 'error', 'Document language missing', [document.documentElement], 'WCAG 3.1.1');
    } else {
      push('lang', 'feature', 'Document language specified', [document.documentElement], 'WCAG 3.1.1');
    }

    // 2. Missing page title
    if (!document.title?.trim()) {
      push('title_invalid', 'error', 'Page title is missing or empty', [document.head || document.documentElement], 'WCAG 2.4.2');
    }

    // 3. Images missing alt
    const imgs = Array.from(document.querySelectorAll('img'));
    const missingAlt = imgs.filter((img) => !img.hasAttribute('alt'));
    const emptyAlt = imgs.filter((img) => img.hasAttribute('alt') && img.getAttribute('alt')!.trim() === '');
    const validAlt = imgs.filter((img) => {
      const alt = img.getAttribute('alt')?.trim() || '';
      return alt.length > 0 && !/^(image|img|photo|picture|graphic|icon|DSC_\d+|IMG_\d+|\S+\.(jpg|jpeg|png|gif|webp))$/i.test(alt);
    });
    const suspiciousAlt = imgs.filter((img) => {
      const alt = img.getAttribute('alt')?.trim() || '';
      return alt.length > 0 && /^(image|img|photo|picture|graphic|icon|DSC_\d+|IMG_\d+|\S+\.(jpg|jpeg|png|gif|webp))$/i.test(alt);
    });

    push('alt_missing', 'error', 'Missing alternative text on images', missingAlt, 'WCAG 1.1.1');
    push('alt_suspicious', 'alert', 'Suspicious or generic alternative text', suspiciousAlt, 'WCAG 1.1.1');
    push('alt_null', 'feature', 'Null/empty alt text (decorative images)', emptyAlt, 'WCAG 1.1.1');
    push('alt', 'feature', 'Informative alternative text present', validAlt, 'WCAG 1.1.1');

    // 4. Form inputs missing labels
    const formControls = Array.from(document.querySelectorAll('input, select, textarea')).filter((el) => {
      const type = (el.getAttribute('type') || '').toLowerCase();
      return !['hidden', 'submit', 'button', 'reset', 'image'].includes(type);
    });
    const unlabeled: Element[] = [];
    const labeled: Element[] = [];
    for (const ctrl of formControls) {
      const id = ctrl.getAttribute('id');
      const hasForLabel = id ? Boolean(document.querySelector(`label[for="${CSS.escape(id)}"]`)) : false;
      const wrappedInLabel = Boolean(ctrl.closest('label'));
      const hasAriaLabel = Boolean(ctrl.getAttribute('aria-label')?.trim());
      const hasAriaLabelledBy = Boolean(ctrl.getAttribute('aria-labelledby')?.trim());
      const hasTitle = Boolean(ctrl.getAttribute('title')?.trim());
      if (hasForLabel || wrappedInLabel || hasAriaLabel || hasAriaLabelledBy || hasTitle) {
        labeled.push(ctrl);
      } else {
        unlabeled.push(ctrl);
      }
    }
    push('label_missing', 'error', 'Missing form control label', unlabeled, 'WCAG 1.3.1 / 3.3.2');
    push('label', 'feature', 'Properly labeled form controls', labeled, 'WCAG 1.3.1');

    // 5. Empty links and empty buttons
    const links = Array.from(document.querySelectorAll('a[href]'));
    const emptyLinks = links.filter((a) => {
      const text = (a.textContent || '').trim();
      const aria = (a.getAttribute('aria-label') || '').trim();
      const imgAlt = Array.from(a.querySelectorAll('img')).some((i) => (i.getAttribute('alt') || '').trim().length > 0);
      const svgTitle = Array.from(a.querySelectorAll('svg title')).some((t) => (t.textContent || '').trim().length > 0);
      return !text && !aria && !imgAlt && !svgTitle;
    });
    push('link_empty', 'error', 'Empty link with no accessible name', emptyLinks, 'WCAG 2.4.4');

    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
    const emptyButtons = buttons.filter((b) => {
      const text = (b.textContent || '').trim();
      const aria = (b.getAttribute('aria-label') || '').trim();
      const title = (b.getAttribute('title') || '').trim();
      const imgAlt = Array.from(b.querySelectorAll('img')).some((i) => (i.getAttribute('alt') || '').trim().length > 0);
      const svgTitle = Array.from(b.querySelectorAll('svg title')).some((t) => (t.textContent || '').trim().length > 0);
      return !text && !aria && !title && !imgAlt && !svgTitle;
    });
    push('button_empty', 'error', 'Empty button with no accessible name', emptyButtons, 'WCAG 4.1.2');

    // 6. Redundant link text ("click here", "read more")
    const genericLinks = links.filter((a) => {
      const text = (a.textContent || '').trim().toLowerCase();
      return ['click here', 'here', 'read more', 'more', 'learn more', 'link'].includes(text);
    });
    push('link_suspicious', 'alert', 'Generic or non-descriptive link text', genericLinks, 'WCAG 2.4.4');

    // 7. Heading structure
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    const h1s = headings.filter((h) => h.tagName === 'H1');
    if (h1s.length === 0) {
      push('h1_missing', 'alert', 'Missing first-level heading (<h1>)', [document.body], 'WCAG 1.3.1');
    } else {
      push('h1', 'structural', 'First-level heading (<h1>) present', h1s, 'WCAG 1.3.1');
    }

    const skippedHeadings: Element[] = [];
    let prevLevel = 0;
    for (const h of headings) {
      const level = parseInt(h.tagName.slice(1), 10);
      if (prevLevel > 0 && level > prevLevel + 1) {
        skippedHeadings.push(h);
      }
      prevLevel = level;
    }
    push('heading_skipped', 'alert', 'Skipped heading level', skippedHeadings, 'WCAG 1.3.1');
    if (headings.length > 0) {
      push('headings', 'structural', 'Heading elements detected', headings);
    }

    // 8. Landmarks & skip link
    const landmarks = Array.from(document.querySelectorAll('header, nav, main, footer, aside, [role="main"], [role="navigation"], [role="banner"], [role="contentinfo"]'));
    push('landmarks', 'structural', 'ARIA / HTML5 landmarks present', landmarks, 'WCAG 1.3.1');
    const hasMain = Boolean(document.querySelector('main, [role="main"]'));
    if (!hasMain) {
      push('region_missing', 'alert', 'Missing <main> landmark region', [document.body], 'WCAG 2.4.1');
    }
    const skipLink = Array.from(document.querySelectorAll('a[href^="#"]')).find((a) =>
      /skip/i.test(a.textContent || '')
    );
    if (skipLink) {
      push('link_skip', 'feature', 'Skip navigation link present', [skipLink], 'WCAG 2.4.1');
    }

    // 9. Broken ARIA references & duplicate IDs
    const idMap = new Map<string, number>();
    document.querySelectorAll('[id]').forEach((el) => {
      const id = el.id;
      if (id) idMap.set(id, (idMap.get(id) || 0) + 1);
    });
    const dupIds = Array.from(idMap.entries()).filter(([, c]) => c > 1);
    if (dupIds.length > 0) {
      if (activeWcagVersion === '2.2') {
        items.push({
          id: 'aria_dup_id_review',
          category: 'alert',
          description: 'Duplicate element IDs detected (review for SC 4.1.2 / ARIA references)',
          count: dupIds.length,
          details: `WCAG 2.2 removed SC 4.1.1 (Parsing); verify no label or ARIA IDREF breaks. Found: ${dupIds.slice(0, 6).map(([id, c]) => `#${id} (${c}x)`).join(', ')}`,
          wcagHint: 'WCAG 4.1.2 (SC 4.1.1 removed in 2.2)',
        });
      } else {
        items.push({
          id: 'aria_dup_id',
          category: 'error',
          description: 'Duplicate element IDs detected',
          count: dupIds.length,
          details: dupIds.slice(0, 6).map(([id, c]) => `#${id} (${c}x)`).join(', '),
          wcagHint: 'WCAG 4.1.1 / 1.3.1',
        });
      }
    }

    const brokenAriaRefs: Element[] = [];
    document.querySelectorAll('[aria-labelledby], [aria-describedby]').forEach((el) => {
      for (const attr of ['aria-labelledby', 'aria-describedby']) {
        const val = el.getAttribute(attr);
        if (!val) continue;
        const missing = val
          .trim()
          .split(/\s+/)
          .some((refId) => refId && !document.getElementById(refId));
        if (missing) brokenAriaRefs.push(el);
      }
    });
    push('aria_reference_broken', 'error', 'Broken ARIA labelledby/describedby reference', brokenAriaRefs, 'WCAG 1.3.1 / 4.1.2');

    const ariaElements = Array.from(document.querySelectorAll('[aria-label], [aria-labelledby], [aria-describedby], [aria-expanded], [aria-live], [role]'));
    if (ariaElements.length > 0) {
      push('aria', 'aria', 'ARIA attributes and roles in use', ariaElements);
    }

    // 10. Positive tabindex
    const positiveTabindex = Array.from(document.querySelectorAll('[tabindex]')).filter((el) => {
      const val = parseInt(el.getAttribute('tabindex') || '0', 10);
      return Number.isFinite(val) && val > 0;
    });
    push('tabindex', 'alert', 'Positive tabindex alters natural keyboard order', positiveTabindex, 'WCAG 2.4.3');

    // 11. Approximate contrast check on visible text elements
    const parseRgb = (str: string): [number, number, number, number] | null => {
      const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (!m) return null;
      return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    };
    const luminance = (r: number, g: number, b: number): number => {
      const lin = [r, g, b].map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    };
    const contrastRatio = (c1: [number, number, number], c2: [number, number, number]): number => {
      const l1 = luminance(c1[0], c1[1], c1[2]);
      const l2 = luminance(c2[0], c2[1], c2[2]);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const getEffectiveBg = (el: Element): [number, number, number] => {
      let current: Element | null = el;
      while (current) {
        const bg = parseRgb(getComputedStyle(current).backgroundColor);
        if (bg && bg[3] > 0.75) return [bg[0], bg[1], bg[2]];
        current = current.parentElement;
      }
      return [255, 255, 255];
    };

    const lowContrastEls: Element[] = [];
    const candidates = Array.from(document.querySelectorAll('p, a, button, span, li, h1, h2, h3, h4, h5, h6, label, td, th')).slice(0, 250);
    for (const el of candidates) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const directText = Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent?.trim() || '')
        .join('');
      if (!directText) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
      const fg = parseRgb(style.color);
      if (!fg) continue;
      const bg = getEffectiveBg(el);
      const ratio = contrastRatio([fg[0], fg[1], fg[2]], bg);
      const fontSize = parseFloat(style.fontSize) || 16;
      const fontWeight = parseInt(style.fontWeight, 10) || 400;
      const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
      const threshold = isLarge ? 3.0 : 4.5;
      if (ratio < threshold) {
        lowContrastEls.push(el);
      }
    }
    push('contrast', 'contrast', 'Very low color contrast detected', lowContrastEls, 'WCAG 1.4.3');

    const summary = {
      error: items.filter((i) => i.category === 'error').reduce((s, i) => s + i.count, 0),
      contrast: items.filter((i) => i.category === 'contrast').reduce((s, i) => s + i.count, 0),
      alert: items.filter((i) => i.category === 'alert').reduce((s, i) => s + i.count, 0),
      feature: items.filter((i) => i.category === 'feature').reduce((s, i) => s + i.count, 0),
      structural: items.filter((i) => i.category === 'structural').reduce((s, i) => s + i.count, 0),
      aria: items.filter((i) => i.category === 'aria').reduce((s, i) => s + i.count, 0),
    };

    return { items, summary };
  }, wcagVersion);

  return {
    tool: 'wave',
    source: 'wave-heuristic-fallback',
    label: 'SitePulse Supplemental Accessibility Checks',
    note: reason,
    summary: result.summary,
    items: result.items,
    score: scoreFromSummary(result.summary),
  };
}

export interface WaveAuditOptions {
  allowPrivateUrls?: boolean;
  allowedHosts?: string[];
  signal?: AbortSignal;
}

export async function runWaveAudit(
  page: Page,
  url: string,
  apiKey?: string,
  wcagVersion: '2.0' | '2.1' | '2.2' = '2.2',
  options: WaveAuditOptions = {}
): Promise<WaveAuditResult> {
  const effectiveKey = (apiKey ?? process.env.WAVE_API_KEY ?? '').trim();

  if (effectiveKey && !isLocalOrPrivateUrl(url)) {
    try {
      await assertSafeTargetUrl(url, {
        allowPrivate: false,
        allowedHosts: options.allowedHosts,
      });
      return await runWaveApi(url, effectiveKey, options.signal);
    } catch (err) {
      if (options.signal?.aborted) {
        throw err instanceof Error ? err : new Error('WAVE audit cancelled');
      }
      const msg = err instanceof Error ? err.message : String(err);
      return runWaveHeuristicFallback(
        page,
        `WebAIM WAVE API unavailable (${msg}); ran SitePulse Supplemental Accessibility Checks instead (these are custom heuristics, not official WAVE results).`,
        wcagVersion
      );
    }
  }

  const reason = effectiveKey
    ? 'Target URL is local/private and unreachable by WebAIM WAVE API; ran SitePulse Supplemental Accessibility Checks (custom heuristics, not official WAVE results).'
    : 'No WAVE_API_KEY configured; ran SitePulse Supplemental Accessibility Checks (custom heuristics, not official WAVE results). WebAIM WAVE API is optional.';

  return runWaveHeuristicFallback(page, reason, wcagVersion);
}
