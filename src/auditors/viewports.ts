import type { Browser } from 'playwright-core';
import type { ViewportIssue, ViewportResult, ViewportsAuditResult } from '../types.js';
import { clampScore } from '../utils/scoring.js';

interface ViewportSpec {
  name: 'desktop' | 'tablet' | 'mobile';
  label: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
}

const VIEWPORT_SPECS: ViewportSpec[] = [
  { name: 'desktop', label: 'Desktop (1440×900)', width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  { name: 'tablet', label: 'Tablet (768×1024)', width: 768, height: 1024, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
  { name: 'mobile', label: 'Mobile (375×812)', width: 375, height: 812, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
];

export async function runViewportsAudit(
  browser: Browser,
  url: string,
  options: { includeScreenshots?: boolean; timeoutMs?: number } = {}
): Promise<ViewportsAuditResult> {
  const includeScreenshots = options.includeScreenshots !== false;
  const timeoutMs = options.timeoutMs ?? 30000;
  const viewports: ViewportResult[] = [];
  let hasViewportMeta = false;
  let viewportMetaContent: string | null = null;

  for (const spec of VIEWPORT_SPECS) {
    const context = await browser.newContext({
      viewport: { width: spec.width, height: spec.height },
      deviceScaleFactor: spec.deviceScaleFactor,
      isMobile: spec.isMobile,
      hasTouch: spec.hasTouch,
      ignoreHTTPSErrors: true,
    });

    const page = await context.newPage();
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: timeoutMs }).catch(() =>
        page.goto(url, { waitUntil: 'load', timeout: timeoutMs })
      );
      await page.waitForTimeout(350);

      const metrics = await page.evaluate((isTouchDevice: boolean) => {
        const vpMeta = document.querySelector('meta[name="viewport"]');
        const vpContent = vpMeta?.getAttribute('content') || null;
        const clientWidth = document.documentElement.clientWidth;
        const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth || 0);
        const scrollHeight = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
        const overflowPx = Math.max(0, scrollWidth - clientWidth);

        const getSelector = (el: Element): string => {
          if (el.id) return `#${el.id}`;
          const tag = el.tagName.toLowerCase();
          const cls =
            typeof el.className === 'string' && el.className.trim()
              ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
              : '';
          return `${tag}${cls}`;
        };

        // Detect overflowing elements
        const overflowing: Array<{ selector: string; right: number; isImg: boolean }> = [];
        const allEls = Array.from(document.querySelectorAll('body *')).slice(0, 600);
        for (const el of allEls) {
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'fixed') continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (rect.right > clientWidth + 2) {
            overflowing.push({
              selector: getSelector(el),
              right: Math.round(rect.right),
              isImg: el.tagName === 'IMG',
            });
          }
        }

        // Detect small tap targets (WCAG 2.2 Target Size Minimum: 24x24px; recommended 44x44px on touch)
        const minTarget = isTouchDevice ? 24 : 24;
        const interactive = Array.from(
          document.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, [role="button"]')
        );
        const smallTargets: Array<{ selector: string; w: number; h: number }> = [];
        for (const el of interactive) {
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          // Exclude inline links inside paragraphs for gentler accuracy
          const isInlineInText =
            el.tagName === 'A' &&
            style.display === 'inline' &&
            Boolean(el.closest('p, li, dd, blockquote'));
          if (isInlineInText) continue;
          if (rect.width < minTarget || rect.height < minTarget) {
            smallTargets.push({
              selector: getSelector(el),
              w: Math.round(rect.width),
              h: Math.round(rect.height),
            });
          }
        }

        // Detect tiny unreadable font sizes (< 12px)
        const smallText: Array<{ selector: string; size: number }> = [];
        const textEls = Array.from(document.querySelectorAll('p, a, span, li, label, button, td, th')).slice(0, 300);
        for (const el of textEls) {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const text = (el.textContent || '').trim();
          if (!text) continue;
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const fontSize = parseFloat(style.fontSize);
          if (Number.isFinite(fontSize) && fontSize < 11.5) {
            smallText.push({ selector: getSelector(el), size: Math.round(fontSize * 10) / 10 });
          }
        }

        return {
          vpContent,
          clientWidth,
          scrollWidth,
          scrollHeight,
          overflowPx,
          overflowing: overflowing.slice(0, 10),
          overflowingCount: overflowing.length,
          smallTargets: smallTargets.slice(0, 10),
          smallTargetsCount: smallTargets.length,
          smallText: smallText.slice(0, 8),
          smallTextCount: smallText.length,
        };
      }, spec.hasTouch);

      if (spec.name === 'mobile' || !hasViewportMeta) {
        hasViewportMeta = Boolean(metrics.vpContent);
        viewportMetaContent = metrics.vpContent;
      }

      const issues: ViewportIssue[] = [];
      let penalty = 0;

      if (metrics.overflowPx > 2) {
        issues.push({
          type: 'horizontal-overflow',
          severity: spec.name === 'mobile' ? 'critical' : 'serious',
          message: `Horizontal overflow of ${metrics.overflowPx}px detected (content width ${metrics.scrollWidth}px vs viewport ${metrics.clientWidth}px).`,
          detail: metrics.overflowing.map((o) => `${o.selector} (right: ${o.right}px)`).slice(0, 4).join(', '),
        });
        penalty += spec.name === 'mobile' ? 28 : 18;
      }

      const overflowImgs = metrics.overflowing.filter((o) => o.isImg);
      if (overflowImgs.length > 0) {
        issues.push({
          type: 'image-overflow',
          severity: 'serious',
          message: `${overflowImgs.length} image(s) extend past the ${spec.name} viewport boundary.`,
          selector: overflowImgs[0].selector,
        });
        penalty += 10;
      }

      if (metrics.smallTargetsCount > 0) {
        issues.push({
          type: 'small-tap-target',
          severity: spec.isMobile ? 'serious' : 'moderate',
          message: `${metrics.smallTargetsCount} interactive control(s) smaller than 24×24px (WCAG 2.2 Target Size Minimum).`,
          selector: metrics.smallTargets[0].selector,
          detail: metrics.smallTargets
            .slice(0, 4)
            .map((t) => `${t.selector} (${t.w}×${t.h}px)`)
            .join(', '),
        });
        penalty += Math.min(metrics.smallTargetsCount * 3, 18);
      }

      if (metrics.smallTextCount > 0) {
        issues.push({
          type: 'small-text',
          severity: 'moderate',
          message: `${metrics.smallTextCount} text element(s) use font-size below 11.5px.`,
          selector: metrics.smallText[0].selector,
          detail: metrics.smallText
            .slice(0, 4)
            .map((t) => `${t.selector} (${t.size}px)`)
            .join(', '),
        });
        penalty += Math.min(metrics.smallTextCount * 2, 10);
      }

      if (spec.name === 'mobile' && !metrics.vpContent) {
        issues.push({
          type: 'viewport-meta',
          severity: 'critical',
          message: 'Missing <meta name="viewport"> tag — mobile browsers may render zoomed out desktop layout.',
        });
        penalty += 25;
      }

      let screenshotBase64: string | undefined;
      let annotatedScreenshotBase64: string | undefined;
      let highlightedElementsCount = 0;
      let fullPageScreenshotBase64: string | undefined;
      if (includeScreenshots) {
        const buf = await page.screenshot({ type: 'jpeg', quality: 72, fullPage: false });
        screenshotBase64 = buf.toString('base64');

        // Full page capture only if height is reasonable (avoid huge payloads)
        if (metrics.scrollHeight <= 4200) {
          const fullBuf = await page.screenshot({ type: 'jpeg', quality: 60, fullPage: true });
          fullPageScreenshotBase64 = fullBuf.toString('base64');
        }

        // Capture annotated screenshot highlighting overflowing elements & small tap targets
        if (metrics.overflowingCount > 0 || metrics.smallTargetsCount > 0) {
          highlightedElementsCount = await page.evaluate((isTouchDevice: boolean) => {
            const STYLE_ID = '__sitepulse_highlight_style';
            const style = document.createElement('style');
            style.id = STYLE_ID;
            style.textContent = `
              [data-sp-overflow] { outline: 3px dashed #dc2626 !important; outline-offset: -2px !important; }
              [data-sp-target] { outline: 2.5px dotted #d97706 !important; outline-offset: 2px !important; }
            `;
            document.head.appendChild(style);

            let count = 0;
            const clientWidth = document.documentElement.clientWidth;
            const allEls = Array.from(document.querySelectorAll('body *')).slice(0, 600);
            for (const el of allEls) {
              const cs = getComputedStyle(el);
              if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') continue;
              const rect = el.getBoundingClientRect();
              if (rect.width === 0 || rect.height === 0) continue;
              if (rect.right > clientWidth + 2) {
                el.setAttribute('data-sp-overflow', '1');
                count++;
              }
            }

            const minTarget = isTouchDevice ? 24 : 24;
            const interactive = Array.from(
              document.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, [role="button"]')
            );
            for (const el of interactive) {
              const cs = getComputedStyle(el);
              if (cs.display === 'none' || cs.visibility === 'hidden') continue;
              const rect = el.getBoundingClientRect();
              if (rect.width === 0 || rect.height === 0) continue;
              const isInlineInText =
                el.tagName === 'A' &&
                cs.display === 'inline' &&
                Boolean(el.closest('p, li, dd, blockquote'));
              if (isInlineInText) continue;
              if (rect.width < minTarget || rect.height < minTarget) {
                el.setAttribute('data-sp-target', '1');
                count++;
              }
            }
            return count;
          }, spec.hasTouch);

          if (highlightedElementsCount > 0) {
            const annBuf = await page.screenshot({ type: 'jpeg', quality: 72, fullPage: false });
            annotatedScreenshotBase64 = annBuf.toString('base64');
          }

          await page.evaluate(() => {
            document.getElementById('__sitepulse_highlight_style')?.remove();
            document.querySelectorAll('[data-sp-overflow]').forEach((el) => el.removeAttribute('data-sp-overflow'));
            document.querySelectorAll('[data-sp-target]').forEach((el) => el.removeAttribute('data-sp-target'));
          });
        }
      }

      viewports.push({
        name: spec.name,
        label: spec.label,
        width: spec.width,
        height: spec.height,
        deviceScaleFactor: spec.deviceScaleFactor,
        isMobile: spec.isMobile,
        scrollWidth: metrics.scrollWidth,
        clientWidth: metrics.clientWidth,
        scrollHeight: metrics.scrollHeight,
        hasHorizontalOverflow: metrics.overflowPx > 2,
        overflowPx: metrics.overflowPx,
        smallTapTargetsCount: metrics.smallTargetsCount,
        smallTextElementsCount: metrics.smallTextCount,
        overflowingElementsCount: metrics.overflowingCount,
        issues,
        screenshotBase64,
        annotatedScreenshotBase64,
        highlightedElementsCount,
        screenshotMimeType: includeScreenshots ? 'image/jpeg' : undefined,
        fullPageScreenshotBase64,
        score: clampScore(100 - penalty),
      });
    } finally {
      await context.close();
    }
  }

  const avgScore =
    viewports.length > 0
      ? clampScore(viewports.reduce((sum, v) => sum + v.score, 0) / viewports.length)
      : 0;

  return {
    viewports,
    hasViewportMeta,
    viewportMetaContent,
    score: avgScore,
  };
}
