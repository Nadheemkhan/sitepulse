import fs from 'node:fs';
import { chromium, type Browser } from 'playwright-core';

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

export async function launchAuditBrowser(): Promise<Browser> {
  const executablePath = detectChromeExecutable();
  const launchArgs = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu-sandbox',
    '--ignore-certificate-errors',
  ];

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
