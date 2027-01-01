/**
 * What ships to a page where the person sends (T-754 AC 1, docs/design/T-754.md section 8). Given
 * the text of a built script, lists every way it breaks the limits of ADR-0040. The step script may
 * hold one press (on an answer choice), one event dispatch (`input` and `change`) and one listener
 * (the person's own press). The watch script may hold none of them and no write at all.
 *
 * The extension's bundle test runs this over each built `step/<system>.js` and `watch/<system>.js`.
 */
export type StepBundleKind = 'step' | 'watch';

const BANNED: readonly string[] = [
  'requestSubmit',
  '.submit(',
  'SubmitEvent',
  'KeyboardEvent',
  'MouseEvent',
  'PointerEvent',
  '.focus(',
  'eval(',
  'new Function(',
  'submitForm',
  'executeFillPlan',
  'advanceToLastStep',
  'nextStep',
  'setTimeout',
  'setInterval',
  'MutationObserver',
  'XMLHttpRequest',
  'fetch(',
  'sendBeacon',
  'localStorage',
  'indexedDB',
  'document.cookie',
  'location.assign',
  'location.replace',
  'location.reload',
  'window.open',
  'WebSocket',
  'EventSource',
  'postMessage',
  'history.pushState',
];

/** Setting the address, in any spelling. Reading it is how the script checks where it is. */
const SETS_ADDRESS = /\blocation(\.href)?\s*=(?!=)/;

const WATCH_BANNED: readonly string[] = ['DataTransfer', '.selected =', '.files =', 'setter.call'];

const LIMITS: Readonly<Record<StepBundleKind, Readonly<Record<string, number>>>> = {
  step: { click: 1, dispatchEvent: 1, newEvent: 1, addEventListener: 1 },
  watch: { click: 0, dispatchEvent: 0, newEvent: 0, addEventListener: 0 },
};

const COUNTED: Readonly<Record<string, RegExp>> = {
  click: /\.click\s*(\?\.)?\s*\(/g,
  dispatchEvent: /dispatchEvent\s*\(/g,
  newEvent: /new\s+Event\s*\(/g,
  addEventListener: /addEventListener\s*\(/g,
};

/** Every violation found, in words; an empty list means the script keeps the limits. */
export function checkStepBundle(code: string, kind: StepBundleKind): string[] {
  const found: string[] = [];
  for (const word of [...BANNED, ...(kind === 'watch' ? WATCH_BANNED : [])])
    if (code.includes(word)) found.push(`contains ${word}`);
  if (SETS_ADDRESS.test(code)) found.push('sets the page address');
  for (const [name, pattern] of Object.entries(COUNTED)) {
    const n = (code.match(pattern) ?? []).length;
    const limit = LIMITS[kind][name] ?? 0;
    if (kind === 'step' ? n !== limit : n > limit)
      found.push(`${name}: ${String(n)} call sites, must be ${String(limit)}`);
  }
  if (kind === 'step') {
    if (!/for\s*\(const type of \["input",\s*"change"\]\)/.test(code))
      found.push('the one dispatch is not limited to input and change');
    if (!/isTrusted/.test(code)) found.push('the one listener does not check isTrusted');
  }
  return found;
}
