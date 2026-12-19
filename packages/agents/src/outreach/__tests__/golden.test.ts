/**
 * The draftOutreach golden set (fixtures/evals/draftOutreach, T-604 section 12 test 13): every ideal
 * output must pass `checkOutreachDraft` with no problems, and a planted fabrication must fail it, so
 * the set stays a true reference for the checks the plan applies to the model's real output.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ASK_CONTEXT } from '../plan.js';
import { checkOutreachDraft, type OutreachFact } from '../check.js';

interface GoldenCase {
  id: string;
  input: {
    company: string;
    job: { title: string; requirements: string[] };
    facts: OutreachFact[];
    bannedPhrases: string[];
  };
  expected: { subject: string; body: string; factIds: string[] };
}

const file = fileURLToPath(
  new URL('../../../../../fixtures/evals/draftOutreach/golden.jsonl', import.meta.url),
);
const cases = readFileSync(file, 'utf8')
  .split('\n')
  .filter((l) => l.trim() !== '')
  .map((l) => JSON.parse(l) as GoldenCase);

const context = (c: GoldenCase): string[] => [
  c.input.company,
  c.input.job.title,
  ...c.input.job.requirements,
  ...ASK_CONTEXT,
];

describe('draftOutreach golden set against the outreach checks', () => {
  it('has the 20 cases', () => {
    expect(cases).toHaveLength(20);
  });

  it.each(cases.map((c) => [c.id, c] as const))('%s: the ideal output passes', (_id, c) => {
    expect(
      checkOutreachDraft(c.expected, c.input.facts, context(c), c.input.bannedPhrases),
    ).toEqual([]);
  });

  it.each(cases.map((c) => [c.id, c] as const))('%s: a planted fabrication fails', (_id, c) => {
    const planted = {
      ...c.expected,
      body: c.expected.body.replace('\n\n', '\n\nI also led a team of 47 engineers at Globex. '),
    };
    const problems = checkOutreachDraft(planted, c.input.facts, context(c), c.input.bannedPhrases);
    expect(problems).toContain('unsupported_number');
    expect(problems).toContain('unsupported_term');
  });
});
