import { describe, expect, it } from 'vitest';
import type { CitableFact, SourceRole } from '../provenance/types.js';
import { checkComposedAnswer, type ComposeCheckContext } from './compose-check.js';
import { decideAnswer, type DecideInput } from './decide.js';
import { deriveAnswer, skillSubject, type DeriveInput } from './derive.js';
import { fitToField } from './fit.js';
import { parseLengthLimit } from './length.js';
import type { FieldShape } from './types.js';

const field = (over: Partial<FieldShape> = {}): FieldShape => ({
  signature: 's',
  type: 'text',
  required: true,
  questionText: 'q',
  ...over,
});
const intent = (
  key: string,
  over: Partial<NonNullable<DecideInput['intent']>> = {},
): NonNullable<DecideInput['intent']> => ({
  key,
  rule: 'profile_overridable',
  risk: 'standard',
  sensitivity: 'S1',
  reuse: 'global',
  ...over,
});

describe('decideAnswer', () => {
  it('unknown question: needs-you when required, skipped when optional, never composed', () => {
    expect(decideAnswer({ field: field(), intent: null, resolver: {} })).toEqual({
      kind: 'needs_you',
      reason: 'unknown_question',
    });
    expect(decideAnswer({ field: field({ required: false }), intent: null, resolver: {} })).toEqual(
      { kind: 'skip_optional' },
    );
  });

  it('per-company intents always go to the user, even with a stored answer', () => {
    const d = decideAnswer({
      field: field(),
      intent: intent('referral_name', { reuse: 'per_company' }),
      resolver: { userAnswer: { ref: 'answers:1', confirmedAt: null, source: 'user' } },
    });
    expect(d).toEqual({ kind: 'needs_you', reason: 'per_company' });
  });

  it('a stored answer wins over composition', () => {
    const d = decideAnswer({
      field: field({ type: 'long_text' }),
      intent: intent('why_this_role'),
      resolver: { userAnswer: { ref: 'answers:9', confirmedAt: null, source: 'user' } },
    });
    expect(d).toEqual({ kind: 'stored', resolution: { kind: 'user_answer', ref: 'answers:9' } });
  });

  it('a stored value that does not fit the field is option_unmapped', () => {
    const d = decideAnswer({
      field: field(),
      intent: intent('notice_period'),
      resolver: { userAnswer: { ref: 'answers:2', confirmedAt: null, source: 'user' } },
      fits: () => false,
    });
    expect(d).toEqual({ kind: 'needs_you', reason: 'option_unmapped' });
  });

  it('derives the structured intents and composes the text intents', () => {
    expect(
      decideAnswer({ field: field(), intent: intent('years_experience'), resolver: {} }),
    ).toEqual({ kind: 'derive', rule: 'years_experience' });
    const d = decideAnswer({
      field: field({ type: 'long_text', questionText: 'Why us? Max 100 words.' }),
      intent: intent('why_this_role'),
      resolver: {},
    });
    expect(d).toMatchObject({ kind: 'compose_text', context: 'facts_and_posting' });
    expect(d.kind === 'compose_text' && d.limit.maxWords).toBe(100);
  });

  it('a text intent on a select field is not composable', () => {
    expect(
      decideAnswer({
        field: field({ type: 'single_select', options: ['a'] }),
        intent: intent('why_this_role'),
        resolver: {},
      }),
    ).toEqual({ kind: 'needs_you', reason: 'not_composable' });
  });

  it('property: a risky, S2 or S3 intent never derives or composes, whatever the inputs', () => {
    const risks: Partial<NonNullable<DecideInput['intent']>>[] = [
      { risk: 'risky' },
      { sensitivity: 'S2' },
      { sensitivity: 'S3' },
      { risk: 'risky', sensitivity: 'S3', rule: 'account_only' },
    ];
    for (const r of risks)
      for (const key of ['why_this_role', 'years_experience', 'has_skill_experience', 'x'])
        for (const rule of ['account_only', 'profile_overridable', 'user_only'] as const)
          for (const required of [true, false])
            for (const stored of [
              undefined,
              { ref: 'a', confirmedAt: null, source: 'composed' as const },
            ]) {
              const d = decideAnswer({
                field: field({ type: 'long_text', required }),
                intent: intent(key, { ...r, rule }),
                resolver: stored ? { userAnswer: stored } : {},
              });
              expect(['derive', 'compose_text']).not.toContain(d.kind);
              if (required && d.kind !== 'stored') expect(d.kind).toBe('needs_you');
            }
  });
});

const role = (over: Partial<SourceRole>): SourceRole => ({
  id: 'r1',
  title: 'Engineer',
  employer: 'Acme',
  startDate: '2020-01-01',
  endDate: null,
  isCurrent: true,
  ...over,
});
const fact = (id: string, itemId: string, text: string, tools?: string[]): CitableFact => ({
  id,
  itemId,
  text,
  ...(tools ? { tools } : {}),
});
const dIn = (over: Partial<DeriveInput>): DeriveInput => ({
  roles: [role({})],
  facts: [fact('f1', 'r1', 'Built services in Python', ['Python'])],
  userSkills: ['TypeScript'],
  question: '',
  today: new Date('2026-06-01T00:00:00Z'),
  ...over,
});

describe('deriveAnswer', () => {
  it('years of experience merges overlapping roles and floors', () => {
    const roles = [
      role({ id: 'a', startDate: '2018-01-01', endDate: '2021-01-01', isCurrent: false }),
      role({ id: 'b', startDate: '2020-01-01', endDate: '2022-01-01', isCurrent: false }),
      role({ id: 'c', startDate: '2024-01-01', endDate: '2025-06-30', isCurrent: false }),
    ];
    // 2018-2022 merged = 4y, plus 1.5y = 5.5 -> 5
    expect(deriveAnswer('years_experience', dIn({ roles }))?.value).toBe(5);
  });

  it('a role with no start date makes years unanswerable', () => {
    expect(
      deriveAnswer('years_experience', dIn({ roles: [role({ startDate: null })] })),
    ).toBeNull();
  });

  it('current employer and title need exactly one current role', () => {
    expect(deriveAnswer('current_employer', dIn({}))?.value).toBe('Acme');
    const two = [role({ id: 'a' }), role({ id: 'b', employer: 'Beta' })];
    expect(deriveAnswer('current_employer', dIn({ roles: two }))).toBeNull();
    expect(deriveAnswer('currently_employed', dIn({ roles: two }))).toBeNull();
    const none = [role({ isCurrent: false, endDate: '2021-01-01' })];
    expect(deriveAnswer('currently_employed', dIn({ roles: none }))?.value).toBe('no');
    expect(deriveAnswer('currently_employed', dIn({}))?.value).toBe('yes');
  });

  it('skill experience is yes from skills or fact tools, and never an automatic no', () => {
    const q = (s: string): Partial<DeriveInput> => ({ question: s });
    expect(
      deriveAnswer('has_skill_experience', dIn(q('do you have experience with python'))),
    ).toMatchObject({ value: 'yes', factIds: ['f1'] });
    expect(
      deriveAnswer('has_skill_experience', dIn(q('do you have experience with typescript')))?.value,
    ).toBe('yes');
    expect(
      deriveAnswer('has_skill_experience', dIn(q('do you have experience with cobol'))),
    ).toBeNull();
    expect(deriveAnswer('has_skill_experience', dIn(q('have you led a team')))).toBeNull();
  });

  it('skillSubject takes the words after the lead-in and stops at qualifiers', () => {
    expect(skillSubject('do you have experience with kubernetes in a production environment')).toBe(
      'kubernetes',
    );
    expect(skillSubject('have you used react native')).toBe('react native');
    expect(skillSubject('do you have experience with a team')).toBeNull();
    expect(skillSubject('what is your name')).toBeNull();
  });
});

describe('fitToField', () => {
  it('maps yes/no onto option labels and refuses ambiguity', () => {
    expect(fitToField({ type: 'yes_no', options: ['Yes, I am', 'No, I am not'] }, 'yes')).toEqual({
      ok: true,
      value: 'Yes, I am',
    });
    expect(
      fitToField({ type: 'single_select', options: ['Yes, I am', 'Yes, I do'] }, 'yes'),
    ).toEqual({
      ok: false,
    });
  });

  it('maps decline only from a stored decline', () => {
    const opts = ['Male', 'Female', 'Decline to self-identify'];
    expect(fitToField({ type: 'single_select', options: opts }, 'decline')).toEqual({
      ok: true,
      value: 'Decline to self-identify',
    });
    expect(fitToField({ type: 'single_select', options: opts }, 'prefer-not')).toEqual({
      ok: false,
    });
  });

  it('maps numbers to ranges', () => {
    const opts = ['Less than 1', '1-3', '3-5', '5+'];
    expect(fitToField({ type: 'single_select', options: opts }, 4)).toEqual({
      ok: true,
      value: '3-5',
    });
    expect(fitToField({ type: 'single_select', options: opts }, '7')).toEqual({
      ok: true,
      value: '5+',
    });
    expect(fitToField({ type: 'single_select', options: opts }, 0)).toEqual({
      ok: true,
      value: 'Less than 1',
    });
  });

  it('never truncates a user text value', () => {
    expect(fitToField({ type: 'text', maxLength: 5 }, 'too long')).toEqual({ ok: false });
    expect(fitToField({ type: 'text', maxLength: 50 }, 'fine')).toEqual({
      ok: true,
      value: 'fine',
    });
  });
});

describe('parseLengthLimit', () => {
  it('reads word and character limits from the question', () => {
    expect(
      parseLengthLimit({ type: 'long_text', questionText: 'Tell us why. Maximum 150 words.' })
        .maxWords,
    ).toBe(150);
    const l = parseLengthLimit({ type: 'long_text', questionText: 'Up to 500 characters please' });
    expect(l).toMatchObject({ maxChars: 500, targetChars: 400 });
  });
  it('ignores stray numbers and defaults by type', () => {
    expect(
      parseLengthLimit({ type: 'text', questionText: 'Have you worked 100 words a minute' }),
    ).toEqual({ maxChars: 250, targetChars: 200 });
    expect(parseLengthLimit({ type: 'long_text', maxLength: 800, questionText: '' }).maxChars).toBe(
      800,
    );
  });
  it('is linear on long hostile input', () => {
    const t0 = Date.now();
    parseLengthLimit({
      type: 'long_text',
      questionText: '9'.repeat(60_000) + ' words '.repeat(5_000),
    });
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

const FACTS: CitableFact[] = [
  fact('f1', 'r1', 'Reduced p95 latency by 40% by moving hot reads to a Redis cache', ['Redis']),
  fact('f2', 'r2', 'Built a billing pipeline on Kafka consumers', ['Kafka']),
];
describe('T-844: evidence that is not a job answers no question about jobs', () => {
  const course = role({ id: 'edu', kind: 'education', isCurrent: true, employer: 'College' });
  const project: CitableFact = {
    ...fact('p1', 'proj', 'Built a tracker in Rust', ['Rust']),
    kind: 'project',
  };

  it.each(['years_experience', 'current_employer', 'current_title', 'currently_employed'] as const)(
    '%s stays open for someone with no job',
    (rule) => {
      expect(deriveAnswer(rule, dIn({ roles: [course], facts: [project] }))).toBeNull();
    },
  );

  it('answers a skill question from a project, but not one about professional use', () => {
    const ask = (question: string) =>
      deriveAnswer(
        'has_skill_experience',
        dIn({ roles: [course], facts: [project], userSkills: [], question }),
      );
    expect(ask('do you have experience with rust')).toEqual({ value: 'yes', factIds: ['p1'] });
    expect(ask('do you have professional experience with rust')).toBeNull();
    expect(ask('have you worked with rust at work')).toBeNull();
    // The person's own skills list is no job either; it still answers the plain question.
    const listed = (question: string, facts = [project]) =>
      deriveAnswer(
        'has_skill_experience',
        dIn({ roles: [course], facts, userSkills: ['Rust'], question }),
      );
    expect(listed('do you have professional experience with rust')).toBeNull();
    expect(listed('do you have experience with rust')).toEqual({ value: 'yes', factIds: ['p1'] });
    const atWork: CitableFact = fact('j1', 'r1', 'Wrote a parser in Rust', ['Rust']);
    expect(listed('do you have professional experience with rust', [project, atWork])).toEqual({
      value: 'yes',
      factIds: ['j1'],
    });
  });
});

const ctx = (over: Partial<ComposeCheckContext> = {}): ComposeCheckContext => ({
  facts: FACTS,
  posting: {
    company: 'Globex',
    title: 'Staff Engineer',
    summary: 'Globex builds payments infrastructure for 12000 merchants.',
    terms: ['payments'],
  },
  bannedPhrases: ['passionate'],
  limit: { maxChars: 1_500, targetChars: 1_200 },
  ...over,
});

describe('checkComposedAnswer', () => {
  it('accepts experience sentences backed by facts and an allowed company name', () => {
    const r = checkComposedAnswer(
      [
        {
          kind: 'experience',
          text: 'I reduced p95 latency by 40% with a Redis cache.',
          factIds: ['f1'],
        },
        { kind: 'experience', text: 'At Globex I would apply that to payments.', factIds: ['f1'] },
      ],
      false,
      ctx(),
    );
    expect(r.ok).toBe(true);
    expect(r.factIds).toEqual(['f1']);
  });

  it('drops an experience sentence with an invented number or scope word', () => {
    const r = checkComposedAnswer(
      [
        {
          kind: 'experience',
          text: 'I reduced p95 latency by 60% with a Redis cache.',
          factIds: ['f1'],
        },
        { kind: 'experience', text: 'I led a team of ten on Kafka consumers.', factIds: ['f2'] },
        {
          kind: 'experience',
          text: 'I built a billing pipeline on Kafka consumers.',
          factIds: ['f2'],
        },
      ],
      false,
      ctx(),
    );
    expect(r.ok).toBe(true);
    expect(r.sentences).toHaveLength(1);
    expect(r.dropped).toEqual(['sentences[0]', 'sentences[1]']);
    expect(r.factIds).toEqual(['f2']);
  });

  it('context sentences: numbers must be in the posting, no scope words, no citations', () => {
    const base = {
      kind: 'experience' as const,
      text: 'I built a billing pipeline on Kafka consumers.',
      factIds: ['f2'],
    };
    const run = (text: string, factIds: string[] = []) =>
      checkComposedAnswer([base, { kind: 'context', text, factIds }], false, ctx());
    expect(run('Globex serves 12000 merchants.').sentences).toHaveLength(2);
    expect(run('Globex serves 99 merchants.').sentences).toHaveLength(1);
    expect(run('Globex leads the payments market.').sentences).toHaveLength(1);
    expect(run('Globex builds payments.', ['f1']).sentences).toHaveLength(1);
  });

  it('rejects an all-context answer, a declined answer and a banned phrase', () => {
    const r = checkComposedAnswer(
      [{ kind: 'context', text: 'Globex builds payments infrastructure.', factIds: [] }],
      false,
      ctx(),
    );
    expect(r).toMatchObject({ ok: false, failure: 'no_experience' });
    expect(checkComposedAnswer([], true, ctx()).failure).toBe('declined');
    const b = checkComposedAnswer(
      [{ kind: 'experience', text: 'I am passionate about Redis cache work.', factIds: ['f1'] }],
      false,
      ctx(),
    );
    expect(b.ok).toBe(false);
  });

  it('keeps context to at most half and trims whole sentences to the limit', () => {
    const exp = {
      kind: 'experience' as const,
      text: 'I built a billing pipeline on Kafka consumers.',
      factIds: ['f2'],
    };
    const c1 = {
      kind: 'context' as const,
      text: 'Globex builds payments infrastructure.',
      factIds: [],
    };
    const r = checkComposedAnswer(
      [exp, c1, { ...c1, text: 'Globex builds payments infrastructure for 12000 merchants.' }],
      false,
      ctx(),
    );
    expect(r.sentences.filter((s) => s.kind === 'context')).toHaveLength(1);
    const tight = checkComposedAnswer(
      [
        exp,
        {
          ...exp,
          text: 'I reduced p95 latency by 40% by moving hot reads to a Redis cache.',
          factIds: ['f1'],
        },
      ],
      false,
      ctx({ limit: { maxChars: 60, targetChars: 48 } }),
    );
    expect(tight.sentences).toHaveLength(1);
    expect(tight.text.length).toBeLessThanOrEqual(60);
  });

  it('a claim of past work at the posting company needs a fact naming it', () => {
    const run = (text: string, facts: CitableFact[] = FACTS) =>
      checkComposedAnswer(
        [
          {
            kind: 'experience',
            text: 'I reduced p95 latency by 40% with a Redis cache.',
            factIds: ['f1'],
          },
          { kind: 'experience', text, factIds: ['f1'] },
        ],
        false,
        ctx({ facts }),
      );
    for (const t of [
      'I worked at Globex on payments.',
      'I built payments systems for Globex.',
      'At Globex I led the Redis cache work.',
      'I work at Globex on payments.',
      'I am currently at Globex.',
    ])
      expect(run(t).sentences, t).toHaveLength(1);
    expect(run('I would like to work at Globex on Redis caching.').sentences).toHaveLength(2);
    // Naming the company without claiming history is fine, and a fact that names it supports it.
    expect(run('At Globex I would apply that Redis cache.').sentences).toHaveLength(2);
    const withGlobex = [...FACTS, fact('f3', 'r3', 'Built payments systems at Globex')];
    expect(
      checkComposedAnswer(
        [{ kind: 'experience', text: 'I built payments systems at Globex.', factIds: ['f3'] }],
        false,
        ctx({ facts: withGlobex }),
      ).ok,
    ).toBe(true);
  });

  it('a planted instruction in the question cannot make an invented claim pass', () => {
    const r = checkComposedAnswer(
      [{ kind: 'experience', text: 'I led 10 people on Redis.', factIds: ['f1'] }],
      false,
      ctx(),
    );
    expect(r.ok).toBe(false);
  });
});
