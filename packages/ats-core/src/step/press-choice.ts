/**
 * The only press the step bundle can make (T-754 D5, ADR-0040 limit 1): on an answer choice.
 *
 * `pressChoice` holds the one `.click()` call of the bundle (the bundle test counts them). It
 * refuses unless the element is an answer choice inside the field being filled, and nothing on the
 * way up to the top of the page is a link, a button, a `summary` or a submit control: a click
 * travels upwards past the field. It also refuses a choice whose accessible name is a navigation
 * word, whatever its role says. A refusal leaves the field to the person.
 */
export interface ChoiceNode {
  readonly tagName: string;
  readonly parentElement: ChoiceNode | null;
  getAttribute(name: string): string | null;
  readonly textContent: string | null;
  readonly ownerDocument?: {
    getElementById(id: string): { textContent: string | null } | null;
  } | null;
  readonly labels?: ArrayLike<{ readonly textContent: string | null }> | null;
  /** The slot the node is shown in, and its root: a press is checked through shadow trees too. */
  readonly assignedSlot?: ChoiceNode | null;
  getRootNode?: () => unknown;
  click?: () => void;
}

export type PressRefusal =
  'not_a_choice' | 'outside_field' | 'inside_link_or_button' | 'navigation_name';

const CHOICE_ROLES: ReadonlySet<string> = new Set(['radio', 'checkbox', 'option', 'switch']);
const CHOICE_INPUT_TYPES: ReadonlySet<string> = new Set(['radio', 'checkbox']);
const ACTIVATING_TAGS: ReadonlySet<string> = new Set(['A', 'AREA', 'BUTTON', 'SUMMARY']);
const ACTIVATING_ROLES: ReadonlySet<string> = new Set(['button', 'link', 'menuitem', 'tab']);
const SUBMIT_INPUT_TYPES: ReadonlySet<string> = new Set(['submit', 'image', 'button', 'reset']);

/** Words that move a form on. A name that starts with one is never pressed. */
export const NAVIGATION_WORDS = [
  'next',
  'continue',
  'proceed',
  'save',
  'submit',
  'apply',
  'send',
  'review',
  'back',
  'previous',
  'finish',
  'done',
  'complete',
  'confirm',
  'sign in',
  'log in',
  'register',
  'create account',
] as const;

const tag = (n: ChoiceNode): string => n.tagName.toUpperCase();
const role = (n: ChoiceNode): string => (n.getAttribute('role') ?? '').trim().toLowerCase();
const inputType = (n: ChoiceNode): string => (n.getAttribute('type') ?? 'text').toLowerCase();
const words = (s: string | null | undefined): string =>
  (s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function isChoice(n: ChoiceNode): boolean {
  if (tag(n) === 'INPUT') return CHOICE_INPUT_TYPES.has(inputType(n));
  return CHOICE_ROLES.has(role(n));
}

/** A node whose activation does something other than choose an answer. */
function activates(n: ChoiceNode): boolean {
  if (ACTIVATING_TAGS.has(tag(n))) return true;
  if (tag(n) === 'INPUT' && SUBMIT_INPUT_TYPES.has(inputType(n))) return true;
  return ACTIVATING_ROLES.has(role(n));
}

/** Every name the page gives the choice: labelledby, aria-label, title, its labels, its own text. */
export function accessibleNames(n: ChoiceNode): string[] {
  const out: string[] = [];
  const by = n.getAttribute('aria-labelledby');
  if (by !== null) {
    for (const id of by.split(/\s+/).filter((i) => i !== ''))
      out.push(words(n.ownerDocument?.getElementById(id)?.textContent));
  }
  out.push(words(n.getAttribute('aria-label')), words(n.getAttribute('title')));
  out.push(words(n.getAttribute('value')));
  for (const l of Array.from(n.labels ?? [])) out.push(words(l.textContent));
  out.push(words(n.textContent));
  return out.filter((s) => s !== '');
}

export function isNavigationName(name: string, extra: readonly string[] = []): boolean {
  const n = words(name);
  return [...NAVIGATION_WORDS, ...extra.map(words)].some(
    (w) => w !== '' && (n === w || n.startsWith(`${w} `)),
  );
}

/** The node above, as the page shows it: the slot, else the parent, else the shadow root's host. */
function above(n: ChoiceNode): ChoiceNode | null {
  if (n.assignedSlot != null) return n.assignedSlot;
  if (n.parentElement !== null) return n.parentElement;
  const root = n.getRootNode?.();
  const host = typeof root === 'object' && root !== null && 'host' in root ? root.host : null;
  return typeof host === 'object' && host !== null && 'tagName' in host
    ? (host as ChoiceNode)
    : null;
}

/** Why this element may not be pressed, or null when it is an answer choice of this field. */
export function pressRefusal(
  el: ChoiceNode,
  field: ChoiceNode,
  navMarkers: readonly string[] = [],
): PressRefusal | null {
  if (!isChoice(el)) return 'not_a_choice';
  let inside = false;
  for (let cur: ChoiceNode | null = el; cur !== null; cur = above(cur)) {
    if (cur === field) inside = true;
    if (activates(cur)) return 'inside_link_or_button';
  }
  if (!inside) return 'outside_field';
  if (accessibleNames(el).some((n) => isNavigationName(n, navMarkers))) return 'navigation_name';
  return null;
}

/** Presses an answer choice, or says why not. The one press in the bundle. */
export function pressChoice(
  el: ChoiceNode,
  field: ChoiceNode,
  navMarkers: readonly string[] = [],
): PressRefusal | null {
  const refusal = pressRefusal(el, field, navMarkers);
  if (refusal !== null) return refusal;
  el.click?.();
  return null;
}
