import AxeBuilder from '@axe-core/playwright';
import type { Page } from 'playwright-core';
import type { AxeAuditResult, AxeViolation, ImpactLevel } from '../types.js';
import { clampScore } from '../utils/scoring.js';
import { truncateText } from '../utils/url.js';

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

export async function runAxeAudit(page: Page): Promise<AxeAuditResult> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa', 'best-practice'])
    .analyze();

  const impactCounts: Record<'critical' | 'serious' | 'moderate' | 'minor', number> = {
    critical: 0,
    serious: 0,
    moderate: 0,
    minor: 0,
  };

  let totalAffectedNodes = 0;

  const violations: AxeViolation[] = results.violations.map((v) => {
    const impact = normalizeImpact(v.impact);
    if (impact === 'critical' || impact === 'serious' || impact === 'moderate' || impact === 'minor') {
      impactCounts[impact]++;
    }
    totalAffectedNodes += v.nodes.length;
    return {
      id: v.id,
      impact,
      description: v.description,
      help: v.help,
      helpUrl: v.helpUrl,
      tags: v.tags,
      wcagCriteria: extractWcagCriteria(v.tags),
      nodeCount: v.nodes.length,
      nodes: v.nodes.slice(0, 10).map((n) => ({
        target: n.target.map((t) => String(t)),
        html: truncateText(n.html, 260),
        failureSummary: n.failureSummary ? truncateText(n.failureSummary, 320) : undefined,
      })),
    };
  });

  // Sort by severity then node count
  const rank: Record<ImpactLevel, number> = { critical: 0, serious: 1, moderate: 2, minor: 3, info: 4 };
  violations.sort((a, b) => rank[a.impact] - rank[b.impact] || b.nodeCount - a.nodeCount);

  const incomplete = results.incomplete.slice(0, 20).map((item) => ({
    id: item.id,
    impact: normalizeImpact(item.impact),
    help: item.help,
    nodeCount: item.nodes.length,
  }));

  // Weighted penalty scoring tuned so zero violations = 100, a couple serious issues = ~75-85
  const penalty =
    impactCounts.critical * 14 +
    impactCounts.serious * 8 +
    impactCounts.moderate * 4 +
    impactCounts.minor * 1.5;

  return {
    tool: 'axe-core',
    standard: 'WCAG 2.2 (A/AA)',
    passesCount: results.passes.length,
    incompleteCount: results.incomplete.length,
    inapplicableCount: results.inapplicable.length,
    violationCount: violations.length,
    totalAffectedNodes,
    impactCounts,
    violations,
    incomplete,
    score: clampScore(100 - penalty),
  };
}
