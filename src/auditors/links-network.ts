import type { Page } from 'playwright-core';
import type { ConsoleErrorItem, LinkCheckResult, LinksNetworkAuditResult, NetworkFailure } from '../types.js';
import { clampScore } from '../utils/scoring.js';
import { safeOrigin, truncateText } from '../utils/url.js';

async function checkSingleLink(
  link: { url: string; text: string },
  pageOrigin: string,
  timeoutMs = 8000
): Promise<LinkCheckResult> {
  const isExternal = safeOrigin(link.url) !== pageOrigin;
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const attempt = async (method: 'HEAD' | 'GET') => {
    return fetch(link.url, {
      method,
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; WebAuditorBot/1.0; +https://localhost)',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
  };

  try {
    let res = await attempt('HEAD');
    // Many servers reject HEAD requests with 403/405/501
    if ([403, 405, 501, 400].includes(res.status)) {
      res = await attempt('GET');
    }
    const elapsed = Date.now() - started;
    const redirected = res.redirected || (res.url && res.url !== link.url);
    const ok = res.status >= 200 && res.status < 400;

    return {
      url: link.url,
      text: truncateText(link.text || '(no text)', 80),
      isExternal,
      status: res.status,
      ok,
      redirected: Boolean(redirected),
      finalUrl: redirected ? res.url : undefined,
      responseTimeMs: elapsed,
    };
  } catch (err) {
    const elapsed = Date.now() - started;
    const msg = err instanceof Error ? (err.name === 'AbortError' ? 'Request timed out' : err.message) : String(err);
    return {
      url: link.url,
      text: truncateText(link.text || '(no text)', 80),
      isExternal,
      status: null,
      ok: false,
      redirected: false,
      responseTimeMs: elapsed,
      error: truncateText(msg, 120),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runLinksNetworkAudit(
  page: Page,
  pageUrl: string,
  failedRequests: NetworkFailure[],
  consoleErrors: ConsoleErrorItem[],
  options: { maxLinks?: number } = {}
): Promise<LinksNetworkAuditResult> {
  const maxLinks = Math.max(1, Math.min(options.maxLinks ?? 60, 200));
  const pageOrigin = safeOrigin(pageUrl);

  const rawLinks = await page.evaluate(() => {
    const anchors = Array.from(document.querySelectorAll('a[href]'));
    return anchors.map((a) => ({
      rawHref: a.getAttribute('href') || '',
      resolvedHref: (a as HTMLAnchorElement).href || '',
      text: (a.textContent || a.getAttribute('aria-label') || '').trim(),
    }));
  });

  const uniqueMap = new Map<string, { url: string; text: string }>();
  for (const item of rawLinks) {
    const raw = item.rawHref.trim().toLowerCase();
    if (!item.resolvedHref) continue;
    if (
      raw.startsWith('mailto:') ||
      raw.startsWith('tel:') ||
      raw.startsWith('javascript:') ||
      raw.startsWith('data:') ||
      raw === '#'
    ) {
      continue;
    }
    try {
      const parsed = new URL(item.resolvedHref);
      if (!['http:', 'https:'].includes(parsed.protocol)) continue;
      parsed.hash = '';
      const normalized = parsed.toString();
      if (!uniqueMap.has(normalized)) {
        uniqueMap.set(normalized, { url: normalized, text: item.text });
      }
    } catch {
      // ignore invalid URL
    }
  }

  const allUnique = Array.from(uniqueMap.values());
  const toCheck = allUnique.slice(0, maxLinks);

  // Concurrency pool of 8
  const results: LinkCheckResult[] = new Array(toCheck.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < toCheck.length) {
      const idx = cursor++;
      results[idx] = await checkSingleLink(toCheck[idx], pageOrigin);
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, toCheck.length || 1) }, worker));

  const brokenLinksCount = results.filter((r) => !r.ok).length;
  const redirectedLinksCount = results.filter((r) => r.redirected).length;
  const externalLinksCount = results.filter((r) => r.isExternal).length;

  // Sort broken links first
  results.sort((a, b) => Number(a.ok) - Number(b.ok) || (b.status ?? 999) - (a.status ?? 999));

  const penalty =
    brokenLinksCount * 12 +
    failedRequests.length * 10 +
    Math.min(consoleErrors.length * 3, 15) +
    Math.min(redirectedLinksCount * 1.5, 10);

  return {
    totalLinksFound: allUnique.length,
    linksChecked: results.length,
    brokenLinksCount,
    redirectedLinksCount,
    externalLinksCount,
    failedRequestsCount: failedRequests.length,
    consoleErrorsCount: consoleErrors.length,
    links: results,
    failedRequests: failedRequests.slice(0, 50),
    consoleErrors: consoleErrors.slice(0, 40),
    score: clampScore(100 - penalty),
  };
}
