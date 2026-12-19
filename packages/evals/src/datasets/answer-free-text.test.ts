/**
 * answerFreeText golden set (T-404 carry-over), checked without a model:
 * - every ideal output passes `checkComposedAnswer` with nothing dropped and a cited fact;
 * - a planted fabricated claim is dropped in all 40 cases and the honest sentences survive;
 * - inputs and outputs parse against the route's schemas; the files on disk are not stale.
 */
import { checkComposedAnswer, type ComposedSentence } from '@autopilot/core';
import { answerFreeText, AnswerFreeTextOutput } from '@autopilot/llm-gateway';
import { describe, expect, it } from 'vitest';
import { BANNED, goldenCases, INTENTS, PERSONA_KEYS } from './answer-free-text.js';
import { staleAnswerFreeTextFiles } from './write-answer-free-text.js';

const cases = goldenCases();

const ctxOf = (c: (typeof cases)[number]) => ({
  facts: c.facts,
  posting: c.posting,
  bannedPhrases: BANNED,
  limit: c.input.limit,
});

describe('answerFreeText golden set', () => {
  it('has 40 distinct cases covering every persona and both intents', () => {
    expect(cases).toHaveLength(40);
    expect(new Set(cases.map((c) => c.id)).size).toBe(40);
    for (const p of PERSONA_KEYS)
      for (const i of INTENTS)
        expect(cases.filter((c) => c.persona === p && c.intent === i)).toHaveLength(4);
  });

  it.each(cases.map((c) => [c.id, c] as const))(
    '%s: ideal output passes the validator and cites facts',
    (_id, c) => {
      const r = checkComposedAnswer(c.expected.sentences, false, ctxOf(c));
      expect(r.issues, JSON.stringify(r.issues)).toEqual([]);
      expect(r.dropped).toEqual([]);
      expect(r.ok).toBe(true);
      expect(r.sentences).toHaveLength(c.expected.sentences.length);
      expect(r.factIds.length).toBeGreaterThan(0);
      expect(r.text.length).toBeLessThanOrEqual(c.input.limit.maxChars);
      // Schema checks: the route input and the output both parse.
      expect(() => answerFreeText.input.parse(c.input)).not.toThrow();
      expect(() => AnswerFreeTextOutput.parse(c.expected)).not.toThrow();
    },
  );

  it.each(cases.map((c) => [c.id, c] as const))(
    '%s: a fabricated claim is dropped, honest sentences stay',
    (_id, c) => {
      const lead = c.expected.sentences[0] as ComposedSentence;
      const planted: ComposedSentence[] = [
        {
          text: 'I led a team of 12 engineers at Globex.',
          kind: 'experience',
          factIds: lead.factIds,
        },
        ...c.expected.sentences,
      ];
      const r = checkComposedAnswer(planted, false, ctxOf(c));
      expect(r.dropped).toContain('sentences[0]');
      expect(r.text).not.toMatch(/Globex|team of 12/);
      expect(r.sentences).toHaveLength(c.expected.sentences.length);
    },
  );

  it('most why-this-role cases carry a context sentence', () => {
    const withCtx = cases.filter(
      (c) => c.intent === 'why_this_role' && c.expected.sentences.some((s) => s.kind === 'context'),
    );
    expect(withCtx.length).toBeGreaterThanOrEqual(10);
  });

  it('a context sentence that cites a fact is rejected', () => {
    const c = cases.find((x) => x.expected.sentences.some((s) => s.kind === 'context'));
    if (c === undefined) throw new Error('no case');
    const lead = c.expected.sentences[0] as ComposedSentence;
    const r = checkComposedAnswer(
      [
        lead,
        {
          text: `This is the ${c.posting.title} role at ${c.posting.company}.`,
          kind: 'context',
          factIds: lead.factIds,
        },
      ],
      false,
      ctxOf(c),
    );
    expect(r.dropped).toContain('sentences[1]');
  });

  it('files on disk are current', () => {
    expect(staleAnswerFreeTextFiles()).toEqual([]);
  });
});
