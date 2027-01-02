/**
 * T-754 part 4: the step and watch scripts take messages from their own background only, in the
 * exact shapes, and hand each value to the kind of write its field takes. The filling itself is
 * tested in a real browser (e2e/step-fill.e2e.test.ts; ats-adapters step-fill.e2e.test.ts).
 */
import type { StepSpec } from '@autopilot/ats-core/step';
import { describe, expect, it } from 'vitest';
import { createStepScript, startStepScript, stepValueOf } from './script.js';
import { isFillMessage, isPlanMessage, isWatchMessage } from './wire.js';

const doc = { defaultView: {}, querySelector: () => null } as unknown as Document;
const chrome = {
  runtime: {
    id: 'ext',
    sendMessage: () => Promise.resolve(undefined),
    onMessage: { addListener: () => undefined },
  },
};
const script = createStepScript({
  chrome,
  document: doc,
  href: () => 'https://elsewhere.example/',
  spec: { tenantOf: () => null } as unknown as StepSpec,
});
const pinned = { tenant: 'Acme', job: '1' };

describe('T-754 part 4: the step script', () => {
  it('answers only its own background', () => {
    const plan = { type: 'step.plan', pinned, savedQuestionKeys: [] };
    expect(script.onMessage(plan, { id: 'other' })).toBeNull();
    expect(script.onMessage(plan, { id: 'ext', tab: {} })).toBeNull();
    expect(script.onMessage({ type: 'step.other' }, { id: 'ext' })).toBeNull();
  });

  it('checks its own address before reading the page', () => {
    const plan = { type: 'step.plan', pinned, savedQuestionKeys: [] };
    expect(script.onMessage(plan, { id: 'ext' })).toEqual({ ok: false, reason: 'wrong_place' });
    expect(script.onMessage({ type: 'step.fill', values: [] }, { id: 'ext' })).toEqual({
      status: 'no_plan',
    });
  });

  it('a value goes only to the kind of field that takes it', () => {
    expect(stepValueOf('text', 'Ada')).toEqual({ kind: 'text', text: 'Ada' });
    expect(stepValueOf('long_text', ['a'])).toBeNull();
    expect(stepValueOf('select', 'US')).toEqual({ kind: 'choice', choice: 'US' });
    expect(stepValueOf('radio', ['yes'])).toBeNull();
    expect(stepValueOf('checkboxes', ['a', 'b'])).toEqual({ kind: 'choices', chosen: ['a', 'b'] });
    expect(stepValueOf('checkboxes', 'a')).toBeNull();
    expect(stepValueOf('file', 'resume')).toBeNull();
  });
});

describe('T-754 part 4: the script messages', () => {
  it('accept the exact shapes and nothing else', () => {
    expect(isPlanMessage({ type: 'step.plan', pinned, savedQuestionKeys: ['q1:a'] })).toBe(true);
    expect(
      isPlanMessage({ type: 'step.plan', pinned: { tenant: '' }, savedQuestionKeys: [] }),
    ).toBe(false);
    expect(isPlanMessage({ type: 'step.plan', pinned, savedQuestionKeys: [1] })).toBe(false);
    expect(isFillMessage({ type: 'step.fill', values: [['k', 'v']] })).toBe(true);
    expect(isFillMessage({ type: 'step.fill', values: [['k', 1]] })).toBe(false);
    expect(isFillMessage({ type: 'step.fill', values: [['k']] })).toBe(false);
    expect(isWatchMessage({ type: 'watch.ask', pinned: { tenant: 'A', job: null } })).toBe(true);
    expect(isWatchMessage({ type: 'watch.ask', pinned: null })).toBe(false);
    expect(isWatchMessage([])).toBe(false);
  });
});

describe('T-754 part 4: a second injection of the same script', () => {
  it('adds no second listener', () => {
    let listeners = 0;
    const counting = {
      runtime: {
        ...chrome.runtime,
        onMessage: {
          addListener: () => {
            listeners += 1;
          },
        },
      },
    };
    const env = { chrome: counting, document: doc, href: () => '', spec: {} as StepSpec };
    startStepScript(env);
    startStepScript(env);
    expect(listeners).toBe(1);
  });
});
