/** T-908 criterion 5 (flakes): the flow lint refuses retries, text selectors and fixed waits; the real flows pass. */
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lintFlow, lintFlowDir } from './lint-flows.js';

const HEAD = 'appId: x\n---\n';
const rules = (body: string): string[] => lintFlow('f.yaml', HEAD + body).map((i) => i.rule);

describe('flow lint (T-908 section 7)', () => {
  it('passes the committed flows', () => {
    const dir = fileURLToPath(new URL('../../../apps/mobile/e2e/flows', import.meta.url));
    expect(lintFlowDir(dir)).toEqual([]);
  });

  it('accepts an id selector and a wait for an id', () => {
    expect(
      rules(
        '- tapOn:\n    id: save\n- extendedWaitUntil:\n    visible:\n      id: done\n    timeout: 5000\n',
      ),
    ).toEqual([]);
    expect(rules('- waitForAnimationToEnd:\n    timeout: 1500\n')).toEqual([]);
  });

  it('refuses retry anywhere', () => {
    expect(
      rules('- retry:\n    maxRetries: 3\n    commands:\n      - tapOn:\n          id: x\n'),
    ).toContain('no-retry');
    expect(rules('- tapOn:\n    id: x\n    retryTapIfNoChange: true\n')).toEqual([]);
  });

  it('refuses an extendedWaitUntil that does not wait for an id', () => {
    expect(rules('- extendedWaitUntil:\n    visible: "Done"\n    timeout: 30000\n')).toContain(
      'wait-for-id',
    );
  });

  it('refuses a fixed animation wait over 2 s', () => {
    expect(rules('- waitForAnimationToEnd:\n    timeout: 5000\n')).toContain(
      'short-animation-wait',
    );
  });

  it('refuses text selectors, as a string and as a key', () => {
    expect(rules('- tapOn: "Sign in"\n')).toContain('by-id');
    expect(rules('- assertVisible:\n    text: "Done"\n')).toContain('by-id');
  });
});
