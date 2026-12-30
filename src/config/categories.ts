import type { CategoryScore } from '../types.js';

/**
 * Standardized SitePulse audit category labels.
 * Internal IDs are preserved for backward compatibility with historical reports.
 */
export const CATEGORY_LABELS: Record<CategoryScore['id'], string> = {
  accessibility: 'Accessibility Compliance',
  viewports: 'Responsive & Visual Quality',
  images: 'Media & Asset Quality',
  links: 'Link Integrity & Network Health',
  seo: 'SEO Essentials',
  performance: 'Performance & Core Web Vitals',
};

export const REMEDIATION_LABEL = 'Smart Remediation';

export function categoryLabelFor(id: string): string {
  switch (id) {
    case 'accessibility':
      return CATEGORY_LABELS.accessibility;
    case 'viewports':
    case 'viewport':
      return CATEGORY_LABELS.viewports;
    case 'images':
      return CATEGORY_LABELS.images;
    case 'links':
    case 'network':
      return CATEGORY_LABELS.links;
    case 'seo':
      return CATEGORY_LABELS.seo;
    case 'performance':
      return CATEGORY_LABELS.performance;
    case 'remediation':
      return REMEDIATION_LABEL;
    default:
      return id;
  }
}
