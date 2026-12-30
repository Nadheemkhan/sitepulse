import type { CategoryScore, ScoringMetadata } from '../types.js';

/**
 * Proprietary SitePulse category weights for the composite quality indicator.
 *
 * Weights sum to 1.0 when every category is available. When any category is
 * skipped, unavailable, timed out, or unverified (`score === null`), it is
 * excluded from the denominator and remaining weights are re-normalized so
 * missing data never produces an artificial zero penalty.
 */
export const CATEGORY_WEIGHTS: Record<CategoryScore['id'], number> = {
  accessibility: 0.25,
  performance: 0.2,
  seo: 0.15,
  viewports: 0.15,
  images: 0.125,
  links: 0.125,
};

export const SCORING_DISCLAIMER =
  'SitePulse scores are proprietary automated quality indicators (0–100) intended to prioritize triage. They are not WCAG conformance ratings or legal accessibility certification.';

export const SCORING_FORMULA =
  'overallScore = round(sum(category.score * weight[category.id]) / sum(weight[category.id])) over all categories where category.score !== null; returns null ("N/A") if no categories produced a verifiable score.';

export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function scoreToGrade(score: number | null): string {
  if (score === null || !Number.isFinite(score)) return 'N/A';
  if (score >= 95) return 'A+';
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 55) return 'D';
  return 'F';
}

export function scoreToStatus(
  score: number | null,
  missingReason: 'skipped' | 'unavailable' = 'skipped'
): CategoryScore['status'] {
  if (score === null || !Number.isFinite(score)) return missingReason;
  if (score >= 85) return 'good';
  if (score >= 60) return 'needs-work';
  return 'poor';
}

/**
 * Computes the weighted composite quality indicator across available categories.
 * Returns `null` ("N/A") when no categories produced a verifiable score instead of `0`.
 */
export function computeWeightedOverallScore(categories: CategoryScore[]): number | null {
  let weightedSum = 0;
  let totalWeight = 0;

  for (const cat of categories) {
    if (cat.score !== null && Number.isFinite(cat.score)) {
      const w = CATEGORY_WEIGHTS[cat.id];
      weightedSum += clampScore(cat.score) * w;
      totalWeight += w;
    }
  }

  if (totalWeight === 0) return null;
  return clampScore(weightedSum / totalWeight);
}

export function buildScoringMetadata(categories: CategoryScore[]): ScoringMetadata {
  const includedCategories: CategoryScore['id'][] = [];
  const excludedCategories: ScoringMetadata['excludedCategories'] = [];

  for (const cat of categories) {
    if (cat.score !== null && Number.isFinite(cat.score)) {
      includedCategories.push(cat.id);
    } else {
      excludedCategories.push({
        id: cat.id,
        reason: cat.status === 'unavailable' ? 'unavailable' : 'skipped',
      });
    }
  }

  return {
    disclaimer: SCORING_DISCLAIMER,
    formula: SCORING_FORMULA,
    weights: { ...CATEGORY_WEIGHTS },
    includedCategories,
    excludedCategories,
    unverifiedExcludedFromPenalties: true,
  };
}
