/**
 * T-713 section 7: the requirements golden set may only contain requirement texts that are verbatim
 * substrings of the posting (no invented requirements), covers every seniority level, and the
 * generated files are what the generator would write today.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ExtractRequirementsOutput } from '@autopilot/llm-gateway';
import { loadCases } from './dataset.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const cases = loadCases(`${ROOT}fixtures/evals/extractRequirements/golden.jsonl`);

describe('extractRequirements golden set', () => {
  it('has at least 150 postings with unique descriptions', () => {
    expect(cases.length).toBeGreaterThanOrEqual(150);
    const d = new Set(cases.map((c) => (c.input as { description: string }).description));
    expect(d.size).toBe(cases.length);
  });

  it('labels only verbatim substrings of the posting', () => {
    for (const c of cases) {
      const description = (c.input as { description: string }).description;
      const expected = ExtractRequirementsOutput.parse(c.expected);
      for (const r of expected.requirements) {
        expect(description.includes(r.text), `${c.id}: "${r.text}" is not in the posting`).toBe(
          true,
        );
      }
    }
  });

  it('covers every seniority level and both required and optional requirements', () => {
    const levels = new Set<string | null>(
      cases.map((c) => ExtractRequirementsOutput.parse(c.expected).seniority),
    );
    for (const l of [
      null,
      'intern',
      'junior',
      'senior',
      'staff',
      'principal',
      'manager',
      'director',
    ])
      expect(levels.has(l), String(l)).toBe(true);
    const all = cases.flatMap((c) => ExtractRequirementsOutput.parse(c.expected).requirements);
    expect(all.some((r) => !r.required)).toBe(true);
    expect(all.some((r) => r.years !== null)).toBe(true);
  });

  it('matches what the generator writes (python3 -I tools/evals/gen_requirements.py --check)', () => {
    expect(() =>
      execFileSync('python3', ['-I', `${ROOT}tools/evals/gen_requirements.py`, '--check'], {
        stdio: 'pipe',
      }),
    ).not.toThrow();
  });
});
