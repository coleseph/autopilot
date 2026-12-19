/**
 * draftOutreach golden set (T-604), checked without a model: 20 distinct cases over five personas and
 * the four recipient buckets; every input parses against the route; every ideal output parses against
 * the output schema, has exactly one greeting token, stays within 120 words, cites only supplied
 * facts, and carries no address, link or recipient name; the files on disk are current. The ideal
 * outputs also pass the outreach checks in packages/agents (outreach/__tests__/golden.test.ts).
 */
import { DraftOutreachOutput, draftOutreach } from '@autopilot/llm-gateway';
import { describe, expect, it } from 'vitest';
import { PERSONA_KEYS } from './answer-free-text.js';
import { ASK_SENTENCE, DEFAULT_ASK, goldenCases, wordCount } from './draft-outreach.js';
import { staleDraftOutreachFiles } from './write-draft-outreach.js';

const cases = goldenCases();

describe('draftOutreach golden set', () => {
  it('has 20 distinct cases covering every persona and every recipient bucket', () => {
    expect(cases).toHaveLength(20);
    expect(new Set(cases.map((c) => c.id)).size).toBe(20);
    for (const p of PERSONA_KEYS) expect(cases.filter((c) => c.persona === p)).toHaveLength(4);
    expect(new Set(cases.map((c) => c.input.recipient.bucket)).size).toBe(4);
  });

  it.each(cases.map((c) => [c.id, c] as const))(
    '%s: input and ideal output are valid',
    (_id, c) => {
      expect(() => draftOutreach.input.parse(c.input)).not.toThrow();
      const out = DraftOutreachOutput.parse(c.expected);
      const body = out.body;
      expect(body.split('{{first_name}}').length - 1).toBe(1);
      expect(body.startsWith('Hi {{first_name}},')).toBe(true);
      expect(wordCount(body.replace('{{first_name}}', ''))).toBeLessThanOrEqual(120);
      expect(body).toContain(ASK_SENTENCE[DEFAULT_ASK[c.input.recipient.bucket]]);
      expect(c.input.ask).toBe(DEFAULT_ASK[c.input.recipient.bucket]);
      const supplied = new Set(c.input.facts.map((f) => f.id));
      for (const id of out.factIds) expect(supplied.has(id)).toBe(true);
      expect(`${out.subject}\n${body}`).not.toMatch(/@|https?:|www\./);
      // The model never sees the recipient's name or address.
      expect(Object.keys(c.input.recipient).sort()).toEqual(['bucket', 'roleTitle']);
    },
  );

  it('the files on disk are current', () => {
    expect(staleDraftOutreachFiles()).toEqual([]);
  });
});
