import AxeBuilder from '@axe-core/playwright';
import type { Page } from 'playwright-core';
import {
  OBSOLETE_IN_WCAG_22_RULES,
  resolveWcagConfig,
  type WcagLevel,
  type WcagVersion,
} from '../config/wcag.js';
import type { AxeAuditResult, AxeViolation, ImpactLevel } from '../types.js';
import { clampScore } from '../utils/scoring.js';
import { truncateText } from '../utils/url.js';

export interface AxeAuditOptions {
  wcagVersion?: WcagVersion;
  wcagLevel?: WcagLevel;
}

function normalizeImpact(impact: string | null | undefined): ImpactLevel {
  if (impact === 'critical' || impact === 'serious' || impact === 'moderate' || impact === 'minor') {
    return impact;
  }
  return 'moderate';
}

function extractWcagCriteria(tags: string[]): string[] {
  const criteria: string[] = [];
  for (const tag of tags) {
    const match = tag.match(/^wcag(\d)(\d)(\d+)$/i);
    if (match) {
      criteria.push(`WCAG ${match[1]}.${match[2]}.${match[3]}`);
    } else if (/^wcag22(a|aa|aaa)$/i.test(tag)) {
      criteria.push(tag.toUpperCase().replace('WCAG22', 'WCAG 2.2 '));
    } else if (/^wcag21(a|aa|aaa)$/i.test(tag)) {
      criteria.push(tag.toUpperCase().replace('WCAG21', 'WCAG 2.1 '));
    } else if (/^wcag2(a|aa|aaa)$/i.test(tag)) {
      criteria.push(tag.toUpperCase().replace('WCAG2', 'WCAG 2.0 '));
    }
  }
  return Array.from(new Set(criteria));
}

function isWcagRule(tags: string[], activeWcagTags: Set<string>): boolean {
  return tags.some((t) => activeWcagTags.has(t));
}

function isObsoleteSc411Rule(ruleId: string, tags: string[]): boolean {
  return (
    OBSOLETE_IN_WCAG_22_RULES.has(ruleId) ||
    tags.includes('wcag2a-obsolete') ||
    (tags.includes('wcag411') && !tags.includes('wcag412'))
  );
}

export async function runAxeAudit(
  page: Page,
  options: AxeAuditOptions = {}
): Promise<AxeAuditResult> {
  const config = resolveWcagConfig(options.wcagVersion, options.wcagLevel);
  const activeWcagTags = new Set<string>(config.axeTags);

  const results = await new AxeBuilder({ page })
    .withTags(config.queryTags)
    .analyze();

  const impactCounts: Record<'critical' | 'serious' | 'moderate' | 'minor', number> = {
    critical: 0,
    serious: 0,
    moderate: 0,
    minor: 0,
  };

  let totalAffectedNodes = 0;
  const violations: AxeViolation[] = [];
  const bestPracticeViolations: AxeViolation[] = [];
  const excludedObsoleteCriteria: string[] = [];

  for (const v of results.violations) {
    if (config.sc411Removed && isObsoleteSc411Rule(v.id, v.tags)) {
      excludedObsoleteCriteria.push(`${v.id} (SC 4.1.1 Parsing — removed in WCAG 2.2)`);
      continue;
    }

    const impact = normalizeImpact(v.impact);
    const matchesWcag = isWcagRule(v.tags, activeWcagTags);
    const mapped: AxeViolation = {
      id: v.id,
      impact,
      description: v.description,
      help: v.help,
      helpUrl: v.helpUrl,
      tags: v.tags,
      wcagCriteria: extractWcagCriteria(v.tags),
      ruleType: matchesWcag ? 'wcag' : 'best-practice',
      nodeCount: v.nodes.length,
      nodes: v.nodes.slice(0, 10).map((n) => ({
        target: n.target.map((t) => String(t)),
        html: truncateText(n.html, 260),
        failureSummary: n.failureSummary ? truncateText(n.failureSummary, 320) : undefined,
      })),
    };

    if (matchesWcag) {
      if (impact === 'critical' || impact === 'serious' || impact === 'moderate' || impact === 'minor') {
        impactCounts[impact]++;
      }
      totalAffectedNodes += v.nodes.length;
      violations.push(mapped);
    } else {
      bestPracticeViolations.push(mapped);
    }
  }

  // Sort by severity then node count
  const rank: Record<ImpactLevel, number> = { critical: 0, serious: 1, moderate: 2, minor: 3, info: 4 };
  violations.sort((a, b) => rank[a.impact] - rank[b.impact] || b.nodeCount - a.nodeCount);
  bestPracticeViolations.sort((a, b) => rank[a.impact] - rank[b.impact] || b.nodeCount - a.nodeCount);

  const incomplete = results.incomplete
    .filter((item) => !(config.sc411Removed && isObsoleteSc411Rule(item.id, item.tags)))
    .slice(0, 20)
    .map((item) => ({
      id: item.id,
      impact: normalizeImpact(item.impact),
      help: item.help,
      nodeCount: item.nodes.length,
    }));

  // Score reflects WCAG conformance violations only (best-practice rules kept separate)
  const penalty =
    impactCounts.critical * 14 +
    impactCounts.serious * 8 +
    impactCounts.moderate * 4 +
    impactCounts.minor * 1.5;

  return {
    tool: 'axe-core',
    standard: config.label,
    wcagVersion: config.version,
    conformanceLevel: config.level,
    axeVersion: config.axeVersion,
    tagsUsed: config.axeTags,
    unsupportedTagNotes: config.unsupportedTagNotes,
    excludedObsoleteCriteria: excludedObsoleteCriteria.length > 0 ? excludedObsoleteCriteria : undefined,
    manualVerificationRequirements: config.manualVerificationRequirements,
    untestedSuccessCriteria: config.untestedSuccessCriteria,
    complianceDisclaimer: config.complianceDisclaimer,
    passesCount: results.passes.length,
    incompleteCount: results.incomplete.length,
    inapplicableCount: results.inapplicable.length,
    violationCount: violations.length,
    bestPracticeViolationCount: bestPracticeViolations.length,
    totalAffectedNodes,
    impactCounts,
    violations,
    bestPracticeViolations,
    incomplete,
    score: clampScore(100 - penalty),
  };
}
