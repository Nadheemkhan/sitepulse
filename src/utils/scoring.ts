import type { CategoryScore } from '../types.js';

export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function scoreToGrade(score: number): string {
  if (score >= 95) return 'A+';
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 55) return 'D';
  return 'F';
}

export function scoreToStatus(score: number | null): CategoryScore['status'] {
  if (score === null) return 'skipped';
  if (score >= 85) return 'good';
  if (score >= 60) return 'needs-work';
  return 'poor';
}

export function computeWeightedOverallScore(categories: CategoryScore[]): number {
  const weights: Record<CategoryScore['id'], number> = {
    accessibility: 0.25,
    performance: 0.2,
    seo: 0.15,
    viewports: 0.15,
    images: 0.125,
    links: 0.125,
  };

  let weightedSum = 0;
  let totalWeight = 0;

  for (const cat of categories) {
    if (cat.score !== null) {
      const w = weights[cat.id];
      weightedSum += cat.score * w;
      totalWeight += w;
    }
  }

  if (totalWeight === 0) return 0;
  return clampScore(weightedSum / totalWeight);
}
