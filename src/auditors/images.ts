import type { Page } from 'playwright-core';
import type {
  AudioMediaItem,
  ImageIssue,
  ImageItem,
  ImageLoadStatus,
  ImagesAuditResult,
  SvgMediaItem,
  VideoMediaItem,
} from '../types.js';
import { clampScore } from '../utils/scoring.js';
import { assertSafeTargetUrl, formatBytes, safeFetch } from '../utils/url.js';

export interface TrackedImageResponse {
  contentType: string | null;
  contentLength: number | null;
  status: number;
  errorText?: string;
}

export interface ImageAuditOptions {
  allowPrivateUrls?: boolean;
  allowedHosts?: string[];
  waitForImagesTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface ImageClassificationInput {
  hasSrc: boolean;
  complete: boolean;
  naturalWidth: number;
  httpStatus: number | null;
  networkError?: string | null;
  metaFetchStatus?: number | null;
  metaFetchError?: string | null;
  isLazy: boolean;
  isBelowFold: boolean;
  inViewport: boolean;
  hasDataSrcPlaceholder?: boolean;
}

export interface ImageClassificationOutput {
  status: ImageLoadStatus;
  evidence: string;
}

interface FetchedImageMeta {
  contentType: string | null;
  size: number | null;
  status: number | null;
  error?: string;
}

/**
 * Pure, evidence-based image status classifier.
 * Only HTTP 404/410 or a 200 payload that failed image decoding is classified as
 * "Confirmed Broken". Lazy-untriggered, pending, blocked, and ambiguous network
 * states are classified separately so they never inflate `brokenCount`.
 */
export function classifyImageStatus(input: ImageClassificationInput): ImageClassificationOutput {
  const effectiveStatus = input.httpStatus ?? input.metaFetchStatus ?? null;
  const err = (input.networkError || input.metaFetchError || '').toLowerCase();

  // 1. Confirmed HTTP missing resource
  if (input.httpStatus === 404 || input.httpStatus === 410) {
    return {
      status: 'Confirmed Broken',
      evidence: `Browser network response returned HTTP ${input.httpStatus}.`,
    };
  }

  // 2. Access restricted / WAF / rate-limited on image response
  if (input.httpStatus === 401 || input.httpStatus === 403 || input.httpStatus === 429) {
    return {
      status: 'Access Blocked',
      evidence: `Browser network response returned HTTP ${input.httpStatus} (access restricted or rate limited).`,
    };
  }

  // 3. Actually decoded image with positive natural dimensions
  if (input.naturalWidth > 0 && (input.httpStatus === null || (input.httpStatus >= 200 && input.httpStatus < 400))) {
    return {
      status: 'Loaded',
      evidence: input.httpStatus !== null
        ? `HTTP ${input.httpStatus}; decoded at ${input.naturalWidth}px width.`
        : `Decoded at ${input.naturalWidth}px width (cached/inline/data URI).`,
    };
  }

  // 4. Placeholder / data-src lazy pattern not yet triggered off-screen
  if (input.hasDataSrcPlaceholder && input.isBelowFold && !input.inViewport && input.httpStatus === null) {
    return {
      status: 'Lazy Loading Not Triggered',
      evidence: 'Below-the-fold lazy placeholder detected (data-src / data-srcset) with no image request sent.',
    };
  }

  // 5. Native loading="lazy" off-screen image never requested
  if (input.isLazy && input.isBelowFold && !input.inViewport && input.httpStatus === null && !input.networkError) {
    return {
      status: 'Lazy Loading Not Triggered',
      evidence: 'Below-the-fold image uses lazy loading and was never requested during initial viewport load.',
    };
  }

  // 6. Still loading / incomplete
  if (!input.complete && !input.networkError && effectiveStatus === null) {
    return {
      status: 'Pending',
      evidence: 'Image element reported complete=false with no terminal network response before timeout.',
    };
  }
  if (!input.complete && input.httpStatus !== null && input.httpStatus >= 200 && input.httpStatus < 300) {
    return {
      status: 'Pending',
      evidence: `HTTP ${input.httpStatus} received, but image decoding had not completed before timeout.`,
    };
  }

  // 7. No src attribute at all
  if (!input.hasSrc && !input.hasDataSrcPlaceholder) {
    return {
      status: 'Confirmed Broken',
      evidence: 'Image element has no src or currentSrc attribute.',
    };
  }

  // 8. Metadata fetch confirms 404/410 or 401/403/429 when browser didn't record status
  if (input.metaFetchStatus === 404 || input.metaFetchStatus === 410) {
    return {
      status: 'Confirmed Broken',
      evidence: `Metadata validation returned HTTP ${input.metaFetchStatus}.`,
    };
  }
  if (input.metaFetchStatus === 401 || input.metaFetchStatus === 403 || input.metaFetchStatus === 429) {
    return {
      status: 'Access Blocked',
      evidence: `Metadata validation returned HTTP ${input.metaFetchStatus} (access restricted or rate limited).`,
    };
  }

  // 9. Server-side transient 5xx responses are unverified, not confirmed broken
  if (effectiveStatus !== null && effectiveStatus >= 500) {
    return {
      status: 'Unverified',
      evidence: `Server returned HTTP ${effectiveStatus}; transient server error prevents confirming a broken asset.`,
    };
  }

  // 10. Browser received 2xx (or metadata confirmed 2xx) yet element finished with naturalWidth=0
  if (input.complete && input.naturalWidth === 0 && input.httpStatus !== null && input.httpStatus >= 200 && input.httpStatus < 300) {
    return {
      status: 'Confirmed Broken',
      evidence: `Browser received HTTP ${input.httpStatus} but image failed to decode (naturalWidth=0).`,
    };
  }
  if (
    input.complete &&
    input.naturalWidth === 0 &&
    input.metaFetchStatus != null &&
    input.metaFetchStatus >= 200 &&
    input.metaFetchStatus < 300 &&
    !input.isLazy
  ) {
    return {
      status: 'Confirmed Broken',
      evidence: `Metadata check returned HTTP ${input.metaFetchStatus} but browser decoded naturalWidth=0.`,
    };
  }

  // 11. Network timeout / abort / CORS / unknown failures
  if (err.includes('timeout') || err.includes('timed_out') || err.includes('abort')) {
    return {
      status: 'Unverified',
      evidence: `Image request timed out or was aborted (${input.networkError || input.metaFetchError}).`,
    };
  }
  if (input.networkError || input.metaFetchError) {
    return {
      status: 'Unverified',
      evidence: `Network/metadata check inconclusive: ${input.networkError || input.metaFetchError}.`,
    };
  }

  return {
    status: 'Unverified',
    evidence: 'Insufficient browser or HTTP evidence to confirm whether the image is broken.',
  };
}

export function computeImagesScore(metrics: {
  totalImages: number;
  loadedCount: number;
  brokenCount: number;
  missingAltCount: number;
  largeFileCount: number;
  oversizedCount: number;
  missingDimensionsCount: number;
  legacyFormatCount: number;
}): number | null {
  if (metrics.totalImages === 0) return null;
  const verifiableCount =
    metrics.loadedCount +
    metrics.brokenCount +
    metrics.missingAltCount;
  if (verifiableCount === 0) return null;

  const penalty =
    metrics.brokenCount * 18 +
    metrics.missingAltCount * 10 +
    metrics.largeFileCount * 6 +
    metrics.oversizedCount * 4 +
    Math.min(metrics.missingDimensionsCount * 3, 15) +
    Math.min(metrics.legacyFormatCount * 2, 12);

  return clampScore(100 - penalty);
}

function inferFormat(contentType: string | null, src: string): string {
  if (contentType) {
    const ct = contentType.toLowerCase();
    if (ct.includes('svg')) return 'svg';
    if (ct.includes('webp')) return 'webp';
    if (ct.includes('avif')) return 'avif';
    if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpeg';
    if (ct.includes('png')) return 'png';
    if (ct.includes('gif')) return 'gif';
    if (ct.includes('ico') || ct.includes('icon')) return 'ico';
    if (ct.includes('bmp')) return 'bmp';
  }
  if (src.startsWith('data:image/')) {
    const m = src.match(/^data:image\/([a-z0-9+.-]+)/i);
    if (m) return m[1].replace('+xml', '').toLowerCase();
  }
  try {
    const pathname = new URL(src).pathname.toLowerCase();
    const m = pathname.match(/\.([a-z0-9]+)$/);
    if (m) {
      const ext = m[1];
      if (ext === 'jpg') return 'jpeg';
      if (['png', 'jpeg', 'webp', 'avif', 'gif', 'svg', 'ico', 'bmp'].includes(ext)) return ext;
    }
  } catch {
    // ignore
  }
  return 'unknown';
}

function estimateDataUriBytes(dataUri: string): number | null {
  const commaIdx = dataUri.indexOf(',');
  if (commaIdx === -1) return null;
  const header = dataUri.slice(0, commaIdx);
  const payload = dataUri.slice(commaIdx + 1);
  if (header.includes(';base64')) {
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
  }
  return Buffer.byteLength(decodeURIComponent(payload), 'utf8');
}

async function fetchImageMetaSafe(
  url: string,
  options: ImageAuditOptions
): Promise<FetchedImageMeta> {
  if (url.startsWith('data:')) {
    const ctMatch = url.match(/^data:([^;,]+)/i);
    return {
      contentType: ctMatch ? ctMatch[1] : null,
      size: estimateDataUriBytes(url),
      status: 200,
    };
  }

  try {
    await assertSafeTargetUrl(url, {
      allowPrivate: options.allowPrivateUrls ?? false,
      allowedHosts: options.allowedHosts,
    });
  } catch (err) {
    return {
      contentType: null,
      size: null,
      status: null,
      error: err instanceof Error ? err.message : 'Blocked unsafe image metadata URL',
    };
  }

  const readHeader = (headers: Record<string, string | string[] | undefined>, name: string): string | null => {
    const val = headers[name.toLowerCase()];
    if (Array.isArray(val)) return val[0] ?? null;
    return val ?? null;
  };

  try {
    const head = await safeFetch(url, {
      method: 'HEAD',
      timeoutMs: 6000,
      maxRedirects: 3,
      maxBodyBytes: 0,
      allowPrivate: options.allowPrivateUrls ?? false,
      allowedHosts: options.allowedHosts,
      signal: options.signal,
    });

    const ct = readHeader(head.headers, 'content-type');
    const cl = readHeader(head.headers, 'content-length');
    const parsedLength = cl && Number.isFinite(Number(cl)) && Number(cl) > 0 ? Number(cl) : null;

    // Do not issue a GET for terminal 4xx responses or complete HEAD metadata
    if (head.status === 404 || head.status === 410 || head.status === 401 || head.status === 403 || head.status === 429) {
      return { contentType: ct, size: parsedLength, status: head.status };
    }
    if (parsedLength !== null && ct) {
      return { contentType: ct, size: parsedLength, status: head.status };
    }

    // Fall back to GET only when HEAD lacked metadata or was disallowed (405/501/400)
    if ([400, 405, 501].includes(head.status) || parsedLength === null || !ct) {
      const get = await safeFetch(head.finalUrl, {
        method: 'GET',
        timeoutMs: 6000,
        maxRedirects: 2,
        maxBodyBytes: 2 * 1024 * 1024, // cap image metadata buffering at 2 MB
        allowPrivate: options.allowPrivateUrls ?? false,
        allowedHosts: options.allowedHosts,
        signal: options.signal,
      });
      if (get.status >= 200 && get.status < 300) {
        const getCt = readHeader(get.headers, 'content-type') || ct;
        const getCl = readHeader(get.headers, 'content-length');
        const size = getCl && Number.isFinite(Number(getCl)) && Number(getCl) > 0 ? Number(getCl) : get.body.byteLength;
        return { contentType: getCt, size, status: get.status };
      }
      return {
        contentType: readHeader(get.headers, 'content-type') || ct,
        size: parsedLength,
        status: get.status,
      };
    }

    return { contentType: ct, size: parsedLength, status: head.status };
  } catch (err) {
    const msg = err instanceof Error ? (err.name === 'AbortError' ? 'Metadata request timed out' : err.message) : String(err);
    return { contentType: null, size: null, status: null, error: msg };
  }
}

export async function runImagesAudit(
  page: Page,
  trackedResponses: Map<string, TrackedImageResponse>,
  options: ImageAuditOptions = {},
  trackedMediaResponses: Map<string, TrackedImageResponse> = new Map()
): Promise<ImagesAuditResult> {
  const waitTimeoutMs = Math.max(0, Math.min(options.waitForImagesTimeoutMs ?? 3000, 10000));

  // Wait for relevant eager / in-viewport images to settle via load/error events
  if (waitTimeoutMs > 0) {
    await page
      .evaluate(async (timeoutMs: number) => {
        const pending = Array.from(document.querySelectorAll('img')).filter((img) => {
          if (img.complete) return false;
          const rect = img.getBoundingClientRect();
          const inViewport = rect.bottom > 0 && rect.top < window.innerHeight;
          const loading = (img.getAttribute('loading') || '').toLowerCase();
          // Wait for eager images and any image already intersecting the viewport
          return loading !== 'lazy' || inViewport;
        });
        if (pending.length === 0) return;

        await new Promise<void>((resolve) => {
          let remaining = pending.length;
          const timer = window.setTimeout(resolve, timeoutMs);
          const done = () => {
            remaining--;
            if (remaining <= 0) {
              window.clearTimeout(timer);
              resolve();
            }
          };
          for (const img of pending) {
            img.addEventListener('load', done, { once: true });
            img.addEventListener('error', done, { once: true });
          }
        });
      }, waitTimeoutMs)
      .catch(() => undefined);
  }

  const domData = await page.evaluate(() => {
    const getSelector = (el: Element): string => {
      if (el.id) return `#${el.id}`;
      const cls =
        typeof el.className === 'string'
          ? el.className
              .trim()
              .split(/\s+/)
              .filter(Boolean)
              .slice(0, 2)
              .join('.')
          : '';
      return el.tagName.toLowerCase() + (cls ? `.${cls}` : '');
    };

    const rawImgs = Array.from(document.querySelectorAll('img')).map((img) => {
      const rect = img.getBoundingClientRect();
      const rawSrc = img.getAttribute('src') || '';
      const dataSrc =
        img.getAttribute('data-src') ||
        img.getAttribute('data-lazy-src') ||
        img.getAttribute('data-original') ||
        img.getAttribute('data-srcset') ||
        '';
      // Prefer currentSrc for responsive <picture> / srcset resolution
      const resolvedSrc = img.currentSrc || img.src || rawSrc;
      const hasAltAttr = img.hasAttribute('alt');
      const alt = hasAltAttr ? img.getAttribute('alt') : null;
      const widthAttr = img.getAttribute('width');
      const heightAttr = img.getAttribute('height');
      const hasExplicitDimensions =
        Boolean(widthAttr && heightAttr) ||
        (img.style.width !== '' && img.style.height !== '') ||
        Boolean(getComputedStyle(img).aspectRatio && getComputedStyle(img).aspectRatio !== 'auto');
      const loadingAttr = img.getAttribute('loading');
      const decodingAttr = img.getAttribute('decoding');
      const fetchPriority = (img.getAttribute('fetchpriority') || '').toLowerCase();
      const isBelowFold = rect.top >= window.innerHeight;
      const inViewport = rect.bottom > 0 && rect.top < window.innerHeight;
      const isDataPlaceholder =
        rawSrc.startsWith('data:image/') && img.naturalWidth <= 2 && Boolean(dataSrc);
      const isLazy =
        (loadingAttr || '').toLowerCase() === 'lazy' ||
        Boolean(dataSrc);
      const hasDataSrcPlaceholder = Boolean(dataSrc && (!rawSrc || isDataPlaceholder));
      const parentPicture = img.closest('picture');
      const inPicture = Boolean(parentPicture);
      const pictureSources = parentPicture ? parentPicture.querySelectorAll('source').length : 0;
      const hasSrcset =
        Boolean(img.getAttribute('srcset')?.trim()) ||
        Boolean(parentPicture?.querySelector('source[srcset]'));
      const sizesAttr = img.getAttribute('sizes')?.trim() || null;
      const area = Math.max(0, rect.width) * Math.max(0, rect.height);

      return {
        src: rawSrc || resolvedSrc || dataSrc,
        resolvedSrc,
        alt,
        hasAltAttr,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        renderedWidth: Math.round(rect.width),
        renderedHeight: Math.round(rect.height),
        complete: img.complete,
        hasExplicitDimensions,
        loadingAttr,
        decodingAttr,
        fetchPriority,
        isLazy,
        isBelowFold,
        inViewport,
        hasDataSrcPlaceholder,
        inPicture,
        pictureSources,
        hasSrcset,
        sizesAttr,
        area,
        hasSrc: Boolean(rawSrc.trim() || resolvedSrc.trim()),
      };
    });

    // Identify likely LCP image (largest visible above-the-fold image or fetchpriority="high")
    let maxAboveFoldArea = 0;
    let lcpIndex = -1;
    rawImgs.forEach((im, idx) => {
      if (im.fetchPriority === 'high' && im.inViewport) {
        lcpIndex = idx;
        maxAboveFoldArea = Number.MAX_SAFE_INTEGER;
      } else if (im.inViewport && !im.isBelowFold && im.area >= 40_000 && im.area > maxAboveFoldArea) {
        maxAboveFoldArea = im.area;
        lcpIndex = idx;
      }
    });
    const imgs = rawImgs.map((im, idx) => ({
      ...im,
      isLikelyLcp: idx === lcpIndex,
    }));

    const pictureCount = document.querySelectorAll('picture').length;

    const svgEls = Array.from(document.querySelectorAll('svg'));
    let inlineSvgMissingTitleCount = 0;
    const inlineSvgs: Array<{
      selector: string;
      isHidden: boolean;
      hasAccessibleName: boolean;
      width: number;
      height: number;
    }> = [];
    for (const svg of svgEls) {
      const rect = svg.getBoundingClientRect();
      const isHidden = svg.getAttribute('aria-hidden') === 'true' || svg.getAttribute('role') === 'presentation';
      const hasTitle = Boolean(svg.querySelector('title')?.textContent?.trim());
      const hasAriaLabel = Boolean(svg.getAttribute('aria-label')?.trim() || svg.getAttribute('aria-labelledby')?.trim());
      const hasAccessibleName = hasTitle || hasAriaLabel;
      if (!isHidden && !hasAccessibleName) {
        inlineSvgMissingTitleCount++;
      }
      if (inlineSvgs.length < 30) {
        inlineSvgs.push({
          selector: getSelector(svg),
          isHidden,
          hasAccessibleName,
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      }
    }

    const videos = Array.from(document.querySelectorAll('video')).map((video) => {
      const sourceEl = video.querySelector('source[src]') as HTMLSourceElement | null;
      const rawSrc = video.getAttribute('src') || sourceEl?.getAttribute('src') || '';
      const resolvedSrc = video.currentSrc || (rawSrc ? new URL(rawSrc, document.baseURI).href : '');
      const captionTracks = Array.from(video.querySelectorAll('track')).filter((t) => {
        const kind = (t.getAttribute('kind') || '').toLowerCase();
        return kind === 'captions' || kind === 'subtitles';
      });
      return {
        src: resolvedSrc || rawSrc || null,
        selector: getSelector(video),
        hasControls: video.hasAttribute('controls'),
        autoplay: video.hasAttribute('autoplay'),
        muted: video.hasAttribute('muted') || video.muted,
        captionTrackCount: captionTracks.length,
        hasCaptionTrack: captionTracks.length > 0,
        hasPoster: Boolean(video.getAttribute('poster')?.trim()),
        readyState: video.readyState,
        networkState: video.networkState,
        errorCode: video.error?.code ?? null,
      };
    });

    const audios = Array.from(document.querySelectorAll('audio')).map((audio) => {
      const sourceEl = audio.querySelector('source[src]') as HTMLSourceElement | null;
      const rawSrc = audio.getAttribute('src') || sourceEl?.getAttribute('src') || '';
      const resolvedSrc = audio.currentSrc || (rawSrc ? new URL(rawSrc, document.baseURI).href : '');
      return {
        src: resolvedSrc || rawSrc || null,
        selector: getSelector(audio),
        hasControls: audio.hasAttribute('controls'),
        autoplay: audio.hasAttribute('autoplay'),
        readyState: audio.readyState,
        networkState: audio.networkState,
        errorCode: audio.error?.code ?? null,
      };
    });

    return {
      imgs,
      pictureCount,
      inlineSvgCount: svgEls.length,
      inlineSvgMissingTitleCount,
      inlineSvgs,
      videos,
      audios,
    };
  });

  // Cache metadata lookups by URL across all images in this audit run
  const metaCache = new Map<string, Promise<FetchedImageMeta>>();
  const getCachedMeta = (url: string): Promise<FetchedImageMeta> => {
    let entry = metaCache.get(url);
    if (!entry) {
      entry = fetchImageMetaSafe(url, options);
      metaCache.set(url, entry);
    }
    return entry;
  };

  const images: ImageItem[] = [];
  const formatBreakdown: Record<string, number> = {};
  let totalSizeBytes = 0;
  let loadedCount = 0;
  let brokenCount = 0;
  let pendingCount = 0;
  let lazyNotTriggeredCount = 0;
  let blockedCount = 0;
  let unverifiedCount = 0;
  let missingAltCount = 0;
  let emptyAltCount = 0;
  let missingDimensionsCount = 0;
  let legacyFormatCount = 0;
  let largeFileCount = 0;
  let oversizedCount = 0;

  for (const img of domData.imgs) {
    const tracked = img.resolvedSrc ? trackedResponses.get(img.resolvedSrc) : undefined;
    let contentType = tracked?.contentType ?? null;
    let fileSizeBytes = tracked?.contentLength ?? null;
    let httpStatus = tracked?.status ?? null;
    let metaFetchStatus: number | null = null;
    let metaFetchError: string | null = null;

    const alreadyTerminalFromBrowser =
      tracked?.status === 404 ||
      tracked?.status === 410 ||
      tracked?.status === 401 ||
      tracked?.status === 403 ||
      tracked?.status === 429;
    const lazyUntriggeredGuess =
      (img.hasDataSrcPlaceholder || (img.isLazy && img.isBelowFold && !img.inViewport)) &&
      httpStatus === null &&
      img.naturalWidth === 0 &&
      !tracked?.errorText;

    // Avoid repeated/unnecessary downloads: only fetch metadata when browser didn't give terminal status or complete size+type
    const needsMetaFetch =
      !alreadyTerminalFromBrowser &&
      !lazyUntriggeredGuess &&
      (fileSizeBytes === null || !contentType || (img.complete && img.naturalWidth === 0 && httpStatus === null)) &&
      Boolean(img.resolvedSrc) &&
      /^https?:|^data:/i.test(img.resolvedSrc);

    if (needsMetaFetch) {
      const fetched = await getCachedMeta(img.resolvedSrc);
      if (!contentType) contentType = fetched.contentType;
      if (fileSizeBytes === null) fileSizeBytes = fetched.size;
      metaFetchStatus = fetched.status;
      metaFetchError = fetched.error ?? null;
    }

    const classification = classifyImageStatus({
      hasSrc: img.hasSrc,
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      httpStatus,
      networkError: tracked?.errorText ?? null,
      metaFetchStatus,
      metaFetchError,
      isLazy: img.isLazy,
      isBelowFold: img.isBelowFold,
      inViewport: img.inViewport,
      hasDataSrcPlaceholder: img.hasDataSrcPlaceholder,
    });

    const isLoaded = classification.status === 'Loaded';
    switch (classification.status) {
      case 'Loaded':
        loadedCount++;
        break;
      case 'Confirmed Broken':
        brokenCount++;
        break;
      case 'Pending':
        pendingCount++;
        break;
      case 'Lazy Loading Not Triggered':
        lazyNotTriggeredCount++;
        break;
      case 'Access Blocked':
        blockedCount++;
        break;
      case 'Unverified':
        unverifiedCount++;
        break;
    }

    const format = inferFormat(contentType, img.resolvedSrc);
    formatBreakdown[format] = (formatBreakdown[format] || 0) + 1;

    if (fileSizeBytes !== null && Number.isFinite(fileSizeBytes) && classification.status === 'Loaded') {
      totalSizeBytes += fileSizeBytes;
    }

    const altStatus: ImageItem['altStatus'] = !img.hasAltAttr
      ? 'missing'
      : (img.alt || '').trim() === ''
        ? 'empty'
        : 'present';

    const issues: ImageIssue[] = [];

    if (classification.status === 'Confirmed Broken') {
      issues.push({
        type: 'broken-image',
        severity: 'critical',
        message: `Confirmed broken image: ${classification.evidence}`,
      });
    } else if (classification.status === 'Pending') {
      issues.push({
        type: 'image-pending',
        severity: 'info',
        message: `Image pending: ${classification.evidence}`,
      });
    } else if (classification.status === 'Lazy Loading Not Triggered') {
      issues.push({
        type: 'image-lazy-untriggered',
        severity: 'info',
        message: `Lazy loading not triggered: ${classification.evidence}`,
      });
    } else if (classification.status === 'Access Blocked') {
      issues.push({
        type: 'image-access-blocked',
        severity: 'info',
        message: `Image access blocked: ${classification.evidence}`,
      });
    } else if (classification.status === 'Unverified') {
      issues.push({
        type: 'image-unverified',
        severity: 'info',
        message: `Image unverified: ${classification.evidence}`,
      });
    }

    if (altStatus === 'missing') {
      missingAltCount++;
      issues.push({
        type: 'missing-alt',
        severity: 'critical',
        message: 'Missing alt attribute (required for WCAG 2.2 SC 1.1.1 Non-text Content).',
      });
    } else if (altStatus === 'empty') {
      emptyAltCount++;
      issues.push({
        type: 'empty-alt-check',
        severity: 'info',
        message: 'Empty alt="" attribute — not automatically incorrect. Verify this image is purely decorative; if meaningful, add concise alt text.',
      });
    } else if (
      img.alt &&
      /^(image|img|photo|picture|icon|graphic|banner|DSC_\d+|IMG_\d+|\S+\.(png|jpe?g|webp|gif))$/i.test(img.alt.trim())
    ) {
      issues.push({
        type: 'suspicious-alt',
        severity: 'moderate',
        message: `Alt text "${img.alt}" looks generic or like a raw filename. Verify whether it conveys meaningful information.`,
      });
    }

    const altQualityNote =
      altStatus === 'present'
        ? 'Non-empty alt present — automated checks cannot confirm whether this text is accurate or meaningful.'
        : altStatus === 'empty'
          ? 'Empty alt="" is valid for purely decorative images — confirm context manually.'
          : 'Missing alt attribute.';

    if (!img.hasExplicitDimensions && isLoaded) {
      missingDimensionsCount++;
      issues.push({
        type: 'missing-dimensions',
        severity: 'moderate',
        message: 'Missing explicit width/height attributes (may cause Cumulative Layout Shift).',
      });
    }

    if (isLoaded && ['jpeg', 'png', 'gif', 'bmp'].includes(format) && (fileSizeBytes === null || fileSizeBytes > 20 * 1024)) {
      legacyFormatCount++;
      issues.push({
        type: 'legacy-format',
        severity: 'minor',
        message: `Legacy ${format.toUpperCase()} format — consider converting to WebP or AVIF for smaller payloads.`,
      });
    }

    if (isLoaded && fileSizeBytes !== null && fileSizeBytes > 500 * 1024) {
      largeFileCount++;
      issues.push({
        type: 'large-file-size',
        severity: 'serious',
        message: `Heavy image payload (${formatBytes(fileSizeBytes)}). Compress or serve responsive sizes via srcset.`,
      });
    } else if (isLoaded && fileSizeBytes !== null && fileSizeBytes > 250 * 1024) {
      largeFileCount++;
      issues.push({
        type: 'large-file-size',
        severity: 'moderate',
        message: `Image exceeds 250 KB (${formatBytes(fileSizeBytes)}). Consider compression or WebP/AVIF.`,
      });
    }

    if (
      isLoaded &&
      img.renderedWidth > 0 &&
      img.renderedHeight > 0 &&
      format !== 'svg' &&
      (img.naturalWidth > img.renderedWidth * 2.2 || img.naturalHeight > img.renderedHeight * 2.2) &&
      img.naturalWidth > 600
    ) {
      oversizedCount++;
      issues.push({
        type: 'oversized-dimensions',
        severity: 'moderate',
        message: `Intrinsic size (${img.naturalWidth}×${img.naturalHeight}) is much larger than rendered size (${img.renderedWidth}×${img.renderedHeight}).`,
      });
    }

    if (
      isLoaded &&
      img.renderedWidth > 0 &&
      format !== 'svg' &&
      img.naturalWidth < img.renderedWidth * 0.75 &&
      img.renderedWidth > 120
    ) {
      issues.push({
        type: 'upscaled',
        severity: 'minor',
        message: `Image is upscaled (${img.naturalWidth}px natural → ${img.renderedWidth}px rendered) and may look blurry.`,
      });
    }

    if (img.isLikelyLcp && img.isLazy) {
      issues.push({
        type: 'lcp-lazy-loading',
        severity: 'moderate',
        message: 'Likely LCP / above-the-fold hero image uses loading="lazy", which can delay initial render. Consider eager loading and fetchpriority="high".',
      });
    } else if (img.isBelowFold && !img.isLazy && !img.isLikelyLcp) {
      issues.push({
        type: 'missing-lazy-load',
        severity: 'info',
        message: 'Below-the-fold non-LCP image lacks loading="lazy". Confirm it is not above the fold on larger screens before lazy-loading.',
      });
    }

    images.push({
      src: img.src.slice(0, 240),
      resolvedSrc: img.resolvedSrc.slice(0, 500),
      alt: img.alt,
      altStatus,
      altQualityNote,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      renderedWidth: img.renderedWidth,
      renderedHeight: img.renderedHeight,
      hasExplicitDimensions: img.hasExplicitDimensions,
      loadingAttr: img.loadingAttr,
      decodingAttr: img.decodingAttr,
      isLazy: img.isLazy,
      isBelowFold: img.isBelowFold,
      isLikelyLcp: img.isLikelyLcp,
      inPicture: img.inPicture,
      hasSrcset: img.hasSrcset,
      sizesAttr: img.sizesAttr,
      format,
      contentType,
      fileSizeBytes,
      fileSizeFormatted: formatBytes(fileSizeBytes),
      isLoaded,
      loadStatus: classification.status,
      httpStatus: httpStatus ?? metaFetchStatus,
      evidence: classification.evidence,
      issues,
    });
  }

  // Video & Audio media inspection
  const videos: VideoMediaItem[] = [];
  let videosMissingCaptionsCount = 0;
  let brokenMediaCount = 0;
  for (const v of domData.videos) {
    const tracked = v.src ? trackedMediaResponses.get(v.src) : undefined;
    const httpStatus = tracked?.status ?? null;
    const isConfirmedBroken =
      httpStatus === 404 ||
      httpStatus === 410 ||
      v.errorCode === 4 /* MEDIA_ERR_SRC_NOT_SUPPORTED */;
    const loadStatus: VideoMediaItem['loadStatus'] = isConfirmedBroken
      ? 'Confirmed Broken'
      : v.readyState >= 1 || (httpStatus !== null && httpStatus >= 200 && httpStatus < 400)
        ? 'Loaded'
        : v.errorCode !== null || tracked?.errorText
          ? 'Unverified'
          : 'Pending';
    const evidence = isConfirmedBroken
      ? httpStatus === 404 || httpStatus === 410
        ? `HTTP ${httpStatus} returned for video source.`
        : `Video element reported errorCode=${v.errorCode} (MEDIA_ERR_SRC_NOT_SUPPORTED).`
      : v.readyState >= 1
        ? `Video metadata loaded (readyState=${v.readyState}).`
        : httpStatus !== null
          ? `HTTP ${httpStatus} observed for video resource.`
          : 'Video source status could not be confirmed during initial load.';

    const vIssues: VideoMediaItem['issues'] = [];
    if (isConfirmedBroken) {
      brokenMediaCount++;
      vIssues.push({
        type: 'broken-video',
        severity: 'critical',
        status: 'Confirmed',
        message: `Confirmed broken video resource: ${evidence}`,
      });
    } else if (loadStatus === 'Unverified') {
      vIssues.push({
        type: 'video-unverified',
        severity: 'info',
        status: 'Unverified',
        message: `Video loading unverified: ${evidence}`,
      });
    }
    if (!v.hasCaptionTrack) {
      videosMissingCaptionsCount++;
      vIssues.push({
        type: 'video-missing-captions',
        severity: 'serious',
        status: 'Needs Review',
        message: 'No <track kind="captions"> or subtitles element detected. Verify whether the video contains speech or needs captions (WCAG 2.2 SC 1.2.2).',
      });
    }
    if (v.autoplay && !v.muted) {
      vIssues.push({
        type: 'video-autoplay',
        severity: 'moderate',
        status: 'Confirmed',
        message: 'Video sets autoplay without muted — browsers may block playback and unmuted autoplay harms accessibility (WCAG 2.2 SC 1.4.2).',
      });
    } else if (v.autoplay) {
      vIssues.push({
        type: 'video-autoplay',
        severity: 'info',
        status: 'Needs Review',
        message: 'Muted autoplay video detected — confirm users can pause/stop motion (WCAG 2.2 SC 2.2.2).',
      });
    }
    if (!v.hasControls && !v.autoplay) {
      vIssues.push({
        type: 'video-missing-controls',
        severity: 'moderate',
        status: 'Needs Review',
        message: 'Video lacks native controls attribute — confirm accessible custom playback controls are provided.',
      });
    }
    videos.push({
      src: v.src,
      selector: v.selector,
      hasControls: v.hasControls,
      autoplay: v.autoplay,
      muted: v.muted,
      hasCaptionTrack: v.hasCaptionTrack,
      captionTrackCount: v.captionTrackCount,
      hasPoster: v.hasPoster,
      loadStatus,
      httpStatus,
      evidence: `${evidence}${v.hasCaptionTrack ? ` ${v.captionTrackCount} caption/subtitle track(s) found (track presence does not prove accuracy).` : ''}`,
      issues: vIssues,
    });
  }

  const audios: AudioMediaItem[] = [];
  let audiosNeedingTranscriptCount = 0;
  for (const a of domData.audios) {
    const tracked = a.src ? trackedMediaResponses.get(a.src) : undefined;
    const httpStatus = tracked?.status ?? null;
    const isConfirmedBroken = httpStatus === 404 || httpStatus === 410 || a.errorCode === 4;
    const loadStatus: AudioMediaItem['loadStatus'] = isConfirmedBroken
      ? 'Confirmed Broken'
      : a.readyState >= 1 || (httpStatus !== null && httpStatus >= 200 && httpStatus < 400)
        ? 'Loaded'
        : a.errorCode !== null || tracked?.errorText
          ? 'Unverified'
          : 'Pending';
    const evidence = isConfirmedBroken
      ? httpStatus === 404 || httpStatus === 410
        ? `HTTP ${httpStatus} returned for audio source.`
        : `Audio element reported errorCode=${a.errorCode}.`
      : a.readyState >= 1
        ? `Audio metadata loaded (readyState=${a.readyState}).`
        : 'Audio source status pending/unverified during initial load.';

    const aIssues: AudioMediaItem['issues'] = [];
    if (isConfirmedBroken) {
      brokenMediaCount++;
      aIssues.push({
        type: 'broken-audio',
        severity: 'critical',
        status: 'Confirmed',
        message: `Confirmed broken audio resource: ${evidence}`,
      });
    }
    audiosNeedingTranscriptCount++;
    aIssues.push({
      type: 'audio-transcript-review',
      severity: 'moderate',
      status: 'Needs Review',
      message: 'Potential transcript requirement (WCAG 2.2 SC 1.2.1): confirm a text transcript is available. Automated checks cannot verify transcript availability or accuracy.',
    });
    if (a.autoplay) {
      aIssues.push({
        type: 'audio-autoplay',
        severity: 'serious',
        status: 'Confirmed',
        message: 'Audio element uses autoplay — provide pause/stop or volume controls (WCAG 2.2 SC 1.4.2).',
      });
    }
    if (!a.hasControls) {
      aIssues.push({
        type: 'audio-missing-controls',
        severity: 'moderate',
        status: 'Needs Review',
        message: 'Audio lacks native controls attribute — verify custom keyboard-accessible controls exist.',
      });
    }
    audios.push({
      src: a.src,
      selector: a.selector,
      hasControls: a.hasControls,
      autoplay: a.autoplay,
      loadStatus,
      httpStatus,
      evidence,
      transcriptStatus: 'Manual Review Required',
      issues: aIssues,
    });
  }

  const inlineSvgs: SvgMediaItem[] = domData.inlineSvgs;

  const score = computeImagesScore({
    totalImages: images.length + videos.length + audios.length,
    loadedCount:
      loadedCount +
      videos.filter((v) => v.loadStatus === 'Loaded').length +
      audios.filter((a) => a.loadStatus === 'Loaded').length,
    brokenCount: brokenCount + brokenMediaCount,
    missingAltCount,
    largeFileCount,
    oversizedCount,
    missingDimensionsCount,
    legacyFormatCount,
  });

  return {
    totalImages: images.length,
    loadedCount,
    brokenCount,
    pendingCount,
    lazyNotTriggeredCount,
    blockedCount,
    unverifiedCount,
    missingAltCount,
    emptyAltCount,
    missingDimensionsCount,
    legacyFormatCount,
    largeFileCount,
    oversizedCount,
    totalSizeBytes,
    totalSizeFormatted: formatBytes(totalSizeBytes),
    formatBreakdown,
    pictureCount: domData.pictureCount,
    inlineSvgCount: domData.inlineSvgCount,
    inlineSvgMissingTitleCount: domData.inlineSvgMissingTitleCount,
    inlineSvgs,
    videoCount: videos.length,
    videosMissingCaptionsCount,
    audioCount: audios.length,
    audiosNeedingTranscriptCount,
    brokenMediaCount,
    videos,
    audios,
    images,
    score,
  };
}
