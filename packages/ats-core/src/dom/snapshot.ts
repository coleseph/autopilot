/// <reference lib="dom" />
/**
 * DomSnapshot (T-405): a value-free description of the page, taken in the page by the same
 * function in both runtimes (the extension content script calls it directly, Playwright passes
 * it to `page.evaluate`). It therefore must stay self-contained: no imports, no outer variables,
 * no helpers defined outside the function body.
 *
 * It records what each control is and where it is, never what is typed in it (TM-EXT-05):
 * text values are not read; only `empty` (a boolean) is. Option values of selects, radios and
 * checkboxes are attributes the page author wrote, not user data.
 */

export interface SnapshotOption {
  readonly value: string;
  readonly label: string;
}

export interface SnapshotControl {
  /** CSS selector that matches exactly this element. */
  readonly selector: string;
  readonly tag: 'input' | 'select' | 'textarea';
  /** Input type, or `select-one` / `select-multiple` / `textarea`. */
  readonly type: string;
  readonly name: string;
  readonly id: string;
  /** Own label (label[for], wrapping label, aria-label), without aria-hidden parts. */
  readonly label: string;
  /** For radio and checkbox inputs: the label of the enclosing group, if any. */
  readonly groupLabel: string;
  /** The value attribute of a radio or checkbox (author-written); '' for other controls. */
  readonly optionValue: string;
  readonly options: readonly SnapshotOption[];
  readonly required: boolean;
  readonly maxLength: number | null;
  readonly autocomplete: string;
  readonly accept: string;
  readonly visible: boolean;
  readonly invalid: boolean;
  readonly empty: boolean;
  /** id of the enclosing form, '' when none. */
  readonly formId: string;
}

export interface SnapshotFrame {
  /** Origin and path only (no query). */
  readonly src: string;
  readonly title: string;
  readonly visible: boolean;
  /**
   * class and id tokens of the frame's nearest ancestors (up to six) that mention captcha,
   * turnstile or challenge, so a frame inside a vendor's corner badge can be told from a widget
   * (T-954). Absent in older snapshots, which leaves a visible frame interactive.
   */
  readonly within?: readonly string[];
}

export interface SnapshotButton {
  readonly selector: string;
  readonly text: string;
  readonly type: string;
  readonly visible: boolean;
  /** Author markers such as data-qa / data-step-next, for adapters to find navigation. */
  readonly markers: readonly string[];
}

export interface DomSnapshot {
  readonly url: string;
  readonly title: string;
  readonly controls: readonly SnapshotControl[];
  readonly buttons: readonly SnapshotButton[];
  readonly frames: readonly SnapshotFrame[];
  /** class and id tokens that mention captcha, turnstile or challenge. */
  readonly challengeMarkers: readonly string[];
  /** Visible h1-h3 and legend text, trimmed to 200 chars each. */
  readonly headings: readonly string[];
  /** Visible role=alert text, trimmed to 200 chars each. */
  readonly alerts: readonly string[];
  /**
   * What the visible links and buttons say about an account with the hiring system (T-957 D9):
   * `sign_out` is a way to sign out, `my_greenhouse` a MyGreenhouse control that does not invite the
   * person to sign in. Never the text itself, which can hold a name. Absent in older snapshots.
   */
  readonly account?: readonly ('sign_out' | 'my_greenhouse')[];
}

/* eslint-disable -- serialized into the page: plain DOM code, no outer references */
export function captureDomSnapshot(target?: Document): DomSnapshot {
  const doc = target ?? document;
  const win = doc.defaultView ?? window;
  const clip = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);
  const textOf = (el: Element | null): string => {
    if (!el) return '';
    const clone = el.cloneNode(true) as Element;
    clone
      .querySelectorAll('[aria-hidden="true"],input,select,textarea,script,style')
      .forEach((n) => n.remove());
    return clip(clone.textContent || '', 1000);
  };
  const esc = (s: string) =>
    win.CSS && win.CSS.escape ? win.CSS.escape(s) : s.replace(/["\\]/g, '\\$&');
  const unique = (sel: string) => {
    try {
      return doc.querySelectorAll(sel).length === 1;
    } catch {
      return false;
    }
  };
  const pathOf = (el: Element): string => {
    const parts: string[] = [];
    let cur: Element | null = el;
    while (cur && cur !== doc.documentElement) {
      if (cur.id && unique('#' + esc(cur.id))) {
        parts.unshift('#' + esc(cur.id));
        return parts.join(' > ');
      }
      const tag = cur.tagName.toLowerCase();
      let n = 1;
      let sib = cur.previousElementSibling;
      while (sib) {
        if (sib.tagName === cur.tagName) n++;
        sib = sib.previousElementSibling;
      }
      parts.unshift(tag + ':nth-of-type(' + n + ')');
      cur = cur.parentElement;
    }
    parts.unshift('html');
    return parts.join(' > ');
  };
  const selectorOf = (el: Element): string => {
    if (el.id && unique('#' + esc(el.id))) return '#' + esc(el.id);
    const tag = el.tagName.toLowerCase();
    const name = el.getAttribute('name');
    if (name) {
      let sel = tag + '[name="' + esc(name) + '"]';
      const value = el.getAttribute('value');
      if (
        (el as HTMLInputElement).type === 'radio' ||
        (el as HTMLInputElement).type === 'checkbox'
      ) {
        if (value !== null) sel += '[value="' + esc(value) + '"]';
      }
      if (unique(sel)) return sel;
    }
    return pathOf(el);
  };
  const visible = (el: Element): boolean => {
    if ((el as HTMLInputElement).type === 'hidden') return false;
    if (el.closest('[hidden],[aria-hidden="true"],[inert]')) return false;
    let cur: Element | null = el;
    while (cur) {
      const st = win.getComputedStyle(cur);
      if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse')
        return false;
      if (Number(st.opacity) === 0) return false;
      if (cur !== el && (st.overflow !== 'visible' || st.clipPath !== 'none')) {
        // A clipping ancestor with no area hides its content (a common honeypot pattern).
        const cr = cur.getBoundingClientRect();
        if (cr.width < 2 || cr.height < 2) return false;
      }
      cur = cur.parentElement;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    // Positioned off the page (left/top of the document) is hidden too.
    return r.right + win.scrollX > 0 && r.bottom + win.scrollY > 0;
  };
  const starred = (el: Element | null): boolean =>
    !!el && /\*\s*$/.test((el.textContent || '').trim());
  const labelEl = (el: Element): Element | null => {
    if (el.id) {
      const l = doc.querySelector('label[for="' + esc(el.id) + '"]');
      if (l) return l;
    }
    return el.closest('label');
  };
  const groupEl = (el: Element): Element | null =>
    el.closest('[role="radiogroup"],[role="group"],fieldset');
  const groupLabelEl = (g: Element | null): Element | null => {
    if (!g) return null;
    if (g.id) {
      const l = doc.querySelector('label[for="' + esc(g.id) + '"]');
      if (l) return l;
    }
    return g.tagName === 'FIELDSET' ? g.querySelector(':scope > legend') : null;
  };
  const ownLabel = (el: Element): string => {
    const own = labelEl(el);
    if (own) return textOf(own);
    const aria = el.getAttribute('aria-label');
    if (aria) return clip(aria, 1000);
    const by = el.getAttribute('aria-labelledby');
    if (by)
      return clip(
        by
          .split(/\s+/)
          .map((i) => textOf(doc.getElementById(i)))
          .join(' '),
        1000,
      );
    return '';
  };
  const groupLabel = (el: Element): string => {
    const g = el.closest('[role="radiogroup"],[role="group"],fieldset');
    if (!g) return '';
    if (g.id) {
      const l = doc.querySelector('label[for="' + esc(g.id) + '"]');
      if (l) return textOf(l);
    }
    const by = g.getAttribute('aria-labelledby');
    if (by)
      return clip(
        by
          .split(/\s+/)
          .map((i) => textOf(doc.getElementById(i)))
          .join(' '),
        1000,
      );
    const aria = g.getAttribute('aria-label');
    if (aria) return clip(aria, 1000);
    if (g.tagName === 'FIELDSET') return textOf(g.querySelector(':scope > legend'));
    return '';
  };
  const tokenField = /^(g-recaptcha|h-captcha|cf-turnstile)-response/i;
  const controls: SnapshotControl[] = [];
  doc.querySelectorAll('input,select,textarea').forEach((node) => {
    const el = node as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const tag = el.tagName.toLowerCase() as 'input' | 'select' | 'textarea';
    const type =
      tag === 'input'
        ? (el as HTMLInputElement).type
        : tag === 'select'
          ? (el as HTMLSelectElement).type
          : 'textarea';
    const isChoice = type === 'radio' || type === 'checkbox';
    let empty: boolean;
    if (type === 'file')
      empty = !((el as HTMLInputElement).files && (el as HTMLInputElement).files!.length);
    else if (type === 'radio' && el.name) {
      empty = !doc.querySelector('input[type="radio"][name="' + esc(el.name) + '"]:checked');
    } else if (type === 'checkbox') empty = !(el as HTMLInputElement).checked;
    else if (tokenField.test(el.name || '') || tokenField.test(el.id || ''))
      // A bot check's token is never read, not even whether it is set (T-954, ADR-0034).
      empty = true;
    else empty = el.value === '';
    const options: SnapshotOption[] =
      tag === 'select'
        ? Array.from((el as HTMLSelectElement).options).map((o) => ({
            value: o.value,
            label: clip(o.text, 500),
          }))
        : [];
    const ml = tag === 'select' ? -1 : (el as HTMLInputElement).maxLength;
    controls.push({
      selector: selectorOf(el),
      tag,
      type,
      name: el.getAttribute('name') || '',
      id: el.id || '',
      label: ownLabel(el),
      groupLabel: isChoice ? groupLabel(el) : '',
      optionValue: isChoice ? el.getAttribute('value') || 'on' : '',
      options,
      required:
        el.required ||
        el.getAttribute('aria-required') === 'true' ||
        (isChoice &&
          !!groupEl(el) &&
          (groupEl(el)!.getAttribute('aria-required') === 'true' ||
            starred(groupLabelEl(groupEl(el))))) ||
        (!isChoice && starred(labelEl(el))),
      maxLength: ml > 0 ? ml : null,
      autocomplete: el.getAttribute('autocomplete') || '',
      accept: el.getAttribute('accept') || '',
      visible: visible(el),
      invalid: el.getAttribute('aria-invalid') === 'true',
      empty,
      formId: (el.form && el.form.id) || '',
    });
  });
  const buttons: SnapshotButton[] = [];
  doc.querySelectorAll('button,input[type="submit"]').forEach((b) => {
    const markers: string[] = [];
    for (const a of Array.from(b.attributes)) {
      if (a.name.startsWith('data-'))
        markers.push(a.value ? a.name + '=' + clip(a.value, 60) : a.name);
    }
    buttons.push({
      selector: selectorOf(b),
      text: clip(b.textContent || (b as HTMLInputElement).value || '', 120),
      type: (b as HTMLButtonElement).type || '',
      visible: visible(b),
      markers,
    });
  });
  const frames: SnapshotFrame[] = [];
  doc.querySelectorAll('iframe').forEach((f) => {
    let src = '';
    try {
      const u = new URL(f.getAttribute('src') || 'about:blank', doc.baseURI);
      src = u.protocol === 'about:' ? 'about:blank' : u.origin + u.pathname;
    } catch {
      src = '';
    }
    const within: string[] = [];
    let up: Element | null = f.parentElement;
    for (let depth = 0; up && depth < 6; depth++, up = up.parentElement) {
      for (const t of [up.id, ...Array.from(up.classList)])
        if (t && /captcha|turnstile|challenge/i.test(t) && within.length < 10)
          within.push(clip(t, 80));
    }
    frames.push({ src, title: clip(f.title || '', 200), visible: visible(f), within });
  });
  const markerSet: string[] = [];
  doc
    .querySelectorAll(
      '[class*="captcha" i],[id*="captcha" i],[class*="turnstile" i],[id*="turnstile" i],[class*="challenge" i],[id*="challenge" i]',
    )
    .forEach((el) => {
      const tokens = [el.id, ...Array.from(el.classList)].filter((t) =>
        /captcha|turnstile|challenge/i.test(t),
      );
      for (const t of tokens)
        if (markerSet.indexOf(t) < 0 && markerSet.length < 50) markerSet.push(clip(t, 80));
    });
  const headings: string[] = [];
  doc.querySelectorAll('h1,h2,h3,legend').forEach((h) => {
    if (headings.length < 50 && visible(h)) headings.push(clip(h.textContent || '', 200));
  });
  const alerts: string[] = [];
  doc.querySelectorAll('[role="alert"]').forEach((a) => {
    const t = clip(a.textContent || '', 200);
    if (t && alerts.length < 50 && visible(a)) alerts.push(t);
  });
  const account: ('sign_out' | 'my_greenhouse')[] = [];
  doc.querySelectorAll('a,button,[role="button"]').forEach((el) => {
    const said = [el.textContent, el.getAttribute('aria-label'), el.getAttribute('title')].join(
      ' ',
    );
    const mine =
      /my\s?greenhouse/i.test(said) ||
      ('hostname' in el && String(el.hostname).toLowerCase() === 'my.greenhouse.io');
    const invites =
      /(sign|log)[\s-]?in|auto-?fill|quick apply|create|connect|with my\s?greenhouse/i.test(said);
    const says = /(sign|log)[\s-]?out/i.test(said)
      ? 'sign_out'
      : mine && !invites
        ? 'my_greenhouse'
        : null;
    if (says && account.indexOf(says) < 0 && visible(el)) account.push(says);
  });
  return {
    url: doc.location.href,
    title: clip(doc.title, 200),
    controls,
    buttons,
    frames,
    challengeMarkers: markerSet,
    headings,
    alerts,
    account,
  };
}
/* eslint-enable */
