import tseslint from 'typescript-eslint';
import { RuleTester } from 'eslint';
import { afterAll, describe, it } from 'vitest';
// @ts-expect-error -- plain ESM rule module without type declarations
import rule from './no-test-sleep.mjs';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { parser: tseslint.parser } });
const err = [{ messageId: 'sleep' }];

tester.run('no-test-sleep: no real-time sleep in a unit test (T-814 AC 1)', rule as never, {
  valid: [
    { code: 'await new Promise((r) => setImmediate(r));' },
    { code: 'vi.useFakeTimers(); await vi.advanceTimersByTimeAsync(50);' },
    // A timer under test is not a sleep.
    { code: 'const t = setTimeout(() => fired.push(1), 10); clearTimeout(t);' },
    { code: 'new Promise((r) => { emitter.once("ready", r); });' },
    { code: 'import { setImmediate } from "node:timers/promises";' },
    // A member setTimeout of some other object is not the global timer.
    { code: 'new Promise((r) => { clock.setTimeout(r, 10); });' },
    { code: 'import * as tp from "node:timers/promises"; await tp.setImmediate();' },
    { code: 'new Promise((_, reject) => globalThis.setTimeout(() => reject(new Error("t")), 5));' },
  ],
  invalid: [
    // T-814 part 2: the member forms of the global timer.
    { code: 'await new Promise((r) => globalThis.setTimeout(r, 30));', errors: err },
    { code: 'await new Promise((r) => { global.setTimeout(() => r(1), 5); });', errors: err },
    { code: 'await new Promise((r) => window.setTimeout(r, 30));', errors: err },
    {
      code: 'import timers from "node:timers"; await new Promise((r) => timers.setTimeout(r, 1));',
      errors: err,
    },
    { code: 'import * as tp from "node:timers/promises"; await tp.setTimeout(10);', errors: err },
    { code: 'import tp from "timers/promises"; await tp.setTimeout(10);', errors: err },
    { code: 'await new Promise((r) => setTimeout(r, 30));', errors: err },
    {
      code: 'const sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms));',
      errors: err,
    },
    { code: 'new Promise((r) => { setTimeout(r, ms); });', errors: err },
    { code: 'new Promise((r) => setTimeout(() => r("late"), 1000));', errors: err },
    { code: 'new Promise((r) => { setTimeout(() => { r("late"); }, 1000); });', errors: err },
    { code: 'new Promise(function (done) { setTimeout(done, 5); });', errors: err },
    { code: 'import { setTimeout } from "node:timers/promises";', errors: err },
    { code: 'import { setTimeout as wait } from "timers/promises";', errors: err },
  ],
});
