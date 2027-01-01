import { describe, expect, it } from 'vitest';
import {
  INTRO_KINDS,
  INTRO_TARGET_SECONDS,
  SPEAKING_WPM,
  checkIntro,
  editTextIsClean,
  spokenSeconds,
  withinTarget,
  type IntroContext,
  type IntroKind,
} from './intro.js';

const F1 = '10000000-0000-4000-8000-000000000001';
const F2 = '10000000-0000-4000-8000-000000000002';
const ITEM = '20000000-0000-4000-8000-000000000001';
const ctx = (over: Partial<IntroContext> = {}): IntroContext => ({
  facts: [
    { id: F1, itemId: ITEM, text: 'Built the checkout service in Go and cut latency by 40%.' },
    { id: F2, itemId: ITEM, text: 'Led a team of four engineers at Acme.' },
  ],
  ownWords: ['I took two years out to care for my father.'],
  postingTerms: [],
  bannedPhrases: [],
  ...over,
});
const words = (n: number): string => Array.from({ length: n }, () => 'word').join(' ');

describe("T-846 AC 1: every claim has a fact id or is the person's own words, marked as such", () => {
  it('keeps a supported claim and drops uncited, unknown-fact and unsupported-number claims', () => {
    const r = checkIntro(
      {
        kind: 'intro_30',
        pieces: [
          { text: 'I built the checkout service in Go.', factIds: [F1] },
          { text: 'I am a world-class leader.', factIds: [] },
          { text: 'I ran a team of nine.', factIds: [F2] },
          { text: 'I wrote it.', factIds: ['10000000-0000-4000-8000-0000000000ff'] },
        ],
      },
      ctx(),
    );
    expect(r.pieces.map((p) => p.text)).toEqual(['I built the checkout service in Go.']);
    expect(r.issues.length).toBeGreaterThanOrEqual(3);
  });

  it("keeps the person's own words only when they are what the person typed, and marks them", () => {
    const ok = checkIntro(
      {
        kind: 'gap',
        pieces: [{ text: 'I took two years out to care for my father.', factIds: [], own: true }],
      },
      ctx(),
    );
    expect(ok.pieces).toEqual([
      { text: 'I took two years out to care for my father.', factIds: [], own: true },
    ]);
    const forged = checkIntro(
      {
        kind: 'gap',
        pieces: [{ text: 'I was burned out and needed a rest.', factIds: [], own: true }],
      },
      ctx(),
    );
    expect(forged.pieces).toEqual([]);
  });

  it('refuses a fragment of what was typed, which can say the opposite (W2 on #1012)', () => {
    const typed = ['I was not fired, I left to care for my dad', 'I never managed a team'];
    for (const text of ['fired', 'managed a team', 'ire', 'I was not fired', 'never managed'])
      expect(
        checkIntro(
          { kind: 'gap', pieces: [{ text, factIds: [], own: true }] },
          ctx({ ownWords: typed }),
        ).pieces,
        text,
      ).toEqual([]);
    const whole = checkIntro(
      {
        kind: 'gap',
        pieces: [
          { text: 'I was not fired, I left to care for my dad', factIds: [], own: true },
          { text: 'I never managed a team', factIds: [], own: true },
        ],
      },
      ctx({ ownWords: typed }),
    );
    expect(whole.pieces).toHaveLength(2);
  });

  it('accepts one whole sentence of a longer box, and ignores case and spacing', () => {
    const r = checkIntro(
      {
        kind: 'gap',
        pieces: [{ text: 'i  left to care for my dad.', factIds: [], own: true }],
      },
      ctx({ ownWords: ['I left in May. I left to care for my dad. I came back in June.'] }),
    );
    expect(r.pieces).toHaveLength(1);
  });
});

describe('T-846 AC 2: spoken length is within 15% of the target at a normal pace', () => {
  it('counts seconds at 150 words a minute', () => {
    expect(SPEAKING_WPM).toBe(150);
    expect(spokenSeconds(words(75))).toBe(30);
    expect(spokenSeconds('')).toBe(0);
  });

  it.each(INTRO_KINDS)(
    'table: %s accepts the target and the edges, refuses beyond',
    (kind: IntroKind) => {
      const t = INTRO_TARGET_SECONDS[kind];
      expect(withinTarget(t, kind)).toBe(true);
      expect(withinTarget(Math.ceil(t * 0.85), kind)).toBe(true);
      expect(withinTarget(Math.floor(t * 1.15), kind)).toBe(true);
      expect(withinTarget(Math.ceil(t * 0.85) - 1, kind)).toBe(false);
      expect(withinTarget(Math.floor(t * 1.15) + 1, kind)).toBe(false);
    },
  );

  it('reports the length of the kept text', () => {
    const text = `I built the checkout service in Go ${words(70)}`;
    const r = checkIntro({ kind: 'intro_30', pieces: [{ text, factIds: [F1] }] }, ctx());
    expect(r.seconds).toBeGreaterThan(0);
    expect(typeof r.lengthOk).toBe('boolean');
    const short = checkIntro(
      {
        kind: 'intro_30',
        pieces: [{ text: 'I built the checkout service in Go.', factIds: [F1] }],
      },
      ctx(),
    );
    expect(short.lengthOk).toBe(false);
  });
});

describe('T-846 AC 3: a gap or a dismissal is never explained by a reason the person did not give', () => {
  const reasons = [
    'I left because of a layoff.',
    'I was let go after the reorganisation.',
    'I took time off for health reasons.',
    'I moved for family and stepped away.',
    'There was a conflict with my manager.',
    'I was fired from Acme.',
  ];
  it.each(reasons)('drops a reason the system wrote: %s', (text) => {
    for (const kind of ['why_leaving', 'gap', 'career_change'] as const) {
      const r = checkIntro({ kind, pieces: [{ text, factIds: [F2] }] }, ctx());
      expect(r.pieces, `${kind}: ${text}`).toEqual([]);
      expect(r.lengthOk).toBe(false);
    }
  });

  it('with no words from the person, a gap answer is empty and asks for them', () => {
    const r = checkIntro({ kind: 'gap', pieces: [] }, ctx({ ownWords: [] }));
    expect(r.pieces).toEqual([]);
    expect(r.issues.map((i) => i.code)).toContain('empty');
  });

  it('the same words from the person are kept, marked as theirs', () => {
    const r = checkIntro(
      {
        kind: 'why_leaving',
        pieces: [{ text: 'I took two years out to care for my father.', factIds: [], own: true }],
      },
      ctx(),
    );
    expect(r.pieces[0]?.own).toBe(true);
  });
});

describe('editTextIsClean (T-846, W3)', () => {
  it('accepts plain text, also over the screen limit, sentence by sentence', () => {
    expect(editTextIsClean('I build payments systems. I like small teams.')).toBe(true);
    expect(editTextIsClean('I build systems. '.repeat(400))).toBe(true);
  });
  it('refuses text the screen would cut, in any sentence, and an empty edit', () => {
    expect(editTextIsClean('I build systems. I left because of my depression.')).toBe(false);
    expect(editTextIsClean('Call me on 555 123 4567.')).toBe(false);
    expect(editTextIsClean('   ')).toBe(false);
    expect(editTextIsClean('x'.repeat(2_500))).toBe(false);
  });
});
