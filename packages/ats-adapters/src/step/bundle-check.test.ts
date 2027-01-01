/**
 * T-754 AC 1: the script that ships to a page where the person sends cannot press Next or Submit.
 * The real step and watch entries are built and checked, and then the check is shown to catch each
 * way of breaking the limit when it is planted.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { checkStepBundle } from './bundle-check.js';
import { bundle, bundleSource } from './fixtures/build.js';

let step = '';
let watch = '';

beforeAll(async () => {
  [step, watch] = await Promise.all([bundle('entry-step.ts'), bundle('entry-watch.ts')]);
}, 60_000);

describe('T-754 AC 1: what the built scripts can do', () => {
  it('the step script holds one press, one dispatch of input and change, one listener', () => {
    expect(step.length).toBeGreaterThan(1000);
    expect(checkStepBundle(step, 'step')).toEqual([]);
  });

  it('the watch script holds no press, no dispatch, no listener and no write', () => {
    expect(watch.length).toBeGreaterThan(1000);
    expect(checkStepBundle(watch, 'watch')).toEqual([]);
  });

  it('neither script holds the form executor, the submit step or a selector click', () => {
    for (const code of [step, watch]) {
      expect(code).not.toContain('executeFillPlan');
      expect(code).not.toContain('submitForm');
      expect(code).not.toMatch(/click\s*\(\s*selector/);
    }
  });

  it('T-754 AC 2: no step path waits, so a press fills one step and returns (W2 condition 3)', () => {
    for (const code of [step, watch]) {
      expect(code).not.toMatch(/\bawait\b/);
      expect(code).not.toMatch(/\basync\b/);
      expect(code).not.toContain('.then(');
      expect(code).not.toContain('new Promise');
    }
  });
});

describe('T-754 AC 1: the check catches a planted violation', () => {
  const planted: readonly (readonly [string, string, string])[] = [
    ['a second press', `document.querySelector('#next').click();`, 'click: 2 call sites'],
    ['a submit', `document.forms[0].requestSubmit();`, 'contains requestSubmit'],
    ['a form submit call', `document.forms[0].submit();`, 'contains .submit('],
    [
      'a key press',
      `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));`,
      'contains KeyboardEvent',
    ],
    [
      'a mouse event',
      `document.body.dispatchEvent(new MouseEvent('click'));`,
      'contains MouseEvent',
    ],
    [
      'a second dispatch',
      `document.body.dispatchEvent(new Event('submit'));`,
      'dispatchEvent: 2 call sites',
    ],
    [
      'a second listener',
      `document.addEventListener('keydown', () => undefined);`,
      'addEventListener: 2 call sites',
    ],
    ['a timer', `setTimeout(() => undefined, 10);`, 'contains setTimeout'],
    ['a page watcher', `new MutationObserver(() => undefined);`, 'contains MutationObserver'],
    ['a request from the page', `void fetch('/x');`, 'contains fetch('],
    ['moving the focus', `document.body.focus();`, 'contains .focus('],
    ['going to another address', `location.href = '/next';`, 'sets the page address'],
    ['assigning the address', `location.assign('/next');`, 'contains location.assign'],
    ['opening a window', `window.open('/next');`, 'contains window.open'],
    ['a socket', `new WebSocket('wss://x.example');`, 'contains WebSocket'],
    ['a message to the page', `window.postMessage('x', '*');`, 'contains postMessage'],
  ];
  it.each(planted)('%s in the step script', async (_name, line, expected) => {
    const code = await bundleSource(`import './entry-step.ts';\n${line}`);
    expect(checkStepBundle(code, 'step').join('\n')).toContain(expected);
  });

  it('the form executor pulled into the step script', async () => {
    const code = await bundleSource(
      `import './entry-step.ts';\nimport { executeFillPlan } from '@autopilot/ats-core';\n(globalThis as Record<string, unknown>).x = executeFillPlan;`,
    );
    expect(checkStepBundle(code, 'step').join('\n')).toContain('contains executeFillPlan');
  });

  it('any press, write or listener in the watch script', async () => {
    const press = await bundleSource(`import './entry-watch.ts';\ndocument.body.click();`);
    expect(checkStepBundle(press, 'watch').join('\n')).toContain('click: 1 call sites');
    const write = await bundleSource(
      `import './entry-watch.ts';\nimport { createStepDriver } from '@autopilot/ats-core/step';\ncreateStepDriver(document).typeIfEmpty('#a', 'x');`,
    );
    const found = checkStepBundle(write, 'watch').join('\n');
    expect(found).toContain('dispatchEvent: 1 call sites');
    expect(found).toContain('contains DataTransfer');
  });

  it('a dispatch that is not limited to input and change, or a listener that trusts any event', () => {
    const open = step.replace('["input", "change"]', '["input", "change", "submit"]');
    expect(checkStepBundle(open, 'step')).toContain(
      'the one dispatch is not limited to input and change',
    );
    expect(checkStepBundle(step.replaceAll('isTrusted', 'ok'), 'step')).toContain(
      'the one listener does not check isTrusted',
    );
  });
});
