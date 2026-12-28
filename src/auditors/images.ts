import type { Page } from 'playwright-core';
import type { ImageIssue, ImageItem, ImagesAuditResult } from '../types.js';
import { clampScore } from '../utils/scoring.js';
import { formatBytes } from '../utils/url.js';

export interface TrackedImageResponse {
  contentType: string | null;
  contentLength: number | null;
  status: number;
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

async function fetchImageMeta(url: string): Promise<{ contentType: string | null; size: number | null }> {
  if (url.startsWith('data:')) {
    const ctMatch = url.match(/^data:([^;,]+)/i);
    return {
      contentType: ctMatch ? ctMatch[1] : null,
      size: estimateDataUriBytes(url),
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const head = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: controller.signal });
    const ct = head.headers.get('content-type');
    const cl = head.headers.get('content-length');
    if (cl && Number.isFinite(Number(cl)) && Number(cl) > 0) {
      return { contentType: ct, size: Number(cl) };
    }
    const get = await fetch(url, { method: 'GET', redirect: 'follow', signal: controller.signal });
    const buf = await get.arrayBuffer();
    return {
      contentType: get.headers.get('content-type') || ct,
      size: buf.byteLength,
    };
  } catch {
    return { contentType: null, size: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function runImagesAudit(
  page: Page,
  trackedResponses: Map<string, TrackedImageResponse>
): Promise<ImagesAuditResult> {
  const domData = await page.evaluate(() => {
    const imgs = Array.from(document.querySelectorAll('img')).map((img) => {
      const rect = img.getBoundingClientRect();
      const rawSrc = img.getAttribute('src') || '';
      const resolvedSrc = img.currentSrc || img.src || rawSrc;
      const hasAltAttr = img.hasAttribute('alt');
      const alt = hasAltAttr ? img.getAttribute('alt') : null;
      const widthAttr = img.getAttribute('width');
      const heightAttr = img.getAttribute('height');
      const hasExplicitDimensions = Boolean(widthAttr && heightAttr) ||
        (img.style.width !== '' && img.style.height !== '') ||
        Boolean(getComputedStyle(img).aspectRatio && getComputedStyle(img).aspectRatio !== 'auto');

      return {
        src: rawSrc || resolvedSrc,
        resolvedSrc,
        alt,
        hasAltAttr,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        renderedWidth: Math.round(rect.width),
        renderedHeight: Math.round(rect.height),
        complete: img.complete,
        hasExplicitDimensions,
        loadingAttr: img.getAttribute('loading'),
        isBelowFold: rect.top > window.innerHeight,
      };
    });

    const svgs = Array.from(document.querySelectorAll('svg'));
    let inlineSvgMissingTitleCount = 0;
    for (const svg of svgs) {
      const isHidden = svg.getAttribute('aria-hidden') === 'true' || svg.getAttribute('role') === 'presentation';
      if (isHidden) continue;
      const hasTitle = Boolean(svg.querySelector('title')?.textContent?.trim());
      const hasAriaLabel = Boolean(svg.getAttribute('aria-label')?.trim() || svg.getAttribute('aria-labelledby')?.trim());
      if (!hasTitle && !hasAriaLabel) {
        inlineSvgMissingTitleCount++;
      }
    }

    return {
      imgs,
      inlineSvgCount: svgs.length,
      inlineSvgMissingTitleCount,
    };
  });

  const images: ImageItem[] = [];
  const formatBreakdown: Record<string, number> = {};
  let totalSizeBytes = 0;
  let brokenCount = 0;
  let missingAltCount = 0;
  let emptyAltCount = 0;
  let missingDimensionsCount = 0;
  let legacyFormatCount = 0;
  let largeFileCount = 0;
  let oversizedCount = 0;

  for (const img of domData.imgs) {
    const tracked = trackedResponses.get(img.resolvedSrc);
    let contentType = tracked?.contentType ?? null;
    let fileSizeBytes = tracked?.contentLength ?? null;

    if ((fileSizeBytes === null || !contentType) && img.resolvedSrc && /^https?:|^data:/i.test(img.resolvedSrc)) {
      const fetched = await fetchImageMeta(img.resolvedSrc);
      if (!contentType) contentType = fetched.contentType;
      if (fileSizeBytes === null) fileSizeBytes = fetched.size;
    }

    const format = inferFormat(contentType, img.resolvedSrc);
    formatBreakdown[format] = (formatBreakdown[format] || 0) + 1;

    if (fileSizeBytes !== null && Number.isFinite(fileSizeBytes)) {
      totalSizeBytes += fileSizeBytes;
    }

    const isLoaded = img.complete && img.naturalWidth > 0;
    const altStatus: ImageItem['altStatus'] = !img.hasAltAttr
      ? 'missing'
      : (img.alt || '').trim() === ''
        ? 'empty'
        : 'present';

    const issues: ImageIssue[] = [];

    if (!isLoaded) {
      brokenCount++;
      issues.push({
        type: 'broken-image',
        severity: 'critical',
        message: 'Image failed to load or returned zero natural dimensions.',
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
        message: 'Empty alt="" attribute — confirm this image is purely decorative.',
      });
    } else if (
      img.alt &&
      /^(image|img|photo|picture|icon|graphic|banner|DSC_\d+|IMG_\d+|\S+\.(png|jpe?g|webp|gif))$/i.test(img.alt.trim())
    ) {
      issues.push({
        type: 'suspicious-alt',
        severity: 'moderate',
        message: `Alt text "${img.alt}" looks generic or like a raw filename.`,
      });
    }

    if (!img.hasExplicitDimensions && isLoaded) {
      missingDimensionsCount++;
      issues.push({
        type: 'missing-dimensions',
        severity: 'moderate',
        message: 'Missing explicit width/height attributes (may cause Cumulative Layout Shift).',
      });
    }

    if (['jpeg', 'png', 'gif', 'bmp'].includes(format) && (fileSizeBytes === null || fileSizeBytes > 20 * 1024)) {
      legacyFormatCount++;
      issues.push({
        type: 'legacy-format',
        severity: 'minor',
        message: `Legacy ${format.toUpperCase()} format — consider converting to WebP or AVIF for smaller payloads.`,
      });
    }

    if (fileSizeBytes !== null && fileSizeBytes > 500 * 1024) {
      largeFileCount++;
      issues.push({
        type: 'large-file-size',
        severity: 'serious',
        message: `Heavy image payload (${formatBytes(fileSizeBytes)}). Compress or serve responsive sizes via srcset.`,
      });
    } else if (fileSizeBytes !== null && fileSizeBytes > 250 * 1024) {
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

    if (img.isBelowFold && img.loadingAttr !== 'lazy') {
      issues.push({
        type: 'missing-lazy-load',
        severity: 'info',
        message: 'Below-the-fold image lacks loading="lazy".',
      });
    }

    images.push({
      src: img.src.slice(0, 240),
      resolvedSrc: img.resolvedSrc.slice(0, 500),
      alt: img.alt,
      altStatus,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      renderedWidth: img.renderedWidth,
      renderedHeight: img.renderedHeight,
      hasExplicitDimensions: img.hasExplicitDimensions,
      loadingAttr: img.loadingAttr,
      format,
      contentType,
      fileSizeBytes,
      fileSizeFormatted: formatBytes(fileSizeBytes),
      isLoaded,
      issues,
    });
  }

  const penalty =
    brokenCount * 18 +
    missingAltCount * 10 +
    largeFileCount * 6 +
    oversizedCount * 4 +
    Math.min(missingDimensionsCount * 3, 15) +
    Math.min(legacyFormatCount * 2, 12);

  return {
    totalImages: images.length,
    brokenCount,
    missingAltCount,
    emptyAltCount,
    missingDimensionsCount,
    legacyFormatCount,
    largeFileCount,
    oversizedCount,
    totalSizeBytes,
    totalSizeFormatted: formatBytes(totalSizeBytes),
    formatBreakdown,
    inlineSvgCount: domData.inlineSvgCount,
    inlineSvgMissingTitleCount: domData.inlineSvgMissingTitleCount,
    images,
    score: clampScore(100 - penalty),
  };
}
