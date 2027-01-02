/** T-887: what comes first, and that every train is stacked, in whole queue runs. */
import { describe, expect, it } from 'vitest';
import {
  change,
  git,
  landed,
  next,
  passChecks,
  put,
  save,
  stack,
  starts,
  train,
} from './stack-rig.ts';

/** Opens an approved pull request that adds one file and conflicts with nothing. */
const open = (number: number, path: string, first = false): void => {
  git('checkout', '-qB', `pr${number}`, 'origin/main');
  put(path, `${number}\n`);
  const head = save();
  git('push', '-q', 'origin', `pr${number}`);
  git('checkout', '-q', 'main');
  const comments = [`Watchdog Opus review: APPROVED at ${head}\n\nTest changes: approved`];
  change((s) => s.pulls.push({ number, open: true, comments, first }));
  passChecks(number);
};

describe('the queue (T-887)', { timeout: 120_000 }, () => {
  it('stacks a train on which nothing conflicts as well, because a budget can still break', () => {
    for (const n of [2, 4, 6]) open(n, `apps/web/n${n}.ts`);
    next();
    expect(landed()).toEqual(['landed #2']);
    expect(starts('merge-train.yml')).toBe(1);
    expect(train()).toBe('');
    expect(stack()).toContain('train: #4, #6');
  });

  it('lands one that goes first before the others, also while a train is tested', () => {
    for (const n of [2, 4, 6]) open(n, `apps/web/n${n}.ts`);
    next();
    stack();
    expect(train()).not.toBe('');
    open(8, 'packages/db/src/first.ts', true);
    expect(next()).toContain('#8 landed');
    expect(landed()).toEqual(['landed #2', 'landed #8']);
  });
});
