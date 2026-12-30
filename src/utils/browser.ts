import fs from 'node:fs';
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions } from 'playwright-core';
import { assertSafeTargetUrl } from './url.js';

const CANDIDATE_CHROME_PATHS = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
].filter((p): p is string => Boolean(p));

export function detectChromeExecutable(): string | undefined {
  for (const candidate of CANDIDATE_CHROME_PATHS) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function getHardenedChromeFlags(includeHeadlessNew = false): string[] {
  const allowInsecureTls = process.env.ALLOW_INSECURE_TLS === 'true';
  const flags = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu-sandbox',
    '--disable-extensions',
    '--disable-default-apps',
    '--disable-background-networking',
    '--disable-component-extensions-with-background-pages',
    '--disable-sync',
    '--disable-translate',
    '--disable-client-side-phishing-detection',
    '--disable-file-system',
    '--metrics-recording-only',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
  ];
  if (includeHeadlessNew) flags.unshift('--headless=new', '--disable-gpu');
  if (allowInsecureTls) flags.push('--ignore-certificate-errors');
  return flags;
}

export async function launchAuditBrowser(): Promise<Browser> {
  const executablePath = detectChromeExecutable();
  const launchArgs = getHardenedChromeFlags(false);

  if (executablePath) {
    return chromium.launch({
      executablePath,
      headless: true,
      args: launchArgs,
    });
  }

  // Fallback to Playwright's bundled Chromium if installed
  return chromium.launch({
    headless: true,
    args: launchArgs,
  });
}

export interface BrowserSsrfOptions {
  allowPrivate?: boolean;
  allowedHosts?: string[];
}

/**
 * Installs a route interceptor on a Playwright BrowserContext that validates
 * initial navigations, redirects, and all subresource requests (images, XHR,
 * scripts, CSS, media) against SitePulse SSRF and allowlist policies.
 */
export async function installBrowserSsrfGuard(
  context: BrowserContext,
  options: BrowserSsrfOptions = {}
): Promise<void> {
  const allowPrivate = options.allowPrivate ?? false;
  const allowedHosts = options.allowedHosts ?? [];
  // Short-lived per-context host validation cache (5s) prevents DNS storms without long pinning
  const hostCache = new Map<string, { ok: boolean; expiresAt: number }>();

  await context.route('**/*', async (route) => {
    const reqUrl = route.request().url();
    if (/^(data|blob|about):/i.test(reqUrl)) {
      await route.continue();
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(reqUrl);
    } catch {
      await route.abort('blockedbyclient');
      return;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      await route.abort('blockedbyclient');
      return;
    }

    const hostKey = parsed.hostname.toLowerCase();
    const cached = hostCache.get(hostKey);
    if (cached && cached.expiresAt > Date.now() && !allowPrivate) {
      if (cached.ok) {
        await route.continue();
      } else {
        await route.abort('blockedbyclient');
      }
      return;
    }

    try {
      await assertSafeTargetUrl(reqUrl, { allowPrivate, allowedHosts });
      hostCache.set(hostKey, { ok: true, expiresAt: Date.now() + 5000 });
      await route.continue();
    } catch {
      hostCache.set(hostKey, { ok: false, expiresAt: Date.now() + 5000 });
      await route.abort('blockedbyclient');
    }
  });
}

/**
 * Creates an isolated BrowserContext with downloads disabled, no granted
 * permissions, strict TLS by default, and SSRF route guarding enabled.
 */
export async function createIsolatedAuditContext(
  browser: Browser,
  contextOptions: BrowserContextOptions,
  ssrfOptions: BrowserSsrfOptions = {}
): Promise<BrowserContext> {
  const context = await browser.newContext({
    ...contextOptions,
    acceptDownloads: false,
    permissions: [],
    ignoreHTTPSErrors: process.env.ALLOW_INSECURE_TLS === 'true',
  });
  await installBrowserSsrfGuard(context, ssrfOptions);
  return context;
}
