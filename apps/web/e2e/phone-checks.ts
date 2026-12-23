/**
 * Phone checks (T-730), run inside the page. Two rules from docs/design/T-719.md:
 * every interactive control is at least 44px tall (24px for a `size="sm"` control inside a
 * table or card, and for a link inside a sentence, as WCAG 2.2 target size allows), and nothing
 * scrolls sideways at 320 CSS px (WCAG 1.4.10).
 */
import type { Page } from 'playwright';

export const PHONE_CONTEXT = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  userAgent:
    'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36',
} as const;

const CONTROLS =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="tab"], [role="button"]';

/** Describes every visible control that is too short to tap, or '' list when all are fine. */
export function tapTargetViolations(page: Page): Promise<string[]> {
  return page.$$eval(CONTROLS, (els) => {
    const out: string[] = [];
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden') continue;
      // The skip link is hidden until focused; it is off-screen, not a target.
      if (el.classList.contains('ap-skip-link') && r.bottom <= 0) continue;
      // A checkbox or radio is tapped through its label, which must be tall enough.
      const own = el.closest('label') ?? el;
      const box = own.getBoundingClientRect();
      // A link inside a sentence is exempt from the 44px rule; one that is the whole paragraph is not.
      const parent = el.parentElement;
      const inline =
        el.tagName === 'A' &&
        parent !== null &&
        parent.closest('p, figcaption, dd') !== null &&
        (parent.textContent ?? '').trim() !== (el.textContent ?? '').trim();
      const compact =
        inline ||
        el.getAttribute('data-size') === 'sm' ||
        el.closest('table, .ap-board__card') !== null;
      const min = compact ? 24 : 44;
      if (Math.max(r.height, box.height) + 0.5 < min) {
        const name = (el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 40);
        out.push(
          `${el.tagName.toLowerCase()} "${name}" is ${r.height.toFixed(0)}px tall, needs ${String(min)}`,
        );
      }
    }
    return out;
  });
}

/** Pixels the page is wider than the viewport (0 when nothing scrolls sideways). */
export function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() =>
    Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
  );
}
