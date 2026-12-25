/**
 * T-809 (F-36): a gate step must fail when its test fails. GitHub runs a `run:` step without a
 * `shell:` key as `bash -e {0}`, which has no pipefail, so `vitest ... | tee log` exits with
 * tee's 0 and a red suite reports green. Every step that pipes into tee must run with pipefail.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dir = fileURLToPath(new URL('../../.github/workflows/', import.meta.url));

interface Step {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

/** Splits a workflow into its steps: each `- ` item under a `steps:` key, up to the next item. */
export function stepsOf(file: string, text: string): Step[] {
  const lines = text.split('\n');
  const steps: Step[] = [];
  let itemIndent = -1;
  let inSteps = false;
  let start = -1;
  const close = (end: number): void => {
    if (start >= 0) steps.push({ file, line: start + 1, text: lines.slice(start, end).join('\n') });
    start = -1;
  };
  lines.forEach((l, i) => {
    if (/^\s*steps:\s*$/u.test(l)) {
      close(i);
      inSteps = true;
      itemIndent = -1;
      return;
    }
    if (!inSteps || l.trim() === '' || l.trimStart().startsWith('#')) return;
    const indent = l.length - l.trimStart().length;
    const item = /^\s*- /u.test(l);
    if (itemIndent < 0 && item) itemIndent = indent;
    if (item && indent === itemIndent) {
      close(i);
      start = i;
    } else if (indent < itemIndent || (indent === itemIndent && !item)) {
      close(i);
      inSteps = false;
    }
  });
  close(lines.length);
  return steps;
}

/** A step that pipes into tee but would not fail when the piped command fails. */
export function swallowsFailure(step: string): boolean {
  if (!/\|\s*tee\b/u.test(step)) return false;
  const pipefail =
    /^\s*shell:\s*bash\s*$/mu.test(step) ||
    /set -[a-z]*o pipefail|set -o pipefail/u.test(step) ||
    /PIPESTATUS/u.test(step);
  return !pipefail;
}

const workflows = readdirSync(dir).filter((f) => /\.ya?ml$/u.test(f));

describe('piped test commands keep their exit status (T-809)', () => {
  it('no workflow step pipes into tee without pipefail', () => {
    const bad = workflows.flatMap((f) =>
      stepsOf(f, readFileSync(`${dir}${f}`, 'utf8'))
        .filter((s) => swallowsFailure(s.text))
        .map((s) => `${s.file}:${s.line}`),
    );
    expect(bad).toEqual([]);
  });

  it('flags the unsafe form and accepts each safe one', () => {
    const run =
      '      - name: t\n        run: |\n          pnpm test 2>&1 | tee log || status=$?\n';
    expect(swallowsFailure(run)).toBe(true);
    expect(swallowsFailure(`${run}        shell: bash\n`)).toBe(false);
    expect(swallowsFailure(run.replace('pnpm', 'set -o pipefail\n          pnpm'))).toBe(false);
    expect(swallowsFailure('        run: pnpm test\n')).toBe(false);
  });

  it('finds every step of a workflow, the shell key included', () => {
    const wf = [
      'jobs:',
      '  a:',
      '    steps:',
      '      - uses: x',
      '      # a comment between steps',
      '      - name: t',
      '        run: |',
      '          a | tee b',
      '        shell: bash',
      '  b:',
      '    steps:',
      '      - run: c | tee d',
      '',
    ].join('\n');
    const steps = stepsOf('w.yml', wf);
    expect(steps.map((s) => s.line)).toEqual([4, 6, 12]);
    expect(steps.map((s) => swallowsFailure(s.text))).toEqual([false, false, true]);
  });
});
