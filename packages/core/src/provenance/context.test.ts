import { describe, expect, it } from 'vitest';
import { buildProvenanceContext, type ProvenanceInputs } from './context.js';
import { issueSpan } from './span.js';

const inputs: ProvenanceInputs = {
  facts: [
    { id: 'f1', itemId: 'r1', text: 'Built a Kafka pipeline', tools: ['Kafka'] },
    { id: 'f2', itemId: 'r1', text: 'Ran on-call for a payments API' },
  ],
  roles: [
    {
      id: 'r1',
      title: 'Engineer',
      employer: 'Acme',
      startDate: null,
      endDate: null,
      isCurrent: true,
    },
  ],
  skills: ['Go'],
  posting: { requirements: [{ kind: 'skill', text: 'Kafka' }] as never },
  voice: { styleFeatures: null, bannedPhrases: ['synergy'] },
};

describe('buildProvenanceContext', () => {
  it('offers every citable fact unless the caller narrows it', () => {
    expect(buildProvenanceContext(inputs).facts.map((f) => f.id)).toEqual(['f1', 'f2']);
    expect(
      buildProvenanceContext(inputs, { offered: new Set(['f2']) }).facts.map((f) => f.id),
    ).toEqual(['f2']);
  });
  it('merges the global banned list with the user’s and never allows first person on a resume', () => {
    const c = buildProvenanceContext(inputs);
    expect(c.bannedPhrases).toContain('synergy');
    expect(c.bannedPhrases.length).toBeGreaterThan(1);
    expect(c.voice?.avoidFirstPerson).toBe(true);
    expect(c.userSkills).toEqual(['Go']);
  });
});

describe('issueSpan', () => {
  const issue = (detail?: string, code: 'invented_number' | 'too_long' = 'invented_number') => ({
    code,
    severity: 'block' as const,
    path: 'p',
    ...(detail === undefined ? {} : { detail }),
  });
  it('points at the offending text, ignoring case', () => {
    expect(issueSpan('Cut cost by 90 percent', issue('90'))).toEqual({ start: 12, end: 14 });
    expect(issueSpan('Used KAFKA daily', issue('kafka'))).toEqual({ start: 5, end: 10 });
  });
  it('falls back to the whole claim', () => {
    expect(issueSpan('abc', issue())).toEqual({ start: 0, end: 3 });
    expect(issueSpan('abc', issue('zzz'))).toEqual({ start: 0, end: 3 });
    expect(issueSpan('abc', issue('400', 'too_long'))).toEqual({ start: 0, end: 3 });
  });
});
