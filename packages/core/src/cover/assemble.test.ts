import { describe, expect, it } from 'vitest';
import type { ComposedSentence } from '../answers/compose-check.js';
import type { CitableFact } from '../provenance/types.js';
import { assembleCoverLetter, renderCoverLetter, type CoverContext } from './assemble.js';

const FACTS: CitableFact[] = [
  {
    id: 'f1',
    itemId: 'r1',
    text: 'Reduced p95 latency by 40% by moving hot reads to a Redis cache',
    tools: ['Redis'],
  },
  { id: 'f2', itemId: 'r2', text: 'Built a billing pipeline on Kafka consumers', tools: ['Kafka'] },
];
const ctx = (over: Partial<CoverContext> = {}): CoverContext => ({
  facts: FACTS,
  posting: {
    company: 'Globex',
    title: 'Backend Engineer',
    summary: 'Globex builds payments infrastructure for 12000 merchants.',
    terms: [],
  },
  bannedPhrases: ['passionate'],
  signoffName: 'Sam Rivera',
  ...over,
});
const s = (
  text: string,
  kind: 'experience' | 'context',
  factIds: string[] = [],
): ComposedSentence => ({
  text,
  kind,
  factIds,
});
const GOOD = {
  paragraphs: [
    {
      sentences: [
        s('Globex builds payments infrastructure for 12000 merchants.', 'context'),
        s('I reduced p95 latency by 40% by moving hot reads to a Redis cache.', 'experience', [
          'f1',
        ]),
      ],
    },
    { sentences: [s('I built a billing pipeline on Kafka consumers.', 'experience', ['f2'])] },
  ],
  declined: null,
} as const;

describe('assembleCoverLetter', () => {
  it('assembles fixed greeting and sign-off around supported paragraphs', () => {
    const r = assembleCoverLetter(GOOD, ctx());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.letter.greeting).toBe('Dear Hiring Team,');
    expect(r.letter.closing).toBe('Sincerely,\nSam Rivera');
    expect(r.letter.paragraphs).toHaveLength(2);
    expect([...r.factIds].sort()).toEqual(['f1', 'f2']);
    expect(renderCoverLetter(r.letter)).toContain('Redis');
  });

  it('rejects unsupported claims: invented number, scope word, past work at the company', () => {
    const r = assembleCoverLetter(
      {
        paragraphs: [
          {
            sentences: [
              s('I reduced p95 latency by 90% with a Redis cache.', 'experience', ['f1']),
              s('I led the Kafka billing work.', 'experience', ['f2']),
              s('I worked at Globex on payments.', 'experience', ['f2']),
              s('I built a billing pipeline on Kafka consumers.', 'experience', ['f2']),
            ],
          },
        ],
        declined: null,
      },
      ctx(),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.letter.paragraphs).toEqual(['I built a billing pipeline on Kafka consumers.']);
    expect(r.dropped).toHaveLength(3);
  });

  it('a paragraph with nothing supported disappears', () => {
    const r = assembleCoverLetter(
      {
        paragraphs: [
          { sentences: [s('I led a team of ten.', 'experience', ['f1'])] },
          {
            sentences: [s('I built a billing pipeline on Kafka consumers.', 'experience', ['f2'])],
          },
        ],
        declined: null,
      },
      ctx(),
    );
    expect(r.ok && r.letter.paragraphs).toHaveLength(1);
  });

  it('fails when nothing is supported, when declined, and on banned phrases', () => {
    const none = assembleCoverLetter(
      {
        paragraphs: [{ sentences: [s('I led a team of ten.', 'experience', ['f1'])] }],
        declined: null,
      },
      ctx(),
    );
    expect(none).toMatchObject({ ok: false, failure: 'no_experience' });
    const declined = assembleCoverLetter(
      {
        paragraphs: [{ sentences: [s('Not enough.', 'context')] }],
        declined: 'insufficient_facts',
      },
      ctx(),
    );
    expect(declined).toMatchObject({ ok: false, failure: 'declined' });
    const banned = assembleCoverLetter(
      {
        paragraphs: [
          { sentences: [s('I am passionate about Redis cache work.', 'experience', ['f1'])] },
        ],
        declined: null,
      },
      ctx(),
    );
    expect(banned.ok).toBe(false);
  });

  it('signs off without a name when none is known', () => {
    const r = assembleCoverLetter(GOOD, ctx({ signoffName: null }));
    expect(r.ok && r.letter.closing).toBe('Sincerely,');
  });

  it('trims whole sentences to the word limit', () => {
    const long = Array.from({ length: 40 }, () =>
      s('I built a billing pipeline on Kafka consumers for the finance team.', 'experience', [
        'f2',
      ]),
    );
    const r = assembleCoverLetter(
      {
        paragraphs: [
          { sentences: long.slice(0, 6) },
          { sentences: long.slice(6, 12) },
          { sentences: long.slice(12, 18) },
          { sentences: long.slice(18, 24) },
        ],
        declined: null,
      },
      ctx(),
    );
    if (r.ok) expect(renderCoverLetter(r.letter).split(/\s+/u).length).toBeLessThanOrEqual(345);
  });
});
