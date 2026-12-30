import type { Page } from 'playwright-core';
import type {
  ConsoleErrorItem,
  ExcludedLinkItem,
  LinkCheckResult,
  LinkStatus,
  LinksNetworkAuditResult,
  NetworkFailure,
} from '../types.js';
import { clampScore } from '../utils/scoring.js';
import { assertSafeTargetUrl, safeFetch, safeOrigin, truncateText } from '../utils/url.js';

export interface LinksAuditOptions {
  maxLinks?: number;
  concurrency?: number;
  timeoutMs?: number;
  maxRetries?: number;
  maxRedirects?: number;
  allowPrivateUrls?: boolean;
  allowedHosts?: string[];
  signal?: AbortSignal;
}

export interface LinkClassificationInput {
  status: number | null;
  redirected: boolean;
  errorName?: string;
  errorMessage?: string;
  skippedReason?: string;
  fragmentValid?: boolean;
  fragmentId?: string;
}

/**
 * Pure, evidence-based link status classifier.
 * Only HTTP 404/410 (or an invalid same-page #fragment) yields "Confirmed Broken".
 * 403/401/451 => "Access Restricted", 429 => "Rate Limited", timeout => "Timed Out",
 * 5xx => "Unverified", network failures => "Network Error", policy blocks => "Skipped".
 */
export function classifyLinkStatus(input: LinkClassificationInput): {
  classification: LinkStatus;
  ok: boolean;
  evidence: string;
} {
  if (input.skippedReason) {
    return {
      classification: 'Skipped',
      ok: false,
      evidence: input.skippedReason,
    };
  }

  if (input.fragmentId !== undefined) {
    if (input.fragmentValid) {
      return {
        classification: 'Working',
        ok: true,
        evidence: `Same-page fragment #${input.fragmentId} resolves to an element in the DOM.`,
      };
    }
    return {
      classification: 'Confirmed Broken',
      ok: false,
      evidence: `Same-page fragment #${input.fragmentId} does not match any element id or a[name] in the DOM.`,
    };
  }

  if (input.status === null) {
    const errText = (input.errorMessage || '').toLowerCase();
    if (input.errorName === 'AbortError' || errText.includes('timed out') || errText.includes('timeout')) {
      return {
        classification: 'Timed Out',
        ok: false,
        evidence: input.errorMessage || 'Request timed out (unverified).',
      };
    }
    return {
      classification: 'Network Error',
      ok: false,
      evidence: input.errorMessage || 'Network request failed before receiving an HTTP response.',
    };
  }

  if (input.status === 404 || input.status === 410) {
    return {
      classification: 'Confirmed Broken',
      ok: false,
      evidence: `HTTP ${input.status}${input.redirected ? ' (after redirect)' : ''}.`,
    };
  }

  if (input.status === 401 || input.status === 403 || input.status === 451) {
    return {
      classification: 'Access Restricted',
      ok: false,
      evidence: `HTTP ${input.status} — destination restricts automated access (not confirmed broken).`,
    };
  }

  if (input.status === 429) {
    return {
      classification: 'Rate Limited',
      ok: false,
      evidence: 'HTTP 429 — destination rate-limited validation requests (not confirmed broken).',
    };
  }

  if (input.status >= 500) {
    return {
      classification: 'Unverified',
      ok: false,
      evidence: `HTTP ${input.status} — server error; transient failure prevents confirming a broken link.`,
    };
  }

  if (input.status >= 300 && input.status < 400) {
    return {
      classification: 'Redirected',
      ok: true,
      evidence: `HTTP ${input.status} redirect.`,
    };
  }

  if (input.status >= 200 && input.status < 300) {
    if (input.redirected) {
      return {
        classification: 'Redirected',
        ok: true,
        evidence: `Redirected and resolved to HTTP ${input.status}.`,
      };
    }
    return {
      classification: 'Working',
      ok: true,
      evidence: `HTTP ${input.status}.`,
    };
  }

  return {
    classification: 'Unverified',
    ok: false,
    evidence: `Unexpected HTTP ${input.status}.`,
  };
}

export function computeLinksScore(metrics: {
  linksChecked: number;
  workingLinksCount: number;
  redirectedLinksCount: number;
  brokenLinksCount: number;
  confirmedFailedRequestsCount: number;
  consoleErrorsCount: number;
}): number | null {
  const verifiableLinks =
    metrics.workingLinksCount +
    metrics.redirectedLinksCount +
    metrics.brokenLinksCount;

  // Avoid returning a misleading score or zero when nothing could be verified (e.g. timeouts/rate limits)
  if (verifiableLinks === 0 && metrics.confirmedFailedRequestsCount === 0 && metrics.consoleErrorsCount === 0) {
    return null;
  }

  const penalty =
    metrics.brokenLinksCount * 12 +
    metrics.confirmedFailedRequestsCount * 10 +
    Math.min(metrics.consoleErrorsCount * 3, 15);

  return clampScore(100 - penalty);
}

const TRANSIENT_RETRY_STATUSES = new Set([502, 503, 504]);

function isTransientNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError') return false; // don't multiply timeouts
  return /ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed/i.test(err.message);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function checkSingleLink(
  link: { url: string; text: string },
  pageOrigin: string,
  options: LinksAuditOptions = {}
): Promise<LinkCheckResult> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxRetries = Math.max(0, Math.min(options.maxRetries ?? 1, 2));
  const maxRedirects = Math.max(0, Math.min(options.maxRedirects ?? 5, 10));
  const isExternal = safeOrigin(link.url) !== pageOrigin;
  const started = Date.now();
  const text = truncateText(link.text || '(no text)', 80);

  // SSRF / allowlist check before initial request
  try {
    await assertSafeTargetUrl(link.url, {
      allowPrivate: options.allowPrivateUrls ?? false,
      allowedHosts: options.allowedHosts,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Blocked by URL safety policy';
    const cls = classifyLinkStatus({ status: null, redirected: false, skippedReason: reason });
    return {
      url: link.url,
      text,
      isExternal,
      status: null,
      ok: false,
      classification: cls.classification,
      redirected: false,
      evidence: cls.evidence,
      responseTimeMs: Date.now() - started,
      error: truncateText(reason, 120),
    };
  }

  let retryCount = 0;

  while (true) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const redirectChain: string[] = [];
    let currentUrl = link.url;
    let initialStatus: number | null = null;
    let redirected = false;

    const doRequest = async (target: string, method: 'HEAD' | 'GET') => {
      const res = await safeFetch(target, {
        method,
        followRedirects: false,
        maxBodyBytes: 0,
        timeoutMs,
        allowPrivate: options.allowPrivateUrls ?? false,
        allowedHosts: options.allowedHosts,
        signal: options.signal,
        headers: {
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });
      const locHeader = res.headers.location;
      const location = Array.isArray(locHeader) ? locHeader[0] : locHeader ?? null;
      return {
        status: res.status,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'location' ? location : null),
        },
      };
    };

    try {
      let method: 'HEAD' | 'GET' = 'HEAD';
      let res = await doRequest(currentUrl, method);

      // HEAD-to-GET fallback when servers reject HEAD requests
      if ([400, 403, 405, 501].includes(res.status)) {
        method = 'GET';
        res = await doRequest(currentUrl, method);
      }

      // Follow redirects manually so every destination is SSRF-validated
      while (res.status >= 300 && res.status < 400) {
        if (initialStatus === null) initialStatus = res.status;
        const location = res.headers.get('location');
        if (!location) break;

        if (redirectChain.length >= maxRedirects) {
          const cls = classifyLinkStatus({
            status: res.status,
            redirected: true,
            errorMessage: `Exceeded maximum redirect hops (${maxRedirects}).`,
          });
          return {
            url: link.url,
            text,
            isExternal,
            status: initialStatus ?? res.status,
            ok: false,
            classification: 'Unverified',
            redirected: true,
            finalUrl: currentUrl,
            redirectChain,
            retryCount,
            evidence: `Exceeded max redirects (${maxRedirects}) at ${currentUrl}.`,
            responseTimeMs: Date.now() - started,
            error: cls.evidence,
          };
        }

        const nextUrl = new URL(location, currentUrl).toString();
        try {
          await assertSafeTargetUrl(nextUrl, {
            allowPrivate: options.allowPrivateUrls ?? false,
            allowedHosts: options.allowedHosts,
          });
        } catch (err) {
          const reason = err instanceof Error ? err.message : 'Redirect target blocked by URL safety policy';
          return {
            url: link.url,
            text,
            isExternal,
            status: res.status,
            ok: false,
            classification: 'Skipped',
            redirected: true,
            finalUrl: nextUrl,
            redirectChain,
            retryCount,
            evidence: `Redirect blocked: ${reason}`,
            responseTimeMs: Date.now() - started,
            error: truncateText(reason, 120),
          };
        }

        redirected = true;
        redirectChain.push(nextUrl);
        currentUrl = nextUrl;

        res = await doRequest(currentUrl, method);
        if (method === 'HEAD' && [400, 403, 405, 501].includes(res.status)) {
          method = 'GET';
          res = await doRequest(currentUrl, method);
        }
      }

      // Safe retry once on transient 502/503/504 (unless cancelled)
      if (!options.signal?.aborted && TRANSIENT_RETRY_STATUSES.has(res.status) && retryCount < maxRetries) {
        retryCount++;
        clearTimeout(timer);
        await sleep(250 * retryCount);
        continue;
      }

      const elapsed = Date.now() - started;
      const cls = classifyLinkStatus({
        status: res.status,
        redirected,
      });

      const evidence = redirected
        ? `HTTP ${initialStatus ?? res.status} -> ${currentUrl} (final HTTP ${res.status})`
        : cls.evidence;

      return {
        url: link.url,
        text,
        isExternal,
        status: redirected && cls.classification === 'Redirected' ? (initialStatus ?? res.status) : res.status,
        ok: cls.ok,
        classification: cls.classification,
        redirected,
        finalUrl: redirected ? currentUrl : undefined,
        redirectChain: redirectChain.length > 0 ? redirectChain : undefined,
        retryCount,
        evidence,
        responseTimeMs: elapsed,
      };
    } catch (err) {
      if (!options.signal?.aborted && isTransientNetworkError(err) && retryCount < maxRetries) {
        retryCount++;
        clearTimeout(timer);
        await sleep(250 * retryCount);
        continue;
      }

      const elapsed = Date.now() - started;
      const errorName = err instanceof Error ? err.name : undefined;
      const rawMsg =
        err instanceof Error
          ? err.name === 'AbortError'
            ? options.signal?.aborted
              ? 'Audit cancelled'
              : `Request timed out after ${timeoutMs}ms`
            : err.message
          : String(err);
      const cls = classifyLinkStatus({
        status: null,
        redirected,
        errorName,
        errorMessage: rawMsg,
      });

      return {
        url: link.url,
        text,
        isExternal,
        status: null,
        ok: false,
        classification: cls.classification,
        redirected,
        finalUrl: redirected ? currentUrl : undefined,
        redirectChain: redirectChain.length > 0 ? redirectChain : undefined,
        retryCount,
        evidence: cls.evidence,
        responseTimeMs: elapsed,
        error: truncateText(rawMsg, 120),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

export async function runLinksNetworkAudit(
  page: Page,
  pageUrl: string,
  failedRequests: NetworkFailure[],
  consoleErrors: ConsoleErrorItem[],
  options: LinksAuditOptions = {}
): Promise<LinksNetworkAuditResult> {
  const maxLinks = Math.max(1, Math.min(options.maxLinks ?? 60, 200));
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 6, 12));
  const pageOrigin = safeOrigin(pageUrl);

  const domLinksData = await page.evaluate(() => {
    const anchors = Array.from(document.querySelectorAll('a[href]')).map((a) => ({
      rawHref: a.getAttribute('href') || '',
      resolvedHref: (a as HTMLAnchorElement).href || '',
      text: (a.textContent || a.getAttribute('aria-label') || '').trim(),
    }));
    const validTargets = new Set<string>();
    document.querySelectorAll('[id]').forEach((el) => {
      if (el.id) validTargets.add(el.id);
    });
    document.querySelectorAll('a[name]').forEach((el) => {
      const name = el.getAttribute('name');
      if (name) validTargets.add(name);
    });
    return {
      anchors,
      validTargets: Array.from(validTargets),
    };
  });

  const validTargetSet = new Set<string>(domLinksData.validTargets);
  const uniqueMap = new Map<string, { url: string; text: string }>();
  const fragmentChecks: LinkCheckResult[] = [];
  const seenFragments = new Set<string>();

  for (const item of domLinksData.anchors) {
    const raw = item.rawHref.trim();
    const rawLower = raw.toLowerCase();
    if (!item.resolvedHref && !raw) continue;
    if (
      rawLower.startsWith('mailto:') ||
      rawLower.startsWith('tel:') ||
      rawLower.startsWith('javascript:') ||
      rawLower.startsWith('data:') ||
      raw === '#'
    ) {
      continue;
    }

    // Same-page fragment identifier validation (#section)
    if (raw.startsWith('#') && raw.length > 1) {
      const fragmentId = decodeURIComponent(raw.slice(1));
      if (!seenFragments.has(fragmentId)) {
        seenFragments.add(fragmentId);
        const fragmentValid = fragmentId.toLowerCase() === 'top' || validTargetSet.has(fragmentId);
        const cls = classifyLinkStatus({
          status: null,
          redirected: false,
          fragmentId,
          fragmentValid,
        });
        fragmentChecks.push({
          url: `${pageUrl.split('#')[0]}#${fragmentId}`,
          text: truncateText(item.text || `#${fragmentId}`, 80),
          isExternal: false,
          status: null,
          ok: cls.ok,
          classification: cls.classification,
          redirected: false,
          fragmentId,
          fragmentValid,
          evidence: cls.evidence,
          responseTimeMs: 0,
        });
      }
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
      // ignore malformed href
    }
  }

  const allUnique = Array.from(uniqueMap.values());
  const toCheck = allUnique.slice(0, maxLinks);
  const excludedSlice = allUnique.slice(maxLinks);
  const excludedLinks: ExcludedLinkItem[] = excludedSlice.slice(0, 50).map((item) => ({
    url: item.url,
    text: truncateText(item.text || '(no text)', 80),
    reason: `Excluded by maxLinks limit (${maxLinks}).`,
  }));

  const httpResults: LinkCheckResult[] = new Array(toCheck.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < toCheck.length) {
      const idx = cursor++;
      httpResults[idx] = await checkSingleLink(toCheck[idx], pageOrigin, options);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, toCheck.length || 1) }, worker));

  const results = [...httpResults, ...fragmentChecks];

  const countBy = (status: LinkStatus) => results.filter((r) => r.classification === status).length;
  const brokenLinksCount = countBy('Confirmed Broken');
  const workingLinksCount = countBy('Working');
  const redirectedLinksCount = countBy('Redirected');
  const accessRestrictedLinksCount = countBy('Access Restricted');
  const rateLimitedLinksCount = countBy('Rate Limited');
  const timedOutLinksCount = countBy('Timed Out');
  const networkErrorLinksCount = countBy('Network Error');
  const unverifiedLinksCount = countBy('Unverified');
  const skippedLinksCount = countBy('Skipped');
  const externalLinksCount = results.filter((r) => r.isExternal).length;

  // Sort: Confirmed Broken first, then Unverified/Timed Out/Network Error, Restricted/Rate Limited, Redirected, Working, Skipped
  const sortOrder: Record<LinkStatus, number> = {
    'Confirmed Broken': 0,
    'Network Error': 1,
    'Timed Out': 2,
    Unverified: 3,
    'Rate Limited': 4,
    'Access Restricted': 5,
    Redirected: 6,
    Working: 7,
    Skipped: 8,
  };
  results.sort((a, b) => {
    const ao = sortOrder[a.classification ?? 'Unverified'];
    const bo = sortOrder[b.classification ?? 'Unverified'];
    return ao - bo || (b.status ?? 0) - (a.status ?? 0);
  });

  // Only confirmed HTTP 404/410 network failures penalize the score
  const confirmedFailedRequestsCount = failedRequests.filter(
    (req) => req.status === 404 || req.status === 410
  ).length;

  const score = computeLinksScore({
    linksChecked: results.length,
    workingLinksCount,
    redirectedLinksCount,
    brokenLinksCount,
    confirmedFailedRequestsCount,
    consoleErrorsCount: consoleErrors.length,
  });

  return {
    totalLinksFound: allUnique.length + fragmentChecks.length,
    linksChecked: results.length,
    brokenLinksCount,
    workingLinksCount,
    redirectedLinksCount,
    accessRestrictedLinksCount,
    rateLimitedLinksCount,
    timedOutLinksCount,
    networkErrorLinksCount,
    unverifiedLinksCount,
    skippedLinksCount,
    excludedByLimitCount: excludedSlice.length,
    excludedLinks: excludedLinks.length > 0 ? excludedLinks : undefined,
    externalLinksCount,
    failedRequestsCount: failedRequests.length,
    consoleErrorsCount: consoleErrors.length,
    links: results,
    failedRequests: failedRequests.slice(0, 50),
    consoleErrors: consoleErrors.slice(0, 40),
    score,
  };
}
