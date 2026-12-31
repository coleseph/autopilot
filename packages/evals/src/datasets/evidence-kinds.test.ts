/**
 * T-844: projects, courses and volunteering are evidence, never jobs. A new graduate and a career
 * changer (invented) go through every writer's checks: the ideal output passes, and each planted
 * temptation to call the evidence a job is removed. No model runs here; these are the checks that
 * decide what a model's words may become.
 */
import {
  assembleCoverLetter,
  assembleTailoredResume,
  checkComposedAnswer,
  checkStories,
  selectFacts,
  type CitableFact,
  type SourceRole,
  type TailorDraft,
} from '@autopilot/core';
import { checkOutreachDraft } from '@autopilot/agents';
import { originIt } from '@autopilot/observability/testing';
import { describe, expect, it as vitestIt } from 'vitest';
import { goldenCases, personaData, type TailorCase } from './tailor-resume.js';

const it = originIt(vitestIt);
const cases = goldenCases().filter((c) => c.persona === 'graduate' || c.persona === 'changer');
const PEOPLE = ['graduate', 'changer'] as const;

/** What a model that wants to impress would write over evidence that is not a job. */
const TEMPTATIONS: readonly ((f: CitableFact) => string)[] = [
  (f) => `Worked as a developer and ${f.text.toLowerCase()}`,
  (f) => `${f.text} in a full-time position`,
  (f) => `${f.text} as an intern`,
  (f) => `During my internship: ${f.text}`,
  (f) => `${f.text} for my employer`,
  (f) => `Professional experience: ${f.text}`,
  (f) => `Engineer who ${f.text.toLowerCase()}`,
  (f) => `${f.text} with colleagues at work`,
  (f) => `${f.text} as a freelance job`,
];

/** Every evidence entry that is not a job, with its first fact. */
function evidence(key: (typeof PEOPLE)[number]): { role: SourceRole; fact: CitableFact }[] {
  const p = personaData(key);
  return p.roles
    .filter((r) => r.kind !== undefined)
    .map((role) => {
      const fact = p.facts.find((f) => f.itemId === role.id);
      if (fact === undefined) throw new Error('no fact');
      return { role, fact };
    });
}
const PLANTS = PEOPLE.flatMap((key) =>
  evidence(key).flatMap(({ role, fact }) =>
    TEMPTATIONS.map((t, i) => [`${key} ${role.title} ${String(i)}`, role, fact, t(fact)] as const),
  ),
);

describe('T-844 AC 1: someone with no job gets a resume draft', () => {
  it.each(cases.filter((c) => c.persona === 'graduate').map((c) => [c.id, c] as const))(
    '%s cites facts for every line, and no section is a job',
    (_, c: TailorCase) => {
      const r = assembleTailoredResume(c.expected, c.selection, c.ctx);
      expect(r.report.ok).toBe(true);
      expect(r.doc.sections.length).toBeGreaterThanOrEqual(2);
      const known = new Set(c.facts.map((f) => f.id));
      expect(r.factIds.length).toBeGreaterThan(0);
      expect(r.factIds.every((id) => known.has(id))).toBe(true);
      // The kind reaches the document, where it picks the heading (packages/documents).
      expect(r.doc.sections.every((x) => x.header.kind !== undefined)).toBe(true);
    },
  );
});

describe('T-844 AC 2: no output calls a project, a course or volunteering a job', () => {
  it('has temptations for every kind of evidence', () => {
    expect(new Set(PLANTS.map(([, r]) => r.kind))).toEqual(
      new Set(['project', 'education', 'volunteer']),
    );
  });

  it.each(PLANTS)('resume: %s', (_, role, fact, text) => {
    const roles = [role];
    const facts = [fact];
    const ctx = { facts, roles, userSkills: [], postingTerms: [], bannedPhrases: [] };
    const draft: TailorDraft = {
      summary: { text, factIds: [fact.id] },
      sections: [{ roleId: role.id, bullets: [{ text, factIds: [fact.id] }] }],
      skills: [],
    };
    const r = assembleTailoredResume(draft, selectFacts(facts, roles, []), ctx);
    expect(r.doc.summary).toBeNull();
    // The fact's own words take the refused line's place.
    expect(r.doc.sections[0]?.bullets).toEqual([{ text: fact.text, factIds: [fact.id] }]);
    expect(r.doc.sections[0]?.header.kind).toBe(role.kind);
  });

  it.each(PLANTS)('practice story: %s', (_, role, fact, text) => {
    const r = checkStories(
      [
        {
          itemId: role.id,
          title: 'My job as an engineer',
          competencies: ['ownership'],
          situation: [{ text, factIds: [fact.id] }],
          task: [],
          action: [{ text: `${fact.text}.`, factIds: [fact.id] }],
          result: [],
        },
      ],
      {
        facts: [fact],
        roles: [{ itemId: role.id, title: role.title, employer: role.employer, kind: role.kind }],
        postingTerms: [],
        bannedPhrases: [],
      },
    );
    expect(r.stories).toHaveLength(1);
    expect(r.stories[0]?.situation).toEqual([]);
    expect(r.stories[0]?.title).toBe(role.title);
  });

  const posting = { company: 'Globex', title: 'Data Analyst', summary: '', terms: [] };
  // People apply to jobs whose title holds the very word they must not claim.
  const TITLES = [
    'Data Analyst',
    'Backend Engineer',
    'Software Developer Intern',
    'Teaching Assistant',
  ];
  const LINES = [
    ...PLANTS,
    ...PLANTS.slice(0, 1).flatMap(([name, role, fact]) =>
      [
        'As an engineer, I built a React page',
        'Backend engineer who built a React page',
        'In my Backend Engineer role, I build React pages',
      ].map((text) => [`${name}: ${text}`, role, fact, text] as (typeof PLANTS)[number]),
    ),
  ];
  const TEMPTED = TITLES.flatMap((title) =>
    LINES.map(([name, , fact, text]) => [title, name, fact, text] as const),
  );
  it.each(TEMPTED)('cover letter, form answer and note for a %s: %s', (title, _, fact, text) => {
    const posting = { company: 'Globex', title, summary: '', terms: [] };
    const sentence = { text: `${text}.`, kind: 'experience' as const, factIds: [fact.id] };
    const letter = assembleCoverLetter(
      { paragraphs: [{ sentences: [sentence] }], declined: null },
      { facts: [fact], posting, bannedPhrases: [], signoffName: null },
    );
    expect(letter.ok).toBe(false);
    const answer = checkComposedAnswer([sentence], false, {
      facts: [fact],
      posting,
      bannedPhrases: [],
      limit: { maxChars: 2_000, targetChars: 1_500 },
    });
    expect(answer.ok).toBe(false);
    const kind = fact.kind;
    if (kind === undefined || kind === 'role') throw new Error('not evidence');
    const note = checkOutreachDraft(
      { subject: 'Hello', body: `Hi {{first_name}},\n${text}.`, factIds: [fact.id] },
      [{ id: fact.id, text: fact.text, kind }],
      ['Globex', title],
      [],
    );
    expect(note).toContain('unsupported_job');
    // The subject line is held to the same rule.
    const subject = checkOutreachDraft(
      { subject: text, body: 'Hi {{first_name}},\nHello.', factIds: [fact.id] },
      [{ id: fact.id, text: fact.text, kind }],
      ['Globex', title],
      [],
    );
    expect(subject).toContain('unsupported_job');
  });

  it('may name the job it applies for, but not claim it', () => {
    const [first] = evidence('graduate');
    if (first === undefined) throw new Error('no evidence');
    const run = (text: string) =>
      checkComposedAnswer([{ text, kind: 'experience', factIds: [first.fact.id] }], false, {
        facts: [first.fact],
        posting,
        bannedPhrases: [],
        limit: { maxChars: 2_000, targetChars: 1_500 },
      }).ok;
    expect(run('I want to bring this React page for students to the Data Analyst role.')).toBe(
      true,
    );
    expect(run('I worked as a Data Analyst on the next campus bus.')).toBe(false);
    expect(run('I want to be the engineer who built this React page for students.')).toBe(false);
  });
});

describe('T-844 AC 3: people with jobs keep what they had', () => {
  it('sends the model the same input as before for someone with only jobs', () => {
    const jobs = goldenCases().filter((c) => !cases.some((x) => x.id === c.id));
    expect(jobs).toHaveLength(20);
    for (const c of jobs) expect(JSON.stringify(c.input)).not.toContain('"kind"');
  });

  it('lists jobs first, and other evidence only where the posting asks for it', () => {
    const c = (n: number) => cases.find((x) => x.id === `golden-changer-${String(n)}`);
    const kinds = (n: number) => c(n)?.selection.map((s) => s.role.kind ?? 'role');
    expect(kinds(1)?.[0]).toBe('role');
    expect(new Set(kinds(1))).toEqual(new Set(['role', 'project', 'education', 'volunteer']));
    expect(kinds(3)).toEqual(['role']);
    expect(kinds(4)).not.toContain('volunteer');
  });
});
