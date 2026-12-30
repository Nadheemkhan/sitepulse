import type { AiFixItem, AiRemediationResult, AuditReport, ImpactLevel } from '../types.js';
import { truncateText } from '../utils/url.js';

interface PlaybookEntry {
  explanation: string;
  impact: string;
  suggestedFix: string;
  codeSnippet: string;
  codeLanguage?: 'html' | 'css' | 'javascript' | 'twig';
  drupalTwigSnippet?: string;
  verificationInstructions?: string;
  needsReview?: boolean;
  reviewReason?: string;
}

const AXE_PLAYBOOK: Record<string, PlaybookEntry> = {
  'image-alt': {
    explanation: 'Images without an alt attribute cannot be described to screen reader users or shown as fallback text when loading fails.',
    impact: 'Blind and low-vision users miss critical visual information; search engines also lose image context.',
    suggestedFix: 'Add concise alt text describing the image’s purpose based on page context. Use alt="" ONLY if the image is purely decorative.',
    codeSnippet: `<img src="hero.webp" alt="TODO: describe image purpose or use alt=&quot;&quot; if decorative" width="800" height="500" />`,
    codeLanguage: 'html',
    drupalTwigSnippet: `{# Drupal Twig image template example #}\n<img src="{{ file_url(image.uri.value) }}" alt="{{ image.alt|default('') }}" width="{{ image.width }}" height="{{ image.height }}" />`,
    verificationInstructions: 'Inspect the image visually and confirm with a screen reader that the alt text conveys its real purpose (never use generic placeholders or fabricated copy).',
    needsReview: true,
    reviewReason: 'Replace the placeholder alt text based on whether the image conveys meaning or is purely decorative.',
  },
  'color-contrast': {
    explanation: 'Foreground text does not have sufficient luminance contrast against its background (minimum 4.5:1 for normal text, 3:1 for large text).',
    impact: 'Users with low vision, color blindness, or reading in bright sunlight struggle to read the content.',
    suggestedFix: 'Darken the text color or lighten the background until the contrast ratio meets WCAG AA (4.5:1+).',
    codeSnippet: `/* Before: #94a3b8 on #ffffff (~2.5:1 - fails) */\n/* After:  #475569 on #ffffff (~7.5:1 - passes AAA) */\n.muted-text { color: #475569; }`,
    codeLanguage: 'css',
    verificationInstructions: 'Re-check computed foreground/background colors in browser DevTools contrast picker across hover, focus, and disabled states.',
  },
  'label': {
    explanation: 'A form input lacks a programmatically associated <label>, aria-label, or aria-labelledby attribute.',
    impact: 'Screen readers announce only "edit text" with no context about what the user should enter.',
    suggestedFix: 'Associate a visible <label for="input-id"> element with every form field.',
    codeSnippet: `<label for="email">Work email</label>\n<input id="email" name="email" type="email" autocomplete="email" />`,
    codeLanguage: 'html',
    drupalTwigSnippet: `{% if title is not empty %}\n  <label{{ title_attributes.setAttribute('for', element['#id']) }}>{{ title }}</label>\n{% endif %}\n<input{{ attributes }} />`,
    verificationInstructions: 'Click the label to verify focus moves to the input, and confirm screen readers announce the label text.',
    needsReview: true,
    reviewReason: 'Confirm the label matches the actual field purpose and preserves your form layout.',
  },
  'link-name': {
    explanation: 'An anchor (<a>) element has no discernible text or accessible label (commonly icon-only links).',
    impact: 'Assistive tech users hear "link" with no destination or purpose.',
    suggestedFix: 'Add descriptive visible text or an aria-label attribute to icon-only links, and hide decorative icons with aria-hidden="true".',
    codeSnippet: `<a href="/target" aria-label="TODO: describe link destination">\n  <svg aria-hidden="true">...</svg>\n</a>`,
    codeLanguage: 'html',
    drupalTwigSnippet: `<a href="{{ url }}" aria-label="{{ link_label|t }}">\n  <svg aria-hidden="true">...</svg>\n</a>`,
    verificationInstructions: 'Tab to the link with a screen reader active and confirm both the destination purpose and role ("link") are announced.',
    needsReview: true,
    reviewReason: 'The correct accessible name depends on the link’s actual destination.',
  },
  'button-name': {
    explanation: 'A <button> element lacks visible text or an accessible label.',
    impact: 'Screen reader and voice-control users cannot tell what action clicking the button triggers.',
    suggestedFix: 'Provide clear button text or an aria-label describing the action, and add aria-hidden="true" to decorative icons.',
    codeSnippet: `<button type="button" aria-label="TODO: describe button action">\n  <svg aria-hidden="true">...</svg>\n</button>`,
    codeLanguage: 'html',
    drupalTwigSnippet: `<button type="button" class="btn-icon" aria-label="{{ button_action|t }}">\n  <svg aria-hidden="true">...</svg>\n</button>`,
    verificationInstructions: 'Focus the button via keyboard and verify screen readers announce its exact action.',
    needsReview: true,
    reviewReason: 'Replace the placeholder aria-label with the button’s real action (e.g., "Next slide", "Close dialog").',
  },
  'html-has-lang': {
    explanation: 'The <html> root element is missing a valid lang attribute.',
    impact: 'Screen readers cannot select the correct pronunciation ruleset for the page language.',
    suggestedFix: 'Add a BCP 47 language code to the opening <html> tag.',
    codeSnippet: `<html lang="en">`,
    codeLanguage: 'html',
    drupalTwigSnippet: `<html{{ html_attributes }}> {# Ensure language negotiation sets lang="en" etc. #}`,
    verificationInstructions: 'Inspect document.documentElement.lang in DevTools console and confirm it matches the primary page language.',
  },
  'document-title': {
    explanation: 'The page is missing a descriptive <title> element inside <head>.',
    impact: 'Screen readers announce the raw URL first, and browser tabs and search results lose clarity.',
    suggestedFix: 'Add a concise, unique <title> tag that identifies both the page and site.',
    codeSnippet: `<head>\n  <title>TODO: Page Topic — Brand Name</title>\n</head>`,
    codeLanguage: 'html',
    drupalTwigSnippet: `<head>\n  <title>{{ head_title|safe_join(' | ') }}</title>\n</head>`,
    verificationInstructions: 'Reload the page and verify the browser tab and document.title show a unique, descriptive title.',
  },
  'landmark-one-main': {
    explanation: 'The document lacks a primary <main> landmark region.',
    impact: 'Keyboard and screen reader users cannot quickly jump past repeated navigation to core content.',
    suggestedFix: 'Wrap the primary page content in a single <main> element.',
    codeSnippet: `<header>...</header>\n<main id="main-content">\n  <h1>Page Heading</h1>\n  ...\n</main>\n<footer>...</footer>`,
    codeLanguage: 'html',
    drupalTwigSnippet: `<main id="main-content" role="main">\n  {{ page.content }}\n</main>`,
    verificationInstructions: 'Open the screen reader landmark rotor and verify a single "main" landmark wraps the primary content.',
  },
  'heading-order': {
    explanation: 'Heading levels skip one or more tiers (for example, jumping from <h1> directly to <h3>).',
    impact: 'Breaks the logical document outline used by screen reader heading navigation.',
    suggestedFix: 'Keep heading ranks strictly sequential (h1 → h2 → h3) and control visual size with CSS.',
    codeSnippet: `<h1>Overview</h1>\n<h2 class="text-sm">Key Metrics</h2>`,
    codeLanguage: 'html',
    verificationInstructions: 'Inspect the heading outline in browser accessibility tree and confirm no unintended skipped tiers.',
  },
  'target-size': {
    explanation: 'Interactive controls are smaller than the WCAG 2.2 minimum target size of 24×24 CSS pixels.',
    impact: 'Users with motor impairments or on touchscreens frequently mis-tap small controls.',
    suggestedFix: 'Increase button/link padding so hit areas are at least 24×24px (ideally 44×44px on mobile).',
    codeSnippet: `.icon-btn {\n  min-width: 44px;\n  min-height: 44px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n}`,
    codeLanguage: 'css',
    verificationInstructions: 'Measure rendered bounding boxes in DevTools at 375px and 1440px widths to confirm ≥24×24px clickable area.',
  },
  'region': {
    explanation: 'Some visible content is placed outside semantic HTML5/ARIA landmark regions.',
    impact: 'Screen reader users navigating by landmarks may miss orphaned content.',
    suggestedFix: 'Place all page content inside <header>, <nav>, <main>, <aside>, or <footer>.',
    codeSnippet: `<main>\n  <section aria-labelledby="intro-heading">\n    <h2 id="intro-heading">Introduction</h2>\n  </section>\n</main>`,
    codeLanguage: 'html',
    verificationInstructions: 'Re-run axe-core or inspect the landmark tree to confirm all visible content resides inside landmarks.',
  },
};

function buildDeterministicFixes(report: Omit<AuditReport, 'aiRemediation'>): AiFixItem[] {
  const fixes: AiFixItem[] = [];
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  // 1. axe-core WCAG violations
  if (report.accessibility.axe) {
    for (const v of report.accessibility.axe.violations.slice(0, 10)) {
      const playbook = AXE_PLAYBOOK[v.id];
      const selector = v.nodes[0]?.target.join(' ');
      fixes.push({
        id: nextId('axe'),
        category: 'accessibility',
        severity: v.impact,
        title: v.help,
        source: `axe-core (${v.id})`,
        label: 'Rule-Based',
        status: 'Confirmed',
        confidence: 'High',
        selector,
        evidence: `${v.nodeCount} affected node(s)${v.wcagCriteria.length ? `; ${v.wcagCriteria.join(', ')}` : ''}${v.nodes[0]?.html ? `; sample: ${truncateText(v.nodes[0].html, 90)}` : ''}`,
        explanation: playbook?.explanation || v.description,
        impact: playbook?.impact || `Affects ${v.nodeCount} element(s) on the page under ${v.wcagCriteria.join(', ') || 'WCAG conformance'}.`,
        suggestedFix: playbook?.suggestedFix || (v.nodes[0]?.failureSummary || `Review and remediate per axe guidance: ${v.helpUrl}`),
        codeSnippet: playbook?.codeSnippet || v.nodes[0]?.html,
        codeLanguage: playbook?.codeLanguage || 'html',
        drupalTwigSnippet: playbook?.drupalTwigSnippet,
        verificationInstructions:
          playbook?.verificationInstructions || `Re-scan with axe-core after updating the affected element(s) (${selector || v.id}) and verify manually with keyboard/screen reader.`,
        wcagOrStandard: v.wcagCriteria.join(', ') || (report.accessibility.axe.standard || 'WCAG 2.2 AA'),
        needsReview: playbook?.needsReview,
        reviewReason: playbook?.reviewReason,
      });
    }
  }

  // 2. WebAIM WAVE API / SitePulse Supplemental errors & contrast not already covered by axe
  if (report.accessibility.wave) {
    const waveEngineLabel =
      report.accessibility.wave.label ||
      (report.accessibility.wave.source === 'wave-api'
        ? 'WebAIM WAVE API'
        : 'SitePulse Supplemental Accessibility Checks');
    const waveErrors = report.accessibility.wave.items.filter((i) => i.category === 'error' || i.category === 'contrast');
    for (const item of waveErrors.slice(0, 5)) {
      const dup = fixes.some(
        (f) =>
          (item.id === 'alt_missing' && f.source.includes('image-alt')) ||
          (item.id === 'contrast' && f.source.includes('color-contrast')) ||
          (item.id === 'label_missing' && f.source.includes('(label)')) ||
          (item.id === 'lang_missing' && f.source.includes('html-has-lang')) ||
          (item.id === 'button_empty' && f.source.includes('button-name')) ||
          (item.id === 'link_empty' && f.source.includes('link-name'))
      );
      if (dup) continue;
      const needsReview = ['alt_missing', 'alt_suspicious', 'label_missing', 'button_empty', 'link_empty'].includes(item.id);
      fixes.push({
        id: nextId('wave'),
        category: 'accessibility',
        severity: item.category === 'error' ? 'serious' : 'moderate',
        title: `${item.description} (${item.count})`,
        source: `${waveEngineLabel} (${item.id})`,
        label: 'Rule-Based',
        status: report.accessibility.wave.source === 'wave-api' && item.category === 'error' ? 'Confirmed' : 'Needs Review',
        confidence: report.accessibility.wave.source === 'wave-api' ? 'High' : 'Medium',
        selector: item.selectors?.[0],
        evidence: `${item.count} occurrence(s)${item.details ? `; ${item.details}` : ''}`,
        explanation: `${waveEngineLabel} flagged ${item.count} occurrence(s) of "${item.description}"${item.details ? `: ${item.details}` : ''}.`,
        impact: 'Degrades assistive technology compatibility and WCAG conformance.',
        suggestedFix: 'Inspect the affected elements and update semantic HTML, ARIA attributes, or contrast ratios.',
        verificationInstructions: 'Re-run accessibility checks and verify affected elements with keyboard navigation and a screen reader.',
        wcagOrStandard: item.wcagHint || (report.accessibility.axe?.standard ?? 'WCAG 2.2 AA'),
        needsReview: true,
        reviewReason: needsReview
          ? 'Verify the correct accessible label or alt text based on the element’s actual purpose.'
          : report.accessibility.wave.source === 'wave-api'
            ? undefined
            : 'Heuristic supplemental check — confirm manually before remediation.',
      });
    }
  }

  // 3. Viewport issues (Responsive & Visual Quality)
  if (report.viewports) {
    for (const vp of report.viewports.viewports) {
      for (const issue of vp.issues) {
        if (issue.type === 'horizontal-overflow') {
          fixes.push({
            id: nextId('vp'),
            category: 'viewport',
            severity: issue.severity,
            title: `Fix horizontal overflow on ${vp.label}`,
            source: `Responsive (${vp.width}×${vp.height})`,
            label: 'Rule-Based',
            status: 'Confirmed',
            confidence: 'High',
            selector: issue.selector || issue.detail || undefined,
            evidence: `viewport=${vp.width}×${vp.height}; overflow=${vp.overflowPx}px; ${issue.message}`,
            explanation: issue.message,
            impact: 'Causes awkward side-scrolling on smaller screens and degrades mobile UX and Core Web Vitals.',
            suggestedFix: 'Identify the exact overflowing element and replace fixed widths with max-width: 100% and min-width: 0 on flex/grid children. Do NOT apply global overflow-x: hidden to body/html, which conceals real defects.',
            codeSnippet: `/* Investigate the overflowing container & flex/grid children */\n.content-container {\n  max-width: 100%;\n  min-width: 0;\n  box-sizing: border-box;\n}\nimg, video, svg { max-width: 100%; height: auto; }\npre, table { display: block; max-width: 100%; overflow-x: auto; }`,
            codeLanguage: 'css',
            verificationInstructions: `Resize the browser to ${vp.width}×${vp.height} and confirm document.documentElement.scrollWidth <= window.innerWidth without using overflow-x: hidden on html/body.`,
            wcagOrStandard: 'WCAG 1.4.10 Reflow',
            needsReview: true,
            reviewReason: 'Check the highlighted element in the Responsive & Visual Quality screenshot before changing layout widths.',
          });
        } else if (issue.type === 'viewport-meta') {
          fixes.push({
            id: nextId('vp'),
            category: 'viewport',
            severity: 'critical',
            title: 'Configure responsive viewport meta tag',
            source: `Responsive (${vp.width}×${vp.height})`,
            label: 'Rule-Based',
            status: 'Confirmed',
            confidence: 'High',
            evidence: `viewport-meta=${report.viewports.viewportMetaContent || 'missing'}`,
            explanation: issue.message,
            impact: 'Mobile browsers zoom out to emulate a desktop viewport or prevent pinch-to-zoom.',
            suggestedFix: 'Add the standard responsive viewport meta tag inside <head> without disabling zoom.',
            codeSnippet: `<meta name="viewport" content="width=device-width, initial-scale=1.0" />`,
            codeLanguage: 'html',
            verificationInstructions: 'Verify on mobile viewport that text renders at readable scale and pinch-to-zoom remains enabled.',
            wcagOrStandard: 'WCAG 1.4.4 / Mobile Usability',
          });
        } else if (issue.type === 'small-tap-target' && vp.isMobile) {
          fixes.push({
            id: nextId('vp'),
            category: 'viewport',
            severity: 'serious',
            title: `Enlarge small tap targets on ${vp.label} (${vp.smallTapTargetsCount})`,
            source: `Responsive (${vp.width}×${vp.height})`,
            label: 'Rule-Based',
            status: 'Confirmed',
            confidence: 'Medium',
            selector: issue.selector,
            evidence: `viewport=${vp.width}×${vp.height}; count=${vp.smallTapTargetsCount}`,
            explanation: issue.message,
            impact: 'Users on touch devices struggle to tap controls accurately, failing WCAG 2.2 Target Size.',
            suggestedFix: 'Apply minimum 24×24px target size (ideally 44×44px on mobile) via padding or min-width/min-height.',
            codeSnippet: `button, a.btn { min-height: 44px; min-width: 44px; padding: 10px 14px; }`,
            codeLanguage: 'css',
            verificationInstructions: `Re-measure interactive targets at ${vp.width}×${vp.height} in DevTools to verify ≥24×24px clickable area.`,
            wcagOrStandard: 'WCAG 2.2 SC 2.5.8',
          });
        }
      }
    }
  }

  // 4. Media & Asset Quality (only treat Confirmed Broken as confirmed defects!)
  if (report.images) {
    if (report.images.brokenCount > 0) {
      const broken = report.images.images.find((i) => i.loadStatus === 'Confirmed Broken');
      if (broken) {
        fixes.push({
          id: nextId('img'),
          category: 'images',
          severity: 'critical',
          title: `Repair ${report.images.brokenCount} confirmed broken image(s)`,
          source: 'Media & Asset Quality',
          label: 'Rule-Based',
          status: 'Confirmed',
          confidence: 'High',
          selector: broken.src,
          evidence: broken.evidence || `HTTP ${broken.httpStatus ?? '404/410'}; naturalWidth=0`,
          explanation: 'One or more <img> tags returned HTTP 404/410 or failed decoding with naturalWidth=0.',
          impact: 'Broken visuals reduce trust and leave empty gaps in the layout.',
          suggestedFix: 'Verify the image URL, asset build path, and server deployment. Do not treat unverified or WAF-blocked images as confirmed broken.',
          verificationInstructions: 'Reload the page with DevTools Network tab open and verify the image returns HTTP 200 with naturalWidth > 0.',
        });
      }
    }
    const lcpLazy = report.images.images.find((i) => i.isLikelyLcp && i.isLazy);
    if (lcpLazy) {
      fixes.push({
        id: nextId('img'),
        category: 'images',
        severity: 'moderate',
        title: 'Avoid lazy-loading likely LCP hero image',
        source: 'Media & Asset Quality',
        label: 'Rule-Based',
        status: 'Needs Review',
        confidence: 'Medium',
        selector: lcpLazy.src,
        evidence: `likelyLcp=true; loading=${lcpLazy.loadingAttr || 'lazy'}; rendered=${lcpLazy.renderedWidth}×${lcpLazy.renderedHeight}`,
        explanation: 'The largest above-the-fold image appears to use lazy loading, which delays discovery and hurts Largest Contentful Paint (LCP).',
        impact: 'Slower initial hero rendering degrades perceived load speed and Core Web Vitals.',
        suggestedFix: 'Load likely LCP images eagerly with fetchpriority="high" instead of loading="lazy".',
        codeSnippet: `<img src="hero.webp" alt="TODO: describe hero visual" width="${lcpLazy.naturalWidth || 1200}" height="${lcpLazy.naturalHeight || 630}" fetchpriority="high" decoding="sync" />`,
        codeLanguage: 'html',
        drupalTwigSnippet: `<img src="{{ file_url(hero_image.uri) }}" alt="{{ hero_image.alt|default('') }}" width="{{ hero_image.width }}" height="{{ hero_image.height }}" fetchpriority="high" decoding="sync" />`,
        verificationInstructions: 'Confirm in Lighthouse / DevTools Performance panel which element is the true LCP image and verify it is not lazy-loaded.',
        wcagOrStandard: 'Core Web Vitals (LCP)',
        needsReview: true,
        reviewReason: 'Confirm this element is the true LCP candidate across desktop and mobile before removing loading="lazy".',
      });
    }
    if (report.images.missingDimensionsCount > 0) {
      fixes.push({
        id: nextId('img'),
        category: 'images',
        severity: 'moderate',
        title: `Set explicit width & height on ${report.images.missingDimensionsCount} image(s)`,
        source: 'Media & Asset Quality',
        label: 'Rule-Based',
        status: 'Confirmed',
        confidence: 'High',
        evidence: `${report.images.missingDimensionsCount} loaded image(s) missing intrinsic width/height or aspect-ratio.`,
        explanation: 'Images missing intrinsic width and height attributes cause the browser to reflow the page once loaded.',
        impact: 'Increases Cumulative Layout Shift (CLS), hurting both reading experience and Lighthouse score.',
        suggestedFix: 'Add width and height attributes matching natural aspect ratio, paired with CSS height: auto.',
        codeSnippet: `<img src="banner.webp" alt="TODO: describe image or use alt=&quot;&quot; if decorative" width="1200" height="630" style="max-width:100%;height:auto;" />`,
        codeLanguage: 'html',
        drupalTwigSnippet: `<img src="{{ file_url(media.uri) }}" alt="{{ media.alt|default('') }}" width="{{ media.width }}" height="{{ media.height }}" style="max-width:100%;height:auto;" />`,
        verificationInstructions: 'Re-run audit and verify CLS remains low when images load on a throttled connection.',
        wcagOrStandard: 'Core Web Vitals (CLS)',
      });
    }
    if (report.images.legacyFormatCount > 0 || report.images.largeFileCount > 0) {
      fixes.push({
        id: nextId('img'),
        category: 'images',
        severity: report.images.largeFileCount > 0 ? 'serious' : 'minor',
        title: 'Optimize heavy / legacy image formats to WebP or AVIF',
        source: 'Media & Asset Quality',
        label: 'Rule-Based',
        status: 'Potential',
        confidence: 'Medium',
        evidence: `legacyFormat=${report.images.legacyFormatCount}; largeFiles=${report.images.largeFileCount}; totalWeight=${report.images.totalSizeFormatted}`,
        explanation: `Found ${report.images.legacyFormatCount} legacy-format image(s) and ${report.images.largeFileCount} oversized payload(s) (>250 KB). Total image weight is ${report.images.totalSizeFormatted}.`,
        impact: 'Large images delay Largest Contentful Paint (LCP) and consume unnecessary bandwidth.',
        suggestedFix: 'Serve compressed WebP/AVIF via <picture> and provide responsive srcset widths. Only add loading="lazy" to non-LCP images below the fold.',
        codeSnippet: `<picture>\n  <source srcset="image-800.avif 800w, image-1400.avif 1400w" type="image/avif" />\n  <source srcset="image-800.webp 800w, image-1400.webp 1400w" type="image/webp" />\n  <img src="image-800.jpg" alt="TODO: describe image purpose" width="1400" height="700" />\n</picture>`,
        codeLanguage: 'html',
        verificationInstructions: 'Confirm modern formats render in DevTools Network panel with reduced transfer size.',
        wcagOrStandard: 'Core Web Vitals (LCP)',
        needsReview: true,
        reviewReason: 'Add loading="lazy" ONLY if this image is confirmed below the fold (never on likely LCP hero images).',
      });
    }
    if ((report.images.videosMissingCaptionsCount ?? 0) > 0) {
      const vid = report.images.videos?.find((v) => !v.hasCaptionTrack);
      fixes.push({
        id: nextId('vid'),
        category: 'images',
        severity: 'serious',
        title: `Review caption tracks for ${report.images.videosMissingCaptionsCount} video(s)`,
        source: 'Media & Asset Quality',
        label: 'Rule-Based',
        status: 'Needs Review',
        confidence: 'Medium',
        selector: vid?.selector,
        evidence: vid?.evidence || `${report.images.videosMissingCaptionsCount} <video> element(s) lack <track kind="captions">`,
        explanation: 'Video elements without a captions or subtitles track may exclude deaf and hard-of-hearing users.',
        impact: 'Required for WCAG 2.2 SC 1.2.2 whenever videos contain synchronized speech or important audio cues.',
        suggestedFix: 'Add a WebVTT <track kind="captions"> file if the video contains speech or meaningful audio. Presence of a track alone does not guarantee accuracy.',
        codeSnippet: `<video controls width="640" height="360">\n  <source src="intro.mp4" type="video/mp4" />\n  <track kind="captions" src="intro.en.vtt" srclang="en" label="English" default />\n</video>`,
        codeLanguage: 'html',
        verificationInstructions: 'Play the video with captions enabled and manually verify synchronization and accuracy.',
        wcagOrStandard: 'WCAG 2.2 SC 1.2.2',
        needsReview: true,
        reviewReason: 'Confirm whether the video contains speech/audio requiring captions.',
      });
    }
    if ((report.images.audiosNeedingTranscriptCount ?? 0) > 0) {
      const aud = report.images.audios?.[0];
      fixes.push({
        id: nextId('aud'),
        category: 'images',
        severity: 'moderate',
        title: `Verify transcript availability for ${report.images.audiosNeedingTranscriptCount} audio element(s)`,
        source: 'Media & Asset Quality',
        label: 'Rule-Based',
        status: 'Needs Review',
        confidence: 'Medium',
        selector: aud?.selector,
        evidence: aud?.evidence || `${report.images.audiosNeedingTranscriptCount} <audio> element(s) require manual transcript check`,
        explanation: 'Automated checks cannot confirm whether a text transcript is provided near an audio element.',
        impact: 'Audio-only content requires a text alternative under WCAG 2.2 SC 1.2.1.',
        suggestedFix: 'Provide a clear link or expandable <details> transcript next to the audio player.',
        codeSnippet: `<figure>\n  <audio controls src="episode.mp3"></audio>\n  <details>\n    <summary>Read transcript</summary>\n    <p>TODO: provide accurate text transcript.</p>\n  </details>\n</figure>`,
        codeLanguage: 'html',
        verificationInstructions: 'Manually inspect the page around each <audio> element to verify a complete, accurate transcript is accessible.',
        wcagOrStandard: 'WCAG 2.2 SC 1.2.1',
        needsReview: true,
        reviewReason: 'Do not assume transcript availability; verify manually.',
      });
    }
  }

  // 5. Link Integrity & Network Health (only Confirmed Broken, never unverified/restricted/timed-out!)
  if (report.linksNetwork) {
    if (report.linksNetwork.brokenLinksCount > 0) {
      const sample = report.linksNetwork.links
        .filter((l) => l.classification === 'Confirmed Broken' || (l.classification === undefined && (l.status === 404 || l.status === 410)))
        .slice(0, 3);
      if (sample.length > 0) {
        fixes.push({
          id: nextId('link'),
          category: 'links',
          severity: 'critical',
          title: `Fix ${report.linksNetwork.brokenLinksCount} confirmed broken link(s)`,
          source: 'Link Integrity & Network Health',
          label: 'Rule-Based',
          status: 'Confirmed',
          confidence: 'High',
          selector: sample.map((s) => `${s.url} (${s.status ?? s.error})`).join(', '),
          evidence: sample.map((s) => s.evidence || `HTTP ${s.status ?? 'N/A'}`).join(' | '),
          explanation: 'Hyperlinks returned confirmed broken HTTP 404/410 responses or invalid same-page anchors.',
          impact: 'Creates dead ends for visitors, harms credibility, and wastes crawl budget.',
          suggestedFix: 'Update broken URLs to valid destinations, add 301 redirects for moved pages, or remove obsolete links. Leave access-restricted (403) or timed-out links for manual verification.',
          verificationInstructions: 'Open each updated URL directly in a browser and confirm HTTP 200 (or valid target anchor).',
        });
      }
    }
    const confirmedFailedReqs = report.linksNetwork.failedRequests.filter((r) => r.status === 404 || r.status === 410);
    if (confirmedFailedReqs.length > 0) {
      const sample = confirmedFailedReqs[0];
      fixes.push({
        id: nextId('net'),
        category: 'links',
        severity: 'serious',
        title: `Resolve ${confirmedFailedReqs.length} confirmed failed network request(s)`,
        source: 'Link Integrity & Network Health',
        label: 'Rule-Based',
        status: 'Confirmed',
        confidence: 'High',
        selector: `${sample.method} ${truncateText(sample.url, 80)} (${sample.status})`,
        evidence: `HTTP ${sample.status} ${sample.statusText} (${sample.resourceType})`,
        explanation: 'Browser requests for page assets or endpoints returned confirmed HTTP 404/410 errors.',
        impact: 'Missing stylesheets, scripts, fonts, or API data can break interactivity or page styling.',
        suggestedFix: 'Check server routes, CDN asset paths, and remove references to retired assets.',
        verificationInstructions: 'Reload with DevTools Network tab open and verify the resource returns HTTP 200.',
      });
    }
  }

  // 6. Performance & Core Web Vitals (Lighthouse opportunities)
  if (report.lighthouse) {
    for (const opp of report.lighthouse.opportunities.slice(0, 4)) {
      fixes.push({
        id: nextId('lh'),
        category: 'performance',
        severity: (opp.score ?? 100) < 50 ? 'serious' : 'moderate',
        title: opp.title,
        source: `Lighthouse (${opp.id})`,
        label: 'Rule-Based',
        status: 'Potential',
        confidence: 'Medium',
        evidence: opp.displayValue || (opp.savingsMs ? `Estimated savings ~${opp.savingsMs}ms` : 'Lighthouse opportunity'),
        explanation: opp.description,
        impact: opp.displayValue || (opp.savingsMs ? `Potential savings of ~${opp.savingsMs}ms.` : 'Impacts page load speed and responsiveness.'),
        suggestedFix: `Address "${opp.title}" by deferring non-critical assets, compressing payloads, or tightening cache headers.`,
        verificationInstructions: 'Re-run Lighthouse after changes and compare the metric and opportunity savings.',
        wcagOrStandard: 'Core Web Vitals / Lighthouse',
      });
    }
  }

  // 7. SEO Essentials (only confirmed errors & actionable warnings; opportunities noted lightly)
  if (report.seo) {
    const actionable = report.seo.checks.filter((c) => {
      const cls = c.classification ?? (c.status === 'fail' ? 'error' : c.status === 'warn' ? 'warning' : 'pass');
      return cls === 'error' || cls === 'warning';
    });
    for (const chk of actionable.slice(0, 5)) {
      const cls = chk.classification ?? (chk.status === 'fail' ? 'error' : 'warning');
      let snippet: string | undefined;
      let lang: AiFixItem['codeLanguage'] = 'html';
      let twig: string | undefined;
      if (chk.id === 'seo-title') {
        snippet = `<title>TODO: Primary Topic — Brand Name</title>`;
        twig = `<title>{{ head_title|safe_join(' | ') }}</title>`;
      } else if (chk.id === 'seo-lang') {
        snippet = `<html lang="en">`;
        twig = `<html{{ html_attributes }}>`;
      } else if (chk.id === 'seo-viewport') {
        snippet = `<meta name="viewport" content="width=device-width, initial-scale=1.0" />`;
      } else if (chk.id === 'seo-h1') {
        snippet = `<h1>TODO: Clear Primary Heading Describing This Page</h1>`;
        twig = `<h1>{{ label }}</h1>`;
      }
      fixes.push({
        id: nextId('seo'),
        category: 'seo',
        severity: cls === 'error' ? 'moderate' : 'minor',
        title: `${cls === 'error' ? 'Fix missing' : 'Review'} ${chk.label}`,
        source: `SEO Essentials (${chk.id})`,
        label: 'Rule-Based',
        status: cls === 'error' ? 'Confirmed' : 'Needs Review',
        confidence: cls === 'error' ? 'High' : 'Medium',
        evidence: chk.value || 'Missing',
        explanation: chk.recommendation,
        impact: cls === 'error'
          ? 'Affects core crawlability, indexing clarity, or mobile rendering.'
          : 'Contextual SEO improvement — verify whether change fits this page type.',
        suggestedFix: chk.recommendation,
        codeSnippet: snippet,
        codeLanguage: lang,
        drupalTwigSnippet: twig,
        verificationInstructions: 'Inspect the rendered page source / <head> and re-run SEO Essentials to confirm resolution.',
        wcagOrStandard: 'Technical SEO',
        needsReview: cls !== 'error' || ['seo-title', 'seo-h1'].includes(chk.id),
        reviewReason: 'Customize any placeholder copy to match the real page content.',
      });
    }
  }

  const rank: Record<ImpactLevel, number> = { critical: 0, serious: 1, moderate: 2, minor: 3, info: 4 };
  fixes.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return fixes;
}

function buildExecutiveSummary(report: Omit<AuditReport, 'aiRemediation'>, fixes: AiFixItem[]): {
  summary: string;
  priorities: string[];
} {
  const crit = fixes.filter((f) => f.severity === 'critical').length;
  const ser = fixes.filter((f) => f.severity === 'serious').length;
  const scoreText = report.overallScore === null ? 'N/A' : `${report.overallScore}/100 (${report.overallGrade})`;
  const summary =
    fixes.length === 0
      ? `This audit of ${report.url} produced a SitePulse quality indicator of ${scoreText} with no critical or major issues detected across the enabled checks.`
      : `Audited ${report.url} with a SitePulse quality indicator of ${scoreText} (proprietary indicator, not WCAG certification). Identified ${crit} critical and ${ser} serious remediation item(s) across accessibility, responsive UI, images, links, performance, and SEO. Prioritize the highest-severity fixes below for the fastest user-experience and compliance gains.`;

  const priorities = fixes.slice(0, 4).map((f) => `${f.title} (${f.category.toUpperCase()} — ${f.severity})`);
  return { summary, priorities };
}

function buildAuditPrompt(report: Omit<AuditReport, 'aiRemediation'>): string {
  const compactContext = {
    url: report.url,
    overallScore: report.overallScore,
    overallGrade: report.overallGrade,
    categoryScores: report.categoryScores,
    axeViolations: report.accessibility.axe?.violations.slice(0, 10).map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      wcag: v.wcagCriteria,
      nodeCount: v.nodeCount,
      sampleHtml: v.nodes[0]?.html,
      selector: v.nodes[0]?.target.join(' '),
    })),
    waveSummary: report.accessibility.wave?.summary,
    viewportIssues: report.viewports?.viewports.map((vp) => ({
      name: vp.name,
      overflowPx: vp.overflowPx,
      smallTapTargets: vp.smallTapTargetsCount,
      issues: vp.issues.map((i) => i.message),
    })),
    imagesSummary: report.images
      ? {
          total: report.images.totalImages,
          broken: report.images.brokenCount,
          missingAlt: report.images.missingAltCount,
          missingDimensions: report.images.missingDimensionsCount,
          legacyFormat: report.images.legacyFormatCount,
          largeFiles: report.images.largeFileCount,
          totalSize: report.images.totalSizeFormatted,
        }
      : null,
    linksSummary: report.linksNetwork
      ? {
          brokenLinks: report.linksNetwork.links.filter((l) => !l.ok).slice(0, 6),
          failedRequests: report.linksNetwork.failedRequests.slice(0, 5),
        }
      : null,
    lighthouseScores: report.lighthouse?.scores,
    lighthouseOpportunities: report.lighthouse?.opportunities.slice(0, 6),
    seoFailures: report.seo?.checks.filter((c) => c.status !== 'pass').slice(0, 8),
  };

  return `You are a principal web accessibility (WCAG 2.2), performance, UI, SEO, and Drupal Twig engineer.
Analyze this automated website audit JSON and return STRICT JSON ONLY (no markdown fences) matching this exact schema:
{
  "executiveSummary": "2-3 clear sentences summarizing site health, biggest risks, and immediate impact",
  "topPriorities": ["priority 1", "priority 2", "priority 3", "priority 4"],
  "fixes": [
    {
      "category": "accessibility|viewport|images|links|performance|seo",
      "severity": "critical|serious|moderate|minor",
      "status": "Confirmed|Potential|Needs Review|Unverified",
      "confidence": "High|Medium|Low",
      "title": "short action-oriented title",
      "source": "e.g. axe-core (color-contrast)",
      "selector": "optional css selector or url",
      "evidence": "concrete observation from the audit data",
      "explanation": "plain-English root cause explanation",
      "impact": "who is affected and why it matters",
      "suggestedFix": "step-by-step concrete remediation",
      "codeSnippet": "copy-pasteable HTML/CSS/JS/Drupal Twig fix snippet",
      "codeLanguage": "html|css|javascript|twig",
      "drupalTwigSnippet": "optional Drupal Twig template snippet when applicable",
      "verificationInstructions": "how a developer should verify the fix",
      "wcagOrStandard": "e.g. WCAG 2.2 SC 1.4.3 or Core Web Vitals",
      "needsReview": true,
      "reviewReason": "brief note for developer review"
    }
  ]
}
STRICT RULES:
- Never fabricate alt text descriptions; use a TODO placeholder asking the author to describe the real image or use alt="" if decorative.
- Never recommend loading="lazy" for likely LCP / above-the-fold hero images.
- Never recommend global overflow-x: hidden to conceal horizontal overflow.
- Never treat unverified, blocked (403), pending, or timed-out resources as confirmed defects.
- Set needsReview: true on every fix.
Include up to 12 highest-impact fixes. Tailor code snippets to the real findings.
Audit data:
${JSON.stringify(compactContext)}`;
}

function parseAiJson(
  rawText: string,
  report: Omit<AuditReport, 'aiRemediation'>,
  baselineFixes: AiFixItem[],
  meta: { provider: 'gemini' | 'azure-openai'; model: string; note: string }
): AiRemediationResult {
  const cleanJson = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const parsed = JSON.parse(cleanJson) as {
    executiveSummary?: string;
    topPriorities?: string[];
    fixes?: Array<Partial<AiFixItem>>;
  };

  const parsedFixes: AiFixItem[] = (parsed.fixes || []).map((f, idx) => ({
    id: `ai-${idx + 1}`,
    category: (['accessibility', 'viewport', 'images', 'links', 'performance', 'seo'].includes(String(f.category))
      ? f.category
      : 'accessibility') as AiFixItem['category'],
    severity: (['critical', 'serious', 'moderate', 'minor', 'info'].includes(String(f.severity))
      ? f.severity
      : 'moderate') as ImpactLevel,
    status: (['Confirmed', 'Potential', 'Needs Review', 'Unverified', 'Passed', 'Skipped'].includes(String(f.status))
      ? f.status
      : 'Needs Review') as AiFixItem['status'],
    confidence: (['High', 'Medium', 'Low'].includes(String(f.confidence))
      ? f.confidence
      : 'Medium') as AiFixItem['confidence'],
    label: 'AI-Assisted',
    title: f.title || 'Recommended fix',
    source: f.source || (meta.provider === 'azure-openai' ? 'Azure OpenAI' : 'Gemini AI'),
    selector: f.selector,
    evidence: f.evidence,
    explanation: f.explanation || '',
    impact: f.impact || '',
    suggestedFix: f.suggestedFix || '',
    codeSnippet: f.codeSnippet,
    codeLanguage: (['html', 'css', 'javascript', 'twig'].includes(String(f.codeLanguage))
      ? f.codeLanguage
      : 'html') as AiFixItem['codeLanguage'],
    drupalTwigSnippet: f.drupalTwigSnippet,
    verificationInstructions: f.verificationInstructions || 'Review generated code and re-run SitePulse to verify the fix.',
    wcagOrStandard: f.wcagOrStandard,
    // All AI-generated recommendations and code must be marked for developer review
    needsReview: true,
    reviewReason: f.reviewReason || 'AI-Assisted suggestion — review carefully before applying to production.',
  }));

  const fallbackSummary = buildExecutiveSummary(report, baselineFixes);

  return {
    provider: meta.provider,
    model: meta.model,
    note: meta.note,
    executiveSummary: parsed.executiveSummary || fallbackSummary.summary,
    topPriorities: Array.isArray(parsed.topPriorities) && parsed.topPriorities.length > 0
      ? parsed.topPriorities.slice(0, 5)
      : fallbackSummary.priorities,
    fixes: parsedFixes.length > 0 ? parsedFixes : baselineFixes,
  };
}

async function callAzureOpenAi(
  report: Omit<AuditReport, 'aiRemediation'>,
  baselineFixes: AiFixItem[],
  config: { endpoint: string; apiKey: string; deployment: string; apiVersion: string }
): Promise<AiRemediationResult> {
  const base = config.endpoint.replace(/\/+$/, '');
  const url = `${base}/openai/deployments/${encodeURIComponent(config.deployment)}/chat/completions?api-version=${encodeURIComponent(config.apiVersion)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'api-key': config.apiKey,
      },
      signal: controller.signal,
      body: JSON.stringify({
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'You are a principal web accessibility, responsive UI, performance, and SEO engineer. Respond strictly with valid JSON.' },
          { role: 'user', content: buildAuditPrompt(report) },
        ],
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Azure OpenAI HTTP ${res.status}: ${truncateText(body, 180)}`);
    }

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawText = payload.choices?.[0]?.message?.content;
    if (!rawText) throw new Error('Azure OpenAI returned empty content.');

    return parseAiJson(rawText, report, baselineFixes, {
      provider: 'azure-openai',
      model: config.deployment,
      note: `Explanations and code fixes generated via Azure OpenAI (${config.deployment}).`,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function callGemini(
  report: Omit<AuditReport, 'aiRemediation'>,
  baselineFixes: AiFixItem[],
  apiKey: string,
  model: string
): Promise<AiRemediationResult> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts: [{ text: buildAuditPrompt(report) }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Gemini API HTTP ${res.status}: ${truncateText(body, 180)}`);
    }

    const payload = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = payload.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) throw new Error('Gemini API returned empty content.');

    return parseAiJson(rawText, report, baselineFixes, {
      provider: 'gemini',
      model,
      note: `Explanations and code fixes generated live via Google Gemini (${model}).`,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function runAiRemediation(
  report: Omit<AuditReport, 'aiRemediation'>,
  options: { geminiApiKey?: string; geminiModel?: string } = {}
): Promise<AiRemediationResult> {
  const baselineFixes = buildDeterministicFixes(report);
  const { summary, priorities } = buildExecutiveSummary(report, baselineFixes);

  // 1. Prefer Azure OpenAI when configured (enterprise-approved endpoint)
  const azureEndpoint = (process.env.AZURE_OPENAI_ENDPOINT ?? '').trim();
  const azureApiKey = (process.env.AZURE_OPENAI_API_KEY ?? '').trim();
  const azureDeployment = (process.env.AZURE_OPENAI_DEPLOYMENT ?? '').trim();
  const azureApiVersion = (process.env.AZURE_OPENAI_API_VERSION ?? '2024-10-21').trim();

  if (azureEndpoint && azureApiKey && azureDeployment) {
    try {
      return await callAzureOpenAi(report, baselineFixes, {
        endpoint: azureEndpoint,
        apiKey: azureApiKey,
        deployment: azureDeployment,
        apiVersion: azureApiVersion,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        provider: 'built-in-engine',
        note: `Azure OpenAI call failed (${msg}); generated fixes using the built-in remediation engine.`,
        executiveSummary: summary,
        topPriorities: priorities,
        fixes: baselineFixes,
        error: msg,
      };
    }
  }

  // 2. Otherwise use Google Gemini when configured
  const apiKey = (options.geminiApiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  const model = (options.geminiModel ?? process.env.GEMINI_MODEL ?? 'gemini-2.5-flash').trim();

  if (apiKey) {
    try {
      return await callGemini(report, baselineFixes, apiKey, model);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        provider: 'built-in-engine',
        note: `Gemini API call failed (${msg}); generated fixes using the built-in remediation engine.`,
        executiveSummary: summary,
        topPriorities: priorities,
        fixes: baselineFixes,
        error: msg,
      };
    }
  }

  // 3. Zero-key built-in remediation engine
  return {
    provider: 'built-in-engine',
    note: 'Using the built-in WCAG 2.2 / performance / SEO remediation engine (no API key required). Set GEMINI_API_KEY or AZURE_OPENAI_* to enable live LLM explanations.',
    executiveSummary: summary,
    topPriorities: priorities,
    fixes: baselineFixes,
  };
}
