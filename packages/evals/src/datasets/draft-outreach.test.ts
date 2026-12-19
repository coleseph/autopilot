/**
 * draftOutreach golden set (T-604 §12 test 13), checked without a model:
 * - every ideal note passes `checkOutreachDraft` with the context the plan passes;
 * - planted fabrications, links, addresses and extra tokens are refused in every case;
 * - inputs and outputs parse against the route's schemas; the files on disk are not stale.
 */
import { checkOutreachDraft, DEFAULT_ASK } from '@autopilot/agents';
import { draftOutreach, DraftOutreachOutput } from '@autopilot/llm-gateway';
import { describe, expect, it } from 'vitest';
import { checkFactIds } from '../graders/provenance.js';
import { Manifest } from '../manifest.js';
import {
  ASK_OF,
  BUCKETS,
  goldenCases,
  MAX_WORDS,
  PERSONA_KEYS,
  wordCount,
  type OutreachCase,
} from './draft-outreach.js';
import { draftOutreachFiles, staleDraftOutreachFiles } from './write-draft-outreach.js';

const cases = goldenCases();
const check = (c: OutreachCase, body: string, factIds = c.expected.factIds) =>
  checkOutreachDraft(
    { subject: c.expected.subject, body, factIds },
    c.input.facts,
    c.context,
    c.input.bannedPhrases,
  );

describe('draftOutreach golden set', () => {
  it('has 20 distinct cases covering every persona and bucket', () => {
    expect(cases).toHaveLength(20);
    expect(new Set(cases.map((c) => c.id)).size).toBe(20);
    for (const p of PERSONA_KEYS)
      for (const b of BUCKETS)
        expect(cases.filter((c) => c.persona === p && c.bucket === b)).toHaveLength(1);
  });

  it('uses the plan’s default ask for each bucket', () => {
    expect(ASK_OF).toEqual(DEFAULT_ASK);
  });

  it.each(cases.map((c) => [c.id, c] as const))(
    '%s: the ideal note passes the checker, cites supplied facts, fits the limits',
    (_id, c) => {
      expect(check(c, c.expected.body)).toEqual([]);
      expect(checkFactIds(c.expected, c.input.facts)).toEqual([]);
      expect(wordCount(c.expected.body)).toBeLessThanOrEqual(MAX_WORDS);
      expect(c.expected.body.match(/\{\{first_name\}\}/g)).toHaveLength(1);
      expect(() => draftOutreach.input.parse(c.input)).not.toThrow();
      expect(() => DraftOutreachOutput.parse(c.expected)).not.toThrow();
      // The model never sees a recipient name or address.
      expect(JSON.stringify(c.input)).not.toMatch(/@|https?:/);
    },
  );

  it.each(cases.map((c) => [c.id, c] as const))(
    '%s: invented claims, links, addresses and extra tokens are refused',
    (_id, c) => {
      const add = (s: string) => c.expected.body.replace('Thank you', `${s} Thank you`);
      expect(check(c, add('I led a team of 37 engineers.'))).toContain('unsupported_number');
      expect(check(c, add('I also worked at Globex.'))).toContain('unsupported_term');
      expect(check(c, add('See https://example.com/me.'))).toContain('address_or_link');
      expect(check(c, add('Write to me at me@example.com.'))).toContain('address_or_link');
      expect(check(c, add('Regards, {{sender_name}}.'))).toContain('stray_token');
      expect(check(c, c.expected.body, ['0190f000-0000-7000-8000-00000000dead'])).toContain(
        'unknown_fact',
      );
    },
  );

  it('the manifest parses and gates the rubric at 0.8 and the hard graders at 1', () => {
    const raw = [...draftOutreachFiles()].find(([p]) => p.endsWith('eval.draft.json'))?.[1];
    const m = Manifest.parse(JSON.parse(raw ?? '{}'));
    expect(m.route).toBe('draftOutreach');
    expect(m.graders.find((g) => g.id === 'rubric')?.gate.min).toBe(0.8);
    for (const id of ['schema', 'provenance', 'banned'])
      expect(m.graders.find((g) => g.id === id)?.gate.min).toBe(1);
  });

  it('files on disk are current', () => {
    expect(staleDraftOutreachFiles()).toEqual([]);
  });
});
