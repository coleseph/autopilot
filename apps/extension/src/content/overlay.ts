/**
 * Fill highlight (T-408 §7.5): outlines drawn in a closed shadow root that sits above the page with
 * `pointer-events: none`. Page styles and elements are never changed; the overlay only reads
 * element positions. Green for filled, amber for fields the user still needs to answer. Labels
 * are not copied into the overlay, so no answer text is added to the page.
 */
import type { FormSchema } from '@autopilot/ats-core';

export interface Mark {
  readonly signature: string;
  readonly kind: 'filled' | 'needs_you';
}

export const OVERLAY_HOST_ID = 'autopilot-fill-overlay';

const COLORS = { filled: '#16a34a', needs_you: '#d97706' } as const;

export function drawOverlay(doc: Document, schema: FormSchema, marks: readonly Mark[]): number {
  doc.getElementById(OVERLAY_HOST_ID)?.remove();
  const host = doc.createElement('div');
  host.id = OVERLAY_HOST_ID;
  host.setAttribute('aria-hidden', 'true');
  Object.assign(host.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    width: '0',
    height: '0',
    zIndex: '2147483647',
    pointerEvents: 'none',
  });
  const root = host.attachShadow({ mode: 'closed' });
  const view = doc.defaultView;
  const scrollX = view?.scrollX ?? 0;
  const scrollY = view?.scrollY ?? 0;
  const selectorOf = new Map(
    schema.fields.flatMap((f) => (f.locator ? [[f.signature, f.locator.selector] as const] : [])),
  );
  let drawn = 0;
  for (const m of marks) {
    const sel = selectorOf.get(m.signature);
    const el = sel === undefined ? null : doc.querySelector(sel);
    if (el === null) continue;
    const r = el.getBoundingClientRect();
    const box = doc.createElement('div');
    Object.assign(box.style, {
      position: 'absolute',
      left: `${String(r.left + scrollX - 3)}px`,
      top: `${String(r.top + scrollY - 3)}px`,
      width: `${String(r.width + 6)}px`,
      height: `${String(r.height + 6)}px`,
      border: `2px solid ${COLORS[m.kind]}`,
      borderRadius: '4px',
      boxSizing: 'border-box',
      pointerEvents: 'none',
    });
    box.dataset.kind = m.kind;
    root.appendChild(box);
    drawn++;
  }
  doc.documentElement.appendChild(host);
  return drawn;
}
