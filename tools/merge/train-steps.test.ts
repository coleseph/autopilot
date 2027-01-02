/** T-809: how the merge train moves on, and how its branch is read. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  carMessage,
  combine,
  foundWrong,
  nextStep,
  readCars,
  type Train,
  type TestResult,
} from './train.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

describe('nextStep', () => {
  const train: Train = {
    head: 'head',
    base: 'main',
    cars: [
      { number: 2, sha: A },
      { number: 4, sha: B },
      { number: 6, sha: C },
    ],
  };
  const ready = new Map([
    [2, A],
    [4, B],
    [6, C],
  ]);
  const step = (r: TestResult, t = train, m = 'main', q = ready): string =>
    nextStep(t, m, q, () => r).do;

  it('lands only what passed together on the main it was tested on', () => {
    expect(step('success')).toBe('land');
    expect(step('pending')).toBe('wait');
    expect(step('cancelled')).toBe('drop');
    expect(step('success', train, 'moved')).toBe('drop');
    expect(step('success', { ...train, cars: [] })).toBe('drop');
    expect(step('success', { ...train, stray: 'x' })).toBe('drop');
  });
  it('drops the train when a pull request on it was pushed to, unlabelled or lost its approval', () => {
    const { do: did } = nextStep(
      train,
      'main',
      new Map([
        [2, A],
        [4, C],
        [6, C],
      ]),
      () => 'success',
    );
    expect(did).toBe('drop');
    expect(
      step(
        'success',
        train,
        'main',
        new Map([
          [2, A],
          [4, B],
        ]),
      ),
    ).toBe('drop');
  });
  it('tries the first half after a failure, down to the one that fails alone', () => {
    expect(nextStep(train, 'main', ready, () => 'failure')).toEqual({
      do: 'halve',
      cars: train.cars.slice(0, 2),
    });
    const one = { ...train, cars: train.cars.slice(0, 1) };
    expect(nextStep(one, 'main', ready, () => 'failure')).toEqual({
      do: 'reject',
      car: { number: 2, sha: A },
    });
  });
});

describe('a job that only reads the code', () => {
  const job = (name: string, step: string, conclusion: string | null) => ({
    name,
    steps: [
      { name: 'Set up job', conclusion: 'success' },
      { name: step, conclusion },
    ],
  });
  it('is final when its own step failed, and not when a download or a test did', () => {
    expect(foundWrong([job('lint', 'Run pnpm lint', 'failure')])).toBe(true);
    expect(foundWrong([job('typecheck', 'Run pnpm typecheck', 'failure')])).toBe(true);
    expect(foundWrong([job('lint', 'Run ./.github/actions/setup', 'failure')])).toBe(false);
    expect(foundWrong([job('unit', 'Run pnpm test', 'failure')])).toBe(false);
    expect(foundWrong([job('lint', 'Run pnpm lint', null)])).toBe(false);
    expect(foundWrong([])).toBe(false);
  });
  it('has the names that ci gives its jobs', () => {
    const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    for (const name of ['typecheck', 'lint']) expect(ci).toContain(`\n  ${name}:\n`);
    expect(ci).toContain('pnpm typecheck\n');
  });
});

describe('the train branch', () => {
  it('reads back the cars it wrote, and no other commit', () => {
    const car = { number: 2, sha: A };
    expect(readCars([`${C} ${A}\t${carMessage(car)}`])).toEqual({ cars: [car] });
    const stray = `${C} ${B}\tfix`;
    expect(readCars([`${C} ${A}\t${carMessage(car)}`, stray])).toEqual({ cars: [], stray });
    // A merge of another commit than the one it names, and a commit that merges nothing.
    expect(readCars([`${C} ${B}\t${carMessage(car)}`]).cars).toEqual([]);
    expect(readCars([`${A}\t${carMessage(car)}`]).cars).toEqual([]);
  });
  it('passes only when every workflow passed', () => {
    expect(combine(['success', 'success'])).toBe('success');
    expect(combine(['success', 'pending'])).toBe('pending');
    expect(combine(['pending', 'failure'])).toBe('failure');
    expect(combine(['cancelled', 'success'])).toBe('cancelled');
  });
});
