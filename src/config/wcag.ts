import fs from 'node:fs';
import { createRequire } from 'node:module';

export type WcagVersion = '2.0' | '2.1' | '2.2';
export type WcagLevel = 'A' | 'AA' | 'AAA';

export const SUPPORTED_WCAG_VERSIONS: readonly WcagVersion[] = ['2.0', '2.1', '2.2'] as const;
export const SUPPORTED_WCAG_LEVELS: readonly WcagLevel[] = ['A', 'AA', 'AAA'] as const;

export const DEFAULT_WCAG_VERSION: WcagVersion = '2.2';
export const DEFAULT_WCAG_LEVEL: WcagLevel = 'AA';

export const WCAG_COMPLIANCE_DISCLAIMER =
  'Automated accessibility testing detects only a subset of WCAG success criteria and cannot prove complete WCAG conformance or certification. Manual keyboard, screen reader, and cognitive reviews are required.';

/**
 * Validated against installed axe-core@4.14.1 getRules() output.
 * Only tags actually shipped by axe-core are mapped here:
 *   wcag2a, wcag2aa, wcag2aaa, wcag21a, wcag21aa, wcag22aa, best-practice.
 * Tags `wcag21aaa`, `wcag22a`, and `wcag22aaa` do not exist in axe-core@4.14.1
 * and are intentionally NOT invented here.
 */
export const AXE_WCAG_TAG_MAP: Record<WcagVersion, Record<WcagLevel, string[]>> = {
  '2.0': {
    A: ['wcag2a'],
    AA: ['wcag2a', 'wcag2aa'],
    AAA: ['wcag2a', 'wcag2aa', 'wcag2aaa'],
  },
  '2.1': {
    A: ['wcag2a', 'wcag21a'],
    AA: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
    AAA: ['wcag2a', 'wcag2aa', 'wcag2aaa', 'wcag21a', 'wcag21aa'],
  },
  '2.2': {
    A: ['wcag2a', 'wcag21a'],
    AA: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
    AAA: ['wcag2a', 'wcag2aa', 'wcag2aaa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
  },
};

export const OBSOLETE_IN_WCAG_22_RULES = new Set<string>(['duplicate-id', 'duplicate-id-active']);

export interface ResolvedWcagConfig {
  version: WcagVersion;
  level: WcagLevel;
  label: string;
  axeTags: string[];
  queryTags: string[]; // wcagTags + 'best-practice'
  unsupportedTagNotes: string[];
  sc411Removed: boolean;
  axeVersion: string;
  manualVerificationRequirements: string[];
  untestedSuccessCriteria: string[];
  complianceDisclaimer: string;
}

let cachedAxeVersion: string | null = null;

export function getInstalledAxeVersion(): string {
  if (cachedAxeVersion) return cachedAxeVersion;
  try {
    const require = createRequire(import.meta.url);
    const pkgPath = require.resolve('axe-core/package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    cachedAxeVersion = pkg.version || 'unknown';
  } catch {
    cachedAxeVersion = 'unknown';
  }
  return cachedAxeVersion;
}

export function validateWcagVersion(value: unknown): WcagVersion {
  if (value === undefined || value === null || String(value).trim() === '') {
    return DEFAULT_WCAG_VERSION;
  }
  const normalized = String(value).trim().replace(/^wcag\s*/i, '');
  if ((SUPPORTED_WCAG_VERSIONS as readonly string[]).includes(normalized)) {
    return normalized as WcagVersion;
  }
  throw new Error(
    `Unsupported WCAG version "${String(value)}". Supported versions: ${SUPPORTED_WCAG_VERSIONS.join(', ')}.`
  );
}

export function validateWcagLevel(value: unknown): WcagLevel {
  if (value === undefined || value === null || String(value).trim() === '') {
    return DEFAULT_WCAG_LEVEL;
  }
  const normalized = String(value).trim().toUpperCase();
  if ((SUPPORTED_WCAG_LEVELS as readonly string[]).includes(normalized)) {
    return normalized as WcagLevel;
  }
  throw new Error(
    `Unsupported WCAG conformance level "${String(value)}". Supported levels: ${SUPPORTED_WCAG_LEVELS.join(', ')}.`
  );
}

export function resolveWcagConfig(
  versionInput?: unknown,
  levelInput?: unknown
): ResolvedWcagConfig {
  const version = validateWcagVersion(versionInput);
  const level = validateWcagLevel(levelInput);
  const axeTags = [...AXE_WCAG_TAG_MAP[version][level]];
  const axeVersion = getInstalledAxeVersion();
  const sc411Removed = version === '2.2';

  const unsupportedTagNotes: string[] = [];
  if (version === '2.1' && level === 'AAA') {
    unsupportedTagNotes.push(`axe-core ${axeVersion} does not provide a wcag21aaa tag; WCAG 2.1 AAA relies on wcag2aaa + wcag21a/aa plus manual review.`);
  }
  if (version === '2.2' && level === 'A') {
    unsupportedTagNotes.push(`axe-core ${axeVersion} does not provide a wcag22a tag; WCAG 2.2 Level A rules are evaluated via wcag2a + wcag21a plus manual review.`);
  }
  if (version === '2.2' && level === 'AAA') {
    unsupportedTagNotes.push(`axe-core ${axeVersion} does not provide wcag22a or wcag22aaa tags; WCAG 2.2 AAA relies on wcag2aaa + wcag21a/aa + wcag22aa plus manual review.`);
  }
  if (sc411Removed) {
    unsupportedTagNotes.push('WCAG 2.2 removed SC 4.1.1 (Parsing). Obsolete duplicate-id/duplicate-id-active rules are excluded from WCAG 2.2 conformance counts (duplicate-id-aria remains active under SC 4.1.2).');
  }

  const manualVerificationRequirements: string[] = [
    'Keyboard-only navigation, logical tab order, and absence of keyboard traps (SC 2.1.1, 2.1.2, 2.4.3).',
    'Screen reader announcement quality for interactive states, dialogs, and live regions (SC 4.1.2, 4.1.3).',
    'Accuracy and context-appropriateness of image alt text, link text, and headings (SC 1.1.1, 2.4.4, 2.4.6).',
    'Captions, transcripts, and audio descriptions for time-based media (SC 1.2.x).',
    'Color contrast over images/gradients and non-text UI component contrast (SC 1.4.3, 1.4.11).',
    'Visible focus indicator styling across all interactive controls (SC 2.4.7).',
  ];

  const untestedSuccessCriteria: string[] = [
    '1.2.1–1.2.5 Time-based Media (captions, transcripts, audio descriptions)',
    '1.3.2 Meaningful Sequence',
    '1.3.3 Sensory Characteristics',
    '1.4.1 Use of Color',
    '2.1.1 Keyboard / 2.1.2 No Keyboard Trap',
    '2.4.3 Focus Order / 2.4.5 Multiple Ways',
  ];

  if (level === 'AA' || level === 'AAA') {
    untestedSuccessCriteria.push(
      '1.4.5 Images of Text',
      '1.4.10 Reflow (partial via viewport checks; requires manual zoom check at 400%)',
      '1.4.11 Non-text Contrast',
      '2.4.7 Focus Visible',
      '3.3.3 Error Suggestion / 3.3.4 Error Prevention'
    );
  }
  if (version === '2.2' && (level === 'AA' || level === 'AAA')) {
    untestedSuccessCriteria.push(
      '2.4.11 Focus Not Obscured (Minimum)',
      '2.5.7 Dragging Movements',
      '3.2.6 Consistent Help',
      '3.3.7 Redundant Entry',
      '3.3.8 Accessible Authentication (Minimum)'
    );
  }
  if (level === 'AAA') {
    untestedSuccessCriteria.push(
      '1.2.6–1.2.9 Extended Media Alternatives',
      '2.4.8 Location / 2.4.12 Focus Not Obscured (Enhanced)',
      '2.4.13 Focus Appearance',
      '3.1.5 Reading Level / 3.1.6 Pronunciation',
      '3.3.9 Accessible Authentication (Enhanced)'
    );
  }

  return {
    version,
    level,
    label: `WCAG ${version} ${level}`,
    axeTags,
    queryTags: [...axeTags, 'best-practice'],
    unsupportedTagNotes,
    sc411Removed,
    axeVersion,
    manualVerificationRequirements,
    untestedSuccessCriteria,
    complianceDisclaimer: WCAG_COMPLIANCE_DISCLAIMER,
  };
}
