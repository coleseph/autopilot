import { describe, expect, it } from 'vitest';
import { checkClaim } from './claims.js';
import { selectFacts } from './select.js';
import type { CitableFact, SourceRole, TailoredResume } from './types.js';
import { validateTailoredResume } from './validate.js';

const job = (id: string, startDate: string, endDate: string | null): SourceRole => ({
  id,
  title: `Engineer ${id}`,
  employer: 'Contoso',
  startDate,
  endDate,
  isCurrent: endDate === null,
});
const ROLE_A = job('role-a', '2021-03-01', null);
const ROLE_B = job('role-b', '2018-06-01', '2021-02-01');
const FACTS: CitableFact[] = [
  { id: 'f1', itemId: 'role-a', text: 'Cut latency with Redis' },
  { id: 'f4', itemId: 'role-b', text: 'Worked on the on-call rotation' },
];

describe('T-844: evidence that is not a job', () => {
  const entry = (
    id: string,
    kind: SourceRole['kind'],
    over: Partial<SourceRole> = {},
  ): SourceRole => ({
    id,
    title: `Entry ${id}`,
    employer: null,
    startDate: null,
    endDate: null,
    isCurrent: false,
    kind,
    ...over,
  });
  const say = (
    id: string,
    itemId: string,
    text: string,
    kind: CitableFact['kind'],
  ): CitableFact => ({
    id,
    itemId,
    text,
    kind,
  });
  const PROJECT = entry('p', 'project');
  const OTHER = entry('q', 'project');
  const COURSE = entry('c', 'education');
  const PROJECT_FACT = say('fp', 'p', 'Built a map', 'project');
  const own = [
    PROJECT_FACT,
    say('fq', 'q', 'Stored tiles in Postgres', 'project'),
    say('fc', 'c', 'Studied graph search', 'education'),
  ];

  it('orders entries by the posting for someone with no job, and drops none', () => {
    const got = selectFacts(own, [PROJECT, OTHER, COURSE], ['Postgres']);
    expect(got[0]?.role.id).toBe('q');
    expect(got.map((s) => s.role.id).sort()).toEqual(['c', 'p', 'q']);
  });

  it('offers it after the jobs, and only where it supports a posting term', () => {
    const got = selectFacts([...FACTS, ...own], [PROJECT, OTHER, ROLE_B, ROLE_A], ['Postgres']);
    expect(got.map((s) => s.role.id)).toEqual(['role-a', 'role-b', 'q']);
    const none = selectFacts([...FACTS, ...own], [PROJECT, OTHER, ROLE_B, ROLE_A], ['Haskell']);
    expect(none.map((s) => s.role.id)).toEqual(['role-a', 'role-b']);
  });

  it('offers it when only one of its facts supports a posting term', () => {
    const facts = [...FACTS, ...own, say('fq2', 'q', 'Drew the legend by hand', 'project')];
    const got = selectFacts(facts, [OTHER, ROLE_A], ['Postgres']);
    expect(got.map((s) => s.role.id)).toEqual(['role-a', 'q']);
  });

  it('refuses a header of another kind, in both directions', () => {
    const doc = (role: SourceRole, kind: SourceRole['kind'], factId: string, text: string) => ({
      sections: [
        {
          roleId: role.id,
          header: {
            title: role.title,
            employer: role.employer,
            startDate: role.startDate,
            endDate: role.endDate,
            isCurrent: role.isCurrent,
            kind,
          },
          bullets: [{ text, factIds: [factId] }],
        },
      ],
      skills: [],
    });
    const ctx = {
      facts: [...FACTS, ...own],
      roles: [PROJECT, ROLE_B],
      userSkills: [],
      postingTerms: [],
      bannedPhrases: [],
    };
    expect(
      validateTailoredResume(doc(PROJECT, 'education', 'fp', 'Built a map'), ctx).issues,
    ).toEqual([expect.objectContaining({ code: 'kind_mismatch', severity: 'block' })]);
    const codes = (d: TailoredResume) => validateTailoredResume(d, ctx).issues.map((i) => i.code);
    expect(codes(doc(PROJECT, 'project', 'fp', 'Built a map'))).toEqual([]);
    expect(codes(doc(PROJECT, undefined, 'fp', 'Built a map'))).toEqual(['kind_mismatch']);
    expect(codes(doc(PROJECT, 'education', 'fp', 'Built a map'))).toEqual(['kind_mismatch']);
    // A document stored before T-844 has no kind: that is a job.
    expect(codes(doc(ROLE_B, undefined, 'f4', 'Worked on the on-call rotation'))).toEqual([]);
    expect(codes(doc(ROLE_B, 'role', 'f4', 'Worked on the on-call rotation'))).toEqual([]);
    expect(codes(doc(ROLE_B, 'volunteer', 'f4', 'Worked on the on-call rotation'))).toEqual([
      'kind_mismatch',
    ]);
  });

  it('lets a claim use job words when a cited fact is a job or says them itself', () => {
    const facts = new Map(
      [
        PROJECT_FACT,
        say('job', 'r', 'Built a map at Contoso', 'role'),
        say('intern', 'p', 'Built a map with an intern', 'project'),
      ].map((f) => [f.id, f]),
    );
    const blocked = (factIds: string[]) =>
      checkClaim({ text: 'Built a map as an intern', factIds }, facts, {
        path: 'x',
        postingTerms: [],
        bannedPhrases: [],
      });
    expect(blocked(['fp'])).toEqual([
      { code: 'unsupported_claim', severity: 'block', path: 'x', detail: 'employment' },
    ]);
    expect(blocked(['fp', 'job'])).toEqual([]);
    expect(blocked(['intern'])).toEqual([]);
  });

  describe("the posting's own title", () => {
    const named = ['Backend Engineer', 'Contoso'];
    const facts = new Map([[PROJECT_FACT.id, PROJECT_FACT]]);
    const employment = (text: string): boolean =>
      checkClaim({ text, factIds: [PROJECT_FACT.id] }, facts, {
        path: 'x',
        postingTerms: [],
        bannedPhrases: [],
        allowedEntities: named,
      }).some((i) => i.detail === 'employment');

    it.each([
      'As an engineer, I built a map.',
      'Engineer who built a map.',
      'I am a backend engineer who builds maps.',
      'As a Backend Engineer, I built a map.',
      'In my Backend Engineer role, I build maps.',
      'As the Backend Engineer role holder, I build maps.',
      'I like the Contoso team. Backend Engineer who built a map.',
      'Built a map as staff.',
      'Worked in the web team on a map.',
      'Built a map for a client.',
      'Built a map in my career as a coder.',
      'Built a map during my tenure.',
      'I was a tutor and built a map.',
      'Hired to build a map for customers.',
      'Built a map in a role at a shop.',
      'Took a role as map builder.',
      'Built a map at work.',
      'Built a map full time.',
      'Built a map part time.',
    ])('supports no claim: %s', (text) => {
      expect(employment(text)).toBe(true);
    });

    it.each([
      'I am applying for the Backend Engineer role.',
      'I want to bring this map to the Backend Engineer position at Contoso.',
      'This map is why I write to you about the Backend Engineer opening.',
      'I would like to build maps for your customers.',
    ])('may be named as the job applied for: %s', (text) => {
      expect(employment(text)).toBe(false);
    });
  });
});
