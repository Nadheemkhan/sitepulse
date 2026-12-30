import { devices, type Browser, type Page } from 'playwright-core';
import type {
  ViewportIssue,
  ViewportMode,
  ViewportOrientation,
  ViewportResult,
  ViewportsAuditResult,
} from '../types.js';
import { createIsolatedAuditContext } from '../utils/browser.js';
import { clampScore } from '../utils/scoring.js';

export const SUPPORTED_VIEWPORT_MODES: readonly ViewportMode[] = ['smart', 'device', 'custom'] as const;
export const DEFAULT_VIEWPORT_MODE: ViewportMode = 'smart';
export const DEFAULT_SMART_MAX_VIEWPORTS = 5;
export const MAX_SMART_VIEWPORTS = 8;
export const REPRESENTATIVE_WIDTHS: readonly number[] = [320, 375, 768, 1024, 1440] as const;

export const CUSTOM_WIDTH_MIN = 200;
export const CUSTOM_WIDTH_MAX = 3840;
export const CUSTOM_HEIGHT_MIN = 200;
export const CUSTOM_HEIGHT_MAX = 2560;

export const DEFAULT_MAX_SCREENSHOT_BYTES = 350 * 1024;
export const DEFAULT_MAX_TOTAL_SCREENSHOT_BYTES = 3 * 1024 * 1024;

export const DEVICE_PRESETS: readonly string[] = [
  'iPhone 14',
  'Pixel 7',
  'iPad Pro 11',
  'Desktop Chrome',
  'Desktop Safari',
] as const;

export const DEFAULT_DEVICE_NAMES: readonly string[] = [
  'iPhone 14',
  'Pixel 7',
  'iPad Pro 11',
  'Desktop Chrome',
] as const;

export interface ViewportSpec {
  name: string;
  label: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
  userAgent?: string;
  selectionReason: string;
  deviceName?: string;
  orientation?: ViewportOrientation;
}

export interface DiscoveredBreakpointsResult {
  breakpoints: number[];
  stylesheetsInspected: number;
  stylesheetsInaccessible: number;
  note: string;
}

export interface ViewportsAuditOptions {
  includeScreenshots?: boolean;
  timeoutMs?: number;
  /** Optional wall-clock deadline (epoch ms) for the responsive stage; returns partial results if reached. */
  stageDeadlineMs?: number;
  mode?: ViewportMode;
  maxViewports?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  viewportOrientation?: ViewportOrientation;
  deviceNames?: string[];
  allowPrivateUrls?: boolean;
  allowedHosts?: string[];
  signal?: AbortSignal;
  preDiscoveredBreakpoints?: DiscoveredBreakpointsResult;
  maxScreenshotBytes?: number;
  maxTotalScreenshotBytes?: number;
}

export function validateViewportMode(value: unknown): ViewportMode {
  if (value === undefined || value === null || String(value).trim() === '') {
    return DEFAULT_VIEWPORT_MODE;
  }
  const normalized = String(value).trim().toLowerCase();
  if ((SUPPORTED_VIEWPORT_MODES as readonly string[]).includes(normalized)) {
    return normalized as ViewportMode;
  }
  throw new Error(
    `Unsupported viewport mode "${String(value)}". Supported modes: ${SUPPORTED_VIEWPORT_MODES.join(', ')}.`
  );
}

export function validateOrientation(value: unknown): ViewportOrientation {
  if (value === undefined || value === null || String(value).trim() === '') {
    return 'portrait';
  }
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'portrait' || normalized === 'landscape') {
    return normalized;
  }
  throw new Error(`Unsupported orientation "${String(value)}". Supported values: portrait, landscape.`);
}

export function validateCustomViewport(
  widthInput: unknown,
  heightInput: unknown,
  orientationInput?: unknown
): { width: number; height: number; orientation: ViewportOrientation } {
  const width = Number(widthInput);
  const height = Number(heightInput);

  if (!Number.isFinite(width) || !Number.isInteger(width) || width < CUSTOM_WIDTH_MIN || width > CUSTOM_WIDTH_MAX) {
    throw new Error(
      `Invalid custom viewport width "${String(widthInput)}". Must be an integer between ${CUSTOM_WIDTH_MIN} and ${CUSTOM_WIDTH_MAX}.`
    );
  }
  if (!Number.isFinite(height) || !Number.isInteger(height) || height < CUSTOM_HEIGHT_MIN || height > CUSTOM_HEIGHT_MAX) {
    throw new Error(
      `Invalid custom viewport height "${String(heightInput)}". Must be an integer between ${CUSTOM_HEIGHT_MIN} and ${CUSTOM_HEIGHT_MAX}.`
    );
  }

  let orientation: ViewportOrientation;
  if (orientationInput === undefined || orientationInput === null || String(orientationInput).trim() === '') {
    orientation = width >= height ? 'landscape' : 'portrait';
  } else {
    orientation = validateOrientation(orientationInput);
  }

  // Ensure dimensions align with requested orientation
  if (orientation === 'landscape' && height > width) {
    return { width: height, height: width, orientation };
  }
  if (orientation === 'portrait' && width > height) {
    return { width: height, height: width, orientation };
  }
  return { width, height, orientation };
}

export function validateDeviceNames(input?: unknown): string[] {
  if (input === undefined || input === null) {
    return [...DEFAULT_DEVICE_NAMES];
  }
  const rawList = Array.isArray(input) ? input : [input];
  const cleaned = rawList.map((d) => String(d).trim()).filter(Boolean);
  if (cleaned.length === 0) return [...DEFAULT_DEVICE_NAMES];
  for (const name of cleaned) {
    if (!devices[name]) {
      throw new Error(
        `Unsupported Playwright device descriptor "${name}". Available presets: ${DEVICE_PRESETS.join(', ')}.`
      );
    }
  }
  return Array.from(new Set(cleaned)).slice(0, DEFAULT_SMART_MAX_VIEWPORTS);
}

/**
 * Pure parser extracting numeric min-width / max-width breakpoint values from CSS media query strings.
 * Converts em/rem using a 16px root baseline and filters to 240px–2560px.
 */
export function extractBreakpointsFromMediaTexts(mediaTexts: string[]): number[] {
  const found = new Set<number>();
  const pattern = /(?:min|max)-width\s*:\s*([\d.]+)\s*(px|em|rem)/gi;

  for (const text of mediaTexts) {
    if (!text) continue;
    let match: RegExpExecArray | null;
    pattern.lastIndex = 0;
    while ((match = pattern.exec(text)) !== null) {
      const value = Number(match[1]);
      const unit = match[2].toLowerCase();
      if (!Number.isFinite(value) || value <= 0) continue;
      const px = unit === 'px' ? Math.round(value) : Math.round(value * 16);
      if (px >= 240 && px <= 2560) {
        found.add(px);
      }
    }
  }

  return Array.from(found).sort((a, b) => a - b);
}

function defaultHeightForWidth(width: number): number {
  if (width <= 480) return 812;
  if (width <= 900) return 1024;
  return 900;
}

function roleNameForWidth(width: number): string {
  if (width <= 480) return `mobile-${width}`;
  if (width <= 1024) return `tablet-${width}`;
  return `desktop-${width}`;
}

/**
 * Builds up to `maxViewports` deduplicated viewport specs for Smart Scan:
 * - Always includes representative widths (320, 375, 768, 1024, 1440) when budget allows.
 * - For discovered CSS breakpoints, adds `bp - 1`, `bp`, and `bp + 1` transition probes.
 * - Deduplicates identical widths, preserving the most specific selection reason.
 */
export function buildSmartViewportSpecs(
  discoveredBreakpoints: number[],
  maxViewports = DEFAULT_SMART_MAX_VIEWPORTS
): ViewportSpec[] {
  const cap = Math.max(1, Math.min(maxViewports, 12));
  const candidates = new Map<number, { priority: number; reason: string }>();

  const addCandidate = (width: number, priority: number, reason: string) => {
    const w = Math.max(CUSTOM_WIDTH_MIN, Math.min(CUSTOM_WIDTH_MAX, Math.round(width)));
    const existing = candidates.get(w);
    if (!existing || priority > existing.priority) {
      candidates.set(w, { priority, reason });
    }
  };

  // Representative baseline widths (always high priority so mobile/tablet/desktop coverage holds)
  for (const rep of REPRESENTATIVE_WIDTHS) {
    const label = rep <= 375 ? 'Representative mobile width' : rep <= 1024 ? 'Representative tablet width' : 'Representative desktop width';
    addCandidate(rep, rep === 375 || rep === 768 || rep === 1440 ? 90 : 75, `${label} (${rep}px)`);
  }

  // Discovered CSS breakpoint transitions (at, below, above)
  const uniqueBps = Array.from(new Set(discoveredBreakpoints)).sort((a, b) => a - b);
  for (const bp of uniqueBps) {
    addCandidate(bp, 85, `Discovered CSS breakpoint (${bp}px)`);
    addCandidate(bp - 1, 70, `1px below discovered breakpoint ${bp}px`);
    addCandidate(bp + 1, 68, `1px above discovered breakpoint ${bp}px`);
  }

  // Choose top-priority specs up to `cap`, preferring distinct regions when breaking ties
  const ranked = Array.from(candidates.entries())
    .sort((a, b) => b[1].priority - a[1].priority || a[0] - b[0])
    .slice(0, cap)
    .sort((a, b) => a[0] - b[0]);

  return ranked.map(([width, meta]) => {
    const isMobile = width <= 768;
    const height = defaultHeightForWidth(width);
    const kind = width <= 480 ? 'Mobile' : width <= 1024 ? 'Tablet' : 'Desktop';
    return {
      name: roleNameForWidth(width),
      label: `${kind} (${width}×${height})`,
      width,
      height,
      deviceScaleFactor: width <= 480 ? 2 : 1,
      isMobile,
      hasTouch: isMobile,
      selectionReason: meta.reason,
      orientation: width >= height ? 'landscape' : 'portrait',
    };
  });
}

function buildDeviceViewportSpecs(deviceNames?: string[]): ViewportSpec[] {
  const chosen = validateDeviceNames(deviceNames);
  return chosen.map((name) => {
    const d = devices[name];
    return {
      name: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      label: `${name} (${d.viewport.width}×${d.viewport.height})`,
      width: d.viewport.width,
      height: d.viewport.height,
      deviceScaleFactor: d.deviceScaleFactor,
      isMobile: d.isMobile,
      hasTouch: d.hasTouch,
      userAgent: d.userAgent,
      deviceName: name,
      selectionReason: `Playwright device descriptor: ${name}`,
      orientation: d.viewport.width >= d.viewport.height ? 'landscape' : 'portrait',
    };
  });
}

export async function extractBreakpointsFromPage(page: Page): Promise<DiscoveredBreakpointsResult> {
  const result = await page.evaluate(() => {
    const mediaTexts: string[] = [];
    let inspected = 0;
    let inaccessible = 0;

    const walkRules = (rules: CSSRuleList | undefined) => {
      if (!rules) return;
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSMediaRule) {
          if (rule.conditionText) mediaTexts.push(rule.conditionText);
          else if (rule.media?.mediaText) mediaTexts.push(rule.media.mediaText);
          walkRules(rule.cssRules);
        } else if ('cssRules' in rule) {
          try {
            walkRules((rule as CSSGroupingRule).cssRules);
          } catch {
            // ignore nested rule access error
          }
        }
      }
    };

    for (const sheet of Array.from(document.styleSheets)) {
      try {
        if (sheet.media?.mediaText) mediaTexts.push(sheet.media.mediaText);
        walkRules(sheet.cssRules);
        inspected++;
      } catch {
        // Cross-origin stylesheet without CORS headers
        inaccessible++;
      }
    }

    return { mediaTexts, inspected, inaccessible };
  });

  const breakpoints = extractBreakpointsFromMediaTexts(result.mediaTexts);
  const note =
    result.inaccessible > 0
      ? `Inspected ${result.inspected} accessible stylesheet(s); ${result.inaccessible} cross-origin stylesheet(s) could not be read due to CORS. Not all responsive breakpoints may have been discovered.`
      : `Inspected ${result.inspected} accessible stylesheet(s) and discovered ${breakpoints.length} CSS breakpoint(s). Inline JS matchMedia or dynamic breakpoints may not be discovered.`;

  return {
    breakpoints,
    stylesheetsInspected: result.inspected,
    stylesheetsInaccessible: result.inaccessible,
    note,
  };
}

async function waitForBoundedStabilization(page: Page, maxWaitMs = 2500): Promise<void> {
  try {
    await page.evaluate(async (budget: number) => {
      const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const waitLoad =
        document.readyState === 'complete'
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              window.addEventListener('load', () => resolve(), { once: true });
            });
      const waitFonts =
        document.fonts && document.fonts.ready ? document.fonts.ready.catch(() => {}) : Promise.resolve();
      await Promise.race([Promise.all([waitLoad, waitFonts]), delay(budget)]);
    }, maxWaitMs);
  } catch {
    // ignore transient evaluation errors while navigating
  }
  await page.waitForTimeout(200).catch(() => {});
}

async function discoverPageBreakpoints(
  browser: Browser,
  url: string,
  timeoutMs: number,
  options: { allowPrivateUrls?: boolean; allowedHosts?: string[] } = {}
): Promise<DiscoveredBreakpointsResult> {
  const context = await createIsolatedAuditContext(
    browser,
    { viewport: { width: 1440, height: 900 } },
    { allowPrivate: options.allowPrivateUrls ?? false, allowedHosts: options.allowedHosts }
  );
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: Math.min(timeoutMs, 15_000) });
    await waitForBoundedStabilization(page, 2000);
    return await extractBreakpointsFromPage(page);
  } catch (err) {
    return {
      breakpoints: [],
      stylesheetsInspected: 0,
      stylesheetsInaccessible: 0,
      note: `Could not inspect stylesheets (${err instanceof Error ? err.message : String(err)}); using representative widths only.`,
    };
  } finally {
    await context.close().catch(() => {});
  }
}

export async function runViewportsAudit(
  browser: Browser,
  url: string,
  options: ViewportsAuditOptions = {}
): Promise<ViewportsAuditResult> {
  const mode = validateViewportMode(options.mode);
  const includeScreenshots = options.includeScreenshots !== false;
  const timeoutMs = Math.max(5_000, Math.min(options.timeoutMs ?? 20_000, 30_000));
  const stageDeadlineMs = options.stageDeadlineMs;
  const maxScreenshotBytes = options.maxScreenshotBytes ?? DEFAULT_MAX_SCREENSHOT_BYTES;
  const maxTotalScreenshotBytes = options.maxTotalScreenshotBytes ?? DEFAULT_MAX_TOTAL_SCREENSHOT_BYTES;
  let totalScreenshotBytes = 0;

  let specs: ViewportSpec[] = [];
  let discoveredBreakpoints: number[] | undefined;
  let stylesheetsInspected: number | undefined;
  let stylesheetsInaccessible: number | undefined;
  let breakpointDiscoveryNote: string | undefined;

  if (mode === 'custom') {
    const custom = validateCustomViewport(
      options.viewportWidth,
      options.viewportHeight,
      options.viewportOrientation
    );
    specs = [
      {
        name: `custom-${custom.width}x${custom.height}`,
        label: `Custom (${custom.width}×${custom.height}, ${custom.orientation})`,
        width: custom.width,
        height: custom.height,
        deviceScaleFactor: custom.width <= 480 ? 2 : 1,
        isMobile: custom.width <= 768,
        hasTouch: custom.width <= 768,
        orientation: custom.orientation,
        selectionReason: `User-specified custom viewport (${custom.orientation})`,
      },
    ];
  } else if (mode === 'device') {
    specs = buildDeviceViewportSpecs(options.deviceNames);
  } else {
    const discovery =
      options.preDiscoveredBreakpoints ??
      (await discoverPageBreakpoints(browser, url, timeoutMs, {
        allowPrivateUrls: options.allowPrivateUrls,
        allowedHosts: options.allowedHosts,
      }));
    discoveredBreakpoints = discovery.breakpoints;
    stylesheetsInspected = discovery.stylesheetsInspected;
    stylesheetsInaccessible = discovery.stylesheetsInaccessible;
    breakpointDiscoveryNote = discovery.note;
    specs = buildSmartViewportSpecs(
      discovery.breakpoints,
      Math.max(1, Math.min(options.maxViewports ?? DEFAULT_SMART_MAX_VIEWPORTS, MAX_SMART_VIEWPORTS))
    );
  }

  const viewports: ViewportResult[] = [];
  const failedViewports: Array<{ label: string; width: number; height: number; reason: string }> = [];
  let hasViewportMeta = false;
  let viewportMetaContent: string | null = null;
  let stageTimedOut = false;

  // Reuse isolated browser context across viewports sharing the same mobile/touch/DPR/UA profile
  // to avoid repeated cold page navigations and duplicate asset downloads.
  let activeProfileKey: string | null = null;
  let activeContext: Awaited<ReturnType<typeof createIsolatedAuditContext>> | null = null;
  let activePage: Page | null = null;

  const closeActiveContext = async () => {
    activeProfileKey = null;
    activePage = null;
    if (activeContext) {
      await activeContext.close().catch(() => {});
      activeContext = null;
    }
  };

  try {
    for (let idx = 0; idx < specs.length; idx++) {
      const spec = specs[idx];
      if (options.signal?.aborted) {
        throw new Error('Responsive & Visual Quality audit cancelled.');
      }

      const remainingMs = stageDeadlineMs ? stageDeadlineMs - Date.now() : 60_000;
      if (stageDeadlineMs && remainingMs < 2500) {
        stageTimedOut = true;
        for (let r = idx; r < specs.length; r++) {
          const rem = specs[r];
          failedViewports.push({
            label: rem.label,
            width: rem.width,
            height: rem.height,
            reason: 'Skipped after Responsive & Visual Quality stage timeout budget was reached.',
          });
        }
        break;
      }

      const perViewportNavTimeout = Math.max(
        3_000,
        Math.min(timeoutMs, stageDeadlineMs ? Math.max(3_000, remainingMs - 2_000) : timeoutMs)
      );
      const profileKey = `${spec.isMobile}|${spec.hasTouch}|${spec.deviceScaleFactor}|${spec.userAgent || ''}`;

      try {
        if (activeProfileKey !== profileKey || !activeContext || !activePage || activePage.isClosed()) {
          await closeActiveContext();
          activeContext = await createIsolatedAuditContext(
            browser,
            {
              viewport: { width: spec.width, height: spec.height },
              deviceScaleFactor: spec.deviceScaleFactor,
              isMobile: spec.isMobile,
              hasTouch: spec.hasTouch,
              userAgent: spec.userAgent,
            },
            { allowPrivate: options.allowPrivateUrls ?? false, allowedHosts: options.allowedHosts }
          );
          activePage = await activeContext.newPage();
          activeProfileKey = profileKey;
          await activePage.goto(url, { waitUntil: 'domcontentloaded', timeout: perViewportNavTimeout });
          await waitForBoundedStabilization(activePage, Math.min(2500, Math.max(500, remainingMs - 2500)));
        } else {
          await activePage.setViewportSize({ width: spec.width, height: spec.height });
          await activePage.evaluate(() => window.dispatchEvent(new Event('resize'))).catch(() => {});
          await activePage.waitForTimeout(250).catch(() => {});
        }

        const page = activePage;

      const metrics = await page.evaluate((isTouchDevice: boolean) => {
        const vpMeta = document.querySelector('meta[name="viewport"]');
        const vpContent = vpMeta?.getAttribute('content') || null;
        const clientWidth = document.documentElement.clientWidth;
        const innerHeight = window.innerHeight;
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

        const isHiddenOrOffCanvas = (el: Element): boolean => {
          let cur: Element | null = el;
          while (cur && cur !== document.documentElement) {
            const st = getComputedStyle(cur);
            if (
              st.display === 'none' ||
              st.visibility === 'hidden' ||
              Number(st.opacity) === 0 ||
              cur.getAttribute('aria-hidden') === 'true' ||
              cur.hasAttribute('inert')
            ) {
              return true;
            }
            const role = (cur.getAttribute('role') || '').toLowerCase();
            if ((role === 'dialog' || role === 'menu') && st.opacity === '0') {
              return true;
            }
            cur = cur.parentElement;
          }
          return false;
        };

        const isInsideIntentionalScrollOrClip = (el: Element): boolean => {
          let cur: Element | null = el.parentElement;
          while (cur && cur !== document.body && cur !== document.documentElement) {
            const st = getComputedStyle(cur);
            const cls = typeof cur.className === 'string' ? cur.className.toLowerCase() : '';
            if (st.overflowX === 'auto' || st.overflowX === 'scroll') return true;
            if (st.overflowX === 'hidden' || st.overflowX === 'clip') return true;
            if (/carousel|swiper|slick|slider|marquee|off-?canvas|drawer|sidebar-nav/.test(cls)) return true;
            cur = cur.parentElement;
          }
          return false;
        };

        const isAnimating = (el: Element): boolean => {
          const st = getComputedStyle(el);
          return (
            (st.animationName && st.animationName !== 'none' && st.animationPlayState === 'running') ||
            st.transitionDuration !== '0s'
          );
        };

        // 1. Overflowing elements (skipping hidden, off-canvas, fixed, and intentional scroll/carousel containers)
        const overflowing: Array<{ selector: string; right: number; isImg: boolean }> = [];
        const allEls = Array.from(document.querySelectorAll('body *')).slice(0, 600);
        for (const el of allEls) {
          if (isHiddenOrOffCanvas(el) || isInsideIntentionalScrollOrClip(el)) continue;
          const style = getComputedStyle(el);
          if (style.position === 'fixed') continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (rect.right > clientWidth + 2 && rect.left < clientWidth) {
            overflowing.push({
              selector: getSelector(el),
              right: Math.round(rect.right),
              isImg: el.tagName === 'IMG',
            });
          }
        }

        // 2. Small tap targets (< 24x24px per WCAG 2.2 SC 2.5.8)
        const minTarget = isTouchDevice ? 24 : 24;
        const interactive = Array.from(
          document.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, [role="button"]')
        );
        const smallTargets: Array<{ selector: string; w: number; h: number }> = [];
        for (const el of interactive) {
          if (isHiddenOrOffCanvas(el)) continue;
          const style = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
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

        // 3. Small text (< 11.5px)
        const smallText: Array<{ selector: string; size: number }> = [];
        const textEls = Array.from(document.querySelectorAll('p, a, span, li, label, button, td, th')).slice(0, 300);
        for (const el of textEls) {
          if (isHiddenOrOffCanvas(el)) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const text = (el.textContent || '').trim();
          if (!text) continue;
          const fontSize = parseFloat(getComputedStyle(el).fontSize);
          if (Number.isFinite(fontSize) && fontSize < 11.5) {
            smallText.push({ selector: getSelector(el), size: Math.round(fontSize * 10) / 10 });
          }
        }

        // 4. Text clipping (skipping intentional ellipsis / line-clamp truncation)
        const clippedTexts: Array<{ selector: string; detail: string }> = [];
        const clipCandidates = Array.from(document.querySelectorAll('h1, h2, h3, h4, p, a, button, label, li')).slice(0, 220);
        for (const el of clipCandidates) {
          if (isHiddenOrOffCanvas(el)) continue;
          const style = getComputedStyle(el);
          if (style.textOverflow === 'ellipsis') continue;
          if ((style as CSSStyleDeclaration & { webkitLineClamp?: string }).webkitLineClamp && (style as CSSStyleDeclaration & { webkitLineClamp?: string }).webkitLineClamp !== 'none') continue;
          if (el.clientWidth === 0 || el.clientHeight === 0) continue;
          const clipsX = (style.overflowX === 'hidden' || style.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 4;
          const clipsY = (style.overflowY === 'hidden' || style.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 4;
          const hasText = (el.textContent || '').trim().length > 0;
          if (hasText && (clipsX || clipsY)) {
            clippedTexts.push({
              selector: getSelector(el),
              detail: clipsX ? `${el.scrollWidth}px > ${el.clientWidth}px width` : `${el.scrollHeight}px > ${el.clientHeight}px height`,
            });
          }
        }

        // 5. Suspicious element overlaps (visible non-nested text/interactive blocks)
        const overlaps: Array<{ selector: string; detail: string }> = [];
        const overlapCandidates = Array.from(
          document.querySelectorAll('main h1, main h2, main h3, main p, main button, main a[href], header a[href], header button')
        )
          .filter((el) => !isHiddenOrOffCanvas(el) && !isAnimating(el))
          .slice(0, 60)
          .map((el) => ({ el, rect: el.getBoundingClientRect(), pos: getComputedStyle(el).position }))
          .filter((entry) => entry.rect.width >= 16 && entry.rect.height >= 12 && entry.rect.bottom > 0 && entry.rect.top < innerHeight);

        for (let i = 0; i < overlapCandidates.length && overlaps.length < 6; i++) {
          for (let j = i + 1; j < overlapCandidates.length && overlaps.length < 6; j++) {
            const a = overlapCandidates[i];
            const b = overlapCandidates[j];
            if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
            // Skip intentionally stacked fixed/absolute overlays
            if (a.pos === 'absolute' || b.pos === 'absolute') continue;
            const ix = Math.max(0, Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left));
            const iy = Math.max(0, Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top));
            const interArea = ix * iy;
            if (interArea <= 0) continue;
            const minArea = Math.min(a.rect.width * a.rect.height, b.rect.width * b.rect.height);
            if (minArea > 0 && interArea / minArea > 0.28) {
              overlaps.push({
                selector: `${getSelector(a.el)} × ${getSelector(b.el)}`,
                detail: `${Math.round((interArea / minArea) * 100)}% bounding-box overlap`,
              });
            }
          }
        }

        // 6. Fixed/sticky obstruction covering > 22% of viewport height
        const obstructions: Array<{ selector: string; pct: number }> = [];
        const posEls = Array.from(document.querySelectorAll('body *')).slice(0, 350);
        for (const el of posEls) {
          if (isHiddenOrOffCanvas(el)) continue;
          const style = getComputedStyle(el);
          if (style.position !== 'fixed' && style.position !== 'sticky') continue;
          const rect = el.getBoundingClientRect();
          if (rect.width < clientWidth * 0.5 || rect.height <= 0) continue;
          // Exclude full-screen modals/dialogs
          const role = (el.getAttribute('role') || '').toLowerCase();
          if (role === 'dialog' || rect.height >= innerHeight * 0.9) continue;
          const pct = Math.round((rect.height / innerHeight) * 100);
          if (pct > 22) {
            obstructions.push({ selector: getSelector(el), pct });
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
          clippedTexts: clippedTexts.slice(0, 8),
          clippedTextsCount: clippedTexts.length,
          overlaps: overlaps.slice(0, 6),
          overlapsCount: overlaps.length,
          obstructions: obstructions.slice(0, 4),
          obstructionsCount: obstructions.length,
        };
      }, spec.hasTouch);

      if (spec.isMobile || !hasViewportMeta) {
        hasViewportMeta = Boolean(metrics.vpContent);
        viewportMetaContent = metrics.vpContent;
      }

      const issues: ViewportIssue[] = [];
      let penalty = 0;

      const pushIssue = (issue: Omit<ViewportIssue, 'viewportWidth' | 'viewportHeight' | 'viewportLabel'>) => {
        issues.push({
          ...issue,
          viewportWidth: spec.width,
          viewportHeight: spec.height,
          viewportLabel: spec.label,
        });
      };

      if (metrics.overflowPx > 2) {
        pushIssue({
          type: 'horizontal-overflow',
          severity: spec.isMobile ? 'critical' : 'serious',
          status: 'Confirmed',
          message: `[${spec.width}×${spec.height}] Horizontal overflow of ${metrics.overflowPx}px detected (content ${metrics.scrollWidth}px vs viewport ${metrics.clientWidth}px).`,
          detail: metrics.overflowing.map((o) => `${o.selector} (right: ${o.right}px)`).slice(0, 4).join(', '),
        });
        penalty += spec.isMobile ? 28 : 18;
      }

      const overflowImgs = metrics.overflowing.filter((o) => o.isImg);
      if (overflowImgs.length > 0) {
        pushIssue({
          type: 'image-overflow',
          severity: 'serious',
          status: 'Confirmed',
          message: `[${spec.width}×${spec.height}] ${overflowImgs.length} image(s) extend past the viewport boundary.`,
          selector: overflowImgs[0].selector,
        });
        penalty += 10;
      }

      if (metrics.smallTargetsCount > 0) {
        pushIssue({
          type: 'small-tap-target',
          severity: spec.isMobile ? 'serious' : 'moderate',
          status: 'Confirmed',
          message: `[${spec.width}×${spec.height}] ${metrics.smallTargetsCount} interactive control(s) smaller than 24×24px (WCAG 2.2 SC 2.5.8).`,
          selector: metrics.smallTargets[0].selector,
          detail: metrics.smallTargets
            .slice(0, 4)
            .map((t) => `${t.selector} (${t.w}×${t.h}px)`)
            .join(', '),
        });
        penalty += Math.min(metrics.smallTargetsCount * 3, 18);
      }

      if (metrics.smallTextCount > 0) {
        pushIssue({
          type: 'small-text',
          severity: 'moderate',
          status: 'Needs Review',
          message: `[${spec.width}×${spec.height}] ${metrics.smallTextCount} text element(s) use font-size below 11.5px.`,
          selector: metrics.smallText[0].selector,
          detail: metrics.smallText
            .slice(0, 4)
            .map((t) => `${t.selector} (${t.size}px)`)
            .join(', '),
        });
        penalty += Math.min(metrics.smallTextCount * 2, 10);
      }

      if (metrics.clippedTextsCount > 0) {
        pushIssue({
          type: 'text-clipping',
          severity: 'moderate',
          status: 'Needs Review',
          message: `[${spec.width}×${spec.height}] ${metrics.clippedTextsCount} element(s) may clip text inside an overflow-hidden/clip container.`,
          selector: metrics.clippedTexts[0].selector,
          detail: metrics.clippedTexts
            .slice(0, 4)
            .map((t) => `${t.selector} (${t.detail})`)
            .join(', '),
        });
      }

      if (metrics.overlapsCount > 0) {
        pushIssue({
          type: 'element-overlap',
          severity: 'moderate',
          status: 'Needs Review',
          message: `[${spec.width}×${spec.height}] ${metrics.overlapsCount} suspicious element overlap(s) detected.`,
          selector: metrics.overlaps[0].selector,
          detail: metrics.overlaps
            .slice(0, 3)
            .map((o) => `${o.selector} (${o.detail})`)
            .join(', '),
        });
      }

      if (metrics.obstructionsCount > 0) {
        pushIssue({
          type: 'fixed-obstruction',
          severity: 'moderate',
          status: 'Needs Review',
          message: `[${spec.width}×${spec.height}] Fixed/sticky element covers ${metrics.obstructions[0].pct}% of the viewport height.`,
          selector: metrics.obstructions[0].selector,
          detail: metrics.obstructions.map((o) => `${o.selector} (${o.pct}%)`).join(', '),
        });
      }

      if (spec.isMobile && !metrics.vpContent) {
        pushIssue({
          type: 'viewport-meta',
          severity: 'critical',
          status: 'Confirmed',
          message: `[${spec.width}×${spec.height}] Missing <meta name="viewport"> tag — mobile browsers may render zoomed-out desktop layout.`,
        });
        penalty += 25;
      } else if (metrics.vpContent && /user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b/i.test(metrics.vpContent)) {
        pushIssue({
          type: 'viewport-meta',
          severity: 'serious',
          status: 'Confirmed',
          message: `[${spec.width}×${spec.height}] Viewport meta restricts pinch-to-zoom (${metrics.vpContent}).`,
          detail: metrics.vpContent,
        });
        penalty += 12;
      }

      let screenshotBase64: string | undefined;
      let annotatedScreenshotBase64: string | undefined;
      let highlightedElementsCount = 0;
      let fullPageScreenshotBase64: string | undefined;
      if (includeScreenshots) {
        const captureBoundedJpeg = async (fullPage: boolean, initialQuality: number): Promise<string | undefined> => {
          if (totalScreenshotBytes >= maxTotalScreenshotBytes) return undefined;
          const shotBudget = stageDeadlineMs ? Math.max(1500, Math.min(8000, stageDeadlineMs - Date.now() - 500)) : 8000;
          if (stageDeadlineMs && stageDeadlineMs - Date.now() < 1500) return undefined;
          let quality = initialQuality;
          for (let attempt = 0; attempt < 3; attempt++) {
            const buf = await page.screenshot({ type: 'jpeg', quality, fullPage, timeout: shotBudget });
            if (buf.byteLength <= maxScreenshotBytes || quality <= 35) {
              if (totalScreenshotBytes + buf.byteLength <= maxTotalScreenshotBytes) {
                totalScreenshotBytes += buf.byteLength;
                return buf.toString('base64');
              }
              return undefined;
            }
            quality = Math.max(35, quality - 18);
          }
          return undefined;
        };

        screenshotBase64 = await captureBoundedJpeg(false, 70);

        const hasFullPageBudget = !stageDeadlineMs || stageDeadlineMs - Date.now() >= 5000;
        if (hasFullPageBudget && metrics.scrollHeight <= 4200 && specs.length <= 5 && (spec.width === 375 || spec.width === 1440 || specs.length <= 3)) {
          fullPageScreenshotBase64 = await captureBoundedJpeg(true, 55);
        } else if (hasFullPageBudget && metrics.scrollHeight <= 3200 && specs.length > 5 && (spec.width === 375 || spec.width === 1440)) {
          fullPageScreenshotBase64 = await captureBoundedJpeg(true, 50);
        }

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
              if (rect.right > clientWidth + 2 && rect.left < clientWidth) {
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
            annotatedScreenshotBase64 = await captureBoundedJpeg(false, 68);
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
        hasTouch: spec.hasTouch,
        selectionReason: spec.selectionReason,
        deviceName: spec.deviceName,
        orientation: spec.orientation,
        scrollWidth: metrics.scrollWidth,
        clientWidth: metrics.clientWidth,
        scrollHeight: metrics.scrollHeight,
        hasHorizontalOverflow: metrics.overflowPx > 2,
        overflowPx: metrics.overflowPx,
        smallTapTargetsCount: metrics.smallTargetsCount,
        smallTextElementsCount: metrics.smallTextCount,
        textClippingCount: metrics.clippedTextsCount,
        overlapCount: metrics.overlapsCount,
        fixedObstructionCount: metrics.obstructionsCount,
        overflowingElementsCount: metrics.overflowingCount,
        issues,
        screenshotBase64,
        annotatedScreenshotBase64,
        highlightedElementsCount,
        screenshotMimeType: includeScreenshots ? 'image/jpeg' : undefined,
        fullPageScreenshotBase64,
        score: clampScore(100 - penalty),
      });
      } catch (err) {
        if (options.signal?.aborted) {
          throw new Error('Responsive & Visual Quality audit cancelled.');
        }
        const reason = err instanceof Error ? err.message : String(err);
        failedViewports.push({
          label: spec.label,
          width: spec.width,
          height: spec.height,
          reason: reason.slice(0, 220),
        });
        await closeActiveContext();
      }
    }
  } finally {
    await closeActiveContext();
  }

  const avgScore =
    viewports.length > 0
      ? clampScore(viewports.reduce((sum, v) => sum + v.score, 0) / viewports.length)
      : null;

  const partialError = stageTimedOut
    ? `Responsive & Visual Quality reached its stage timeout after completing ${viewports.length}/${specs.length} viewport(s).`
    : failedViewports.length > 0 && viewports.length === 0
      ? `All ${failedViewports.length} viewport check(s) failed (${failedViewports[0].reason}).`
      : undefined;

  return {
    mode,
    viewports,
    failedViewports: failedViewports.length > 0 ? failedViewports : undefined,
    hasViewportMeta,
    viewportMetaContent,
    discoveredBreakpoints,
    stylesheetsInspected,
    stylesheetsInaccessible,
    breakpointDiscoveryNote,
    score: avgScore,
    error: partialError,
  };
}
