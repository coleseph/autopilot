import { describe, expect, it } from 'vitest';
import { report, runAdversarial, runEval } from './start-read.eval.js';

/**
 * T-866 section 4, for the rules alone. The model half of AC 1 and AC 5 needs a recording from the
 * AWS eval task (part 2); until then these are the numbers. The held-out file is only counted:
 * nothing here prints or asserts on one of its messages.
 */
const run = runEval();
const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

describe('T-866 AC 1, 3: the rules alone on the labelled messages', () => {
  it('reports the numbers of both sets', () => {
    const out: string[] = [];
    for (const [name, tally] of [
      ['tuned', run.tuned],
      ['held-out', run.heldOut],
    ] as const) {
      const r = report(tally);
      out.push(
        `${name} (n=${r.messages}): right ${pct(r.right)}, found ${pct(r.found)} ` +
          `(as fact ${pct(r.foundAsFact)}), eligibility reversed ${r.reversed}, ` +
          `asked instead ${pct(r.askedInstead)}, no model ${pct(r.noModel)}`,
      );
    }
    for (const [kind, tally] of run.heldPerKind) {
      const r = report(tally);
      out.push(
        `  held-out ${kind} (n=${r.messages}): right ${pct(r.right)}, found ${pct(r.found)}`,
      );
    }
    process.stderr.write(`${out.join('\n')}\n`);
    expect(report(run.tuned).messages).toBeGreaterThanOrEqual(300);
    expect(report(run.heldOut).messages).toBeGreaterThanOrEqual(100);
  });

  it('AC 1: at least 95% of the facts are right (93% held-out) and 80% are found without a model', () => {
    const tuned = report(run.tuned);
    const held = report(run.heldOut);
    expect(
      tuned.right,
      `tuned misses: ${run.tuned.misses.slice(0, 20).join(' | ')}`,
    ).toBeGreaterThanOrEqual(0.95);
    expect(held.right).toBeGreaterThanOrEqual(0.93);
    expect(tuned.found).toBeGreaterThanOrEqual(0.8);
    expect(held.found).toBeGreaterThanOrEqual(0.8);
  });

  it('a yes read as a no, or a no as a yes, for sponsorship, US person or clearance never happens', () => {
    expect(run.tuned.reversed).toBe(0);
    expect(run.heldOut.reversed).toBe(0);
  });

  it('asking is not a way to pass: at most 12% of the messages with a title end in a choice', () => {
    expect(report(run.tuned).askedInstead).toBeLessThanOrEqual(0.12);
    expect(report(run.heldOut).askedInstead).toBeLessThanOrEqual(0.12);
  });

  it('AC 3: at least half of the messages need no model call (an upper bound on the calls)', () => {
    expect(report(run.tuned).noModel).toBeGreaterThanOrEqual(0.5);
    expect(report(run.heldOut).noModel).toBeGreaterThanOrEqual(0.5);
  });

  it('a message with two places of one name is answered with a choice, never a guess', () => {
    expect(run.tuned.askLabels).toBeGreaterThan(0);
    expect(run.tuned.askFound).toBe(run.tuned.askLabels);
  });
});

describe('T-866 AC 3: hand-written eligibility sentences', () => {
  it('gives no fact where the person said none, and no wrong one', () => {
    const r = runAdversarial();
    expect(r.rows).toBeGreaterThanOrEqual(30);
    expect(r.wrong).toEqual([]);
  });

  it('gives no pay for sales and money sentences, and keeps the plain ones', () => {
    const r = runAdversarial('pay');
    expect(r.rows).toBeGreaterThanOrEqual(25);
    expect(r.wrong).toEqual([]);
  });
});
