import { describe, expect, it } from 'vitest';
import { checkFaithfulness, numbersIn, toolInQuotes } from './faithfulness.js';
import { spanMatchesQuote } from './locate.js';
import { findResumeName } from './name-check.js';
import { normalizeResumeText } from './normalize.js';
import { redactForModel } from './redact.js';
import {
  validateProposal,
  type ProposedFact,
  type ProposedResume,
  type ProposedRole,
} from './validate.js';

const ORIGINAL = normalizeResumeText(
  [
    'Jane Example',
    'jane@mail.test | https://janeexample.test',
    '',
    'Experience',
    'Initech — Senior Software Engineer',
    'March 2019 – Present · Remote',
    '• Cut p95 latency by 40% across 12 services',
    '• Migrated billing to TypeScript and Postgres',
    '• Mentored 3 engineers',
    '',
    'Globex | Software Engineer | 2016 – 2019',
    '• Built the payments API in Go',
    '',
    'Projects',
    'Ledgerly - open-source double-entry ledger ([URL])',
    '• Reached 1,200 GitHub stars',
    '',
    'Skills: TypeScript, Go, Postgres, Kubernetes',
  ].join('\n'),
).replace('[URL]', 'https://ledgerly.test');

const red = redactForModel(ORIGINAL, findResumeName(ORIGINAL)?.span);
const fact = (quote: string, over: Partial<ProposedFact> = {}): ProposedFact => ({
  text: quote,
  quote,
  metric: null,
  tools: [],
  ...over,
});
const role = (over: Partial<ProposedRole>): ProposedRole => ({
  kind: 'role',
  employer: 'Initech',
  title: 'Senior Software Engineer',
  location: null,
  employmentType: null,
  start: { year: 2019, month: 3 },
  end: 'present',
  headerQuote: 'Initech — Senior Software Engineer',
  facts: [],
  ...over,
});
const proposal = (over: Partial<ProposedResume> = {}): ProposedResume => ({
  roles: [],
  projects: [],
  skills: [],
  ...over,
});

describe('faithfulness helpers (section 7.2)', () => {
  it('reads digits, suffixes, percentages and written numbers', () => {
    expect(numbersIn('cut 40% for $2.5M and 1,200 users, three teams, 10x')).toEqual([
      40, 2.5e6, 1200, 10, 3,
    ]);
  });

  it('flags added numbers and added claims, allows trimming', () => {
    const quote = 'Cut p95 latency by 40% across 12 services';
    expect(checkFaithfulness('Cut p95 latency 40% across 12 services', quote, 40)).toEqual({
      numbersOk: true,
      wordsOk: true,
    });
    expect(checkFaithfulness('Cut p95 latency by 45%', quote, null).numbersOk).toBe(false);
    expect(checkFaithfulness('Cut latency', quote, 50).numbersOk).toBe(false);
    expect(
      checkFaithfulness(
        'Led a team of engineers to cut p95 latency, increasing revenue and retention',
        quote,
        null,
      ).wordsOk,
    ).toBe(false);
  });

  it('matches tools as whole words only', () => {
    expect(toolInQuotes('Go', ['Built the payments API in Go'])).toBe(true);
    expect(toolInQuotes('Go', ['Good work'])).toBe(false);
    expect(toolInQuotes('C++', ['Wrote C++ services'])).toBe(true);
  });
});

describe('validateProposal (section 7)', () => {
  it('stores located facts with spans that round-trip to the original text (AC 1)', () => {
    const out = validateProposal(
      proposal({
        roles: [
          role({
            facts: [
              fact('Cut p95 latency by 40% across 12 services', {
                metric: { value: 40, unit: '%' },
              }),
              fact('Migrated billing to TypeScript and Postgres', {
                tools: ['TypeScript', 'Postgres'],
              }),
            ],
          }),
        ],
      }),
      red,
      ORIGINAL,
    );
    expect(out.roles).toHaveLength(1);
    const r = out.roles[0];
    expect(r?.employer).toBe('Initech');
    expect(r?.start).toEqual({ date: '2019-03-01', precision: 'month' });
    expect(r?.isCurrent).toBe(true);
    for (const f of r?.facts ?? []) {
      expect(spanMatchesQuote(ORIGINAL, f.span, f.text)).toBe(true);
      expect(f.rewritten).toBe(false);
    }
    expect(r?.facts[1]?.tools).toEqual(['TypeScript', 'Postgres']);
  });

  it('drops invented facts, rewrites unfaithful ones and strips tools not in the quotes (AB-05)', () => {
    const out = validateProposal(
      proposal({
        roles: [
          role({
            facts: [
              fact('Grew revenue 3x', { quote: 'Grew revenue 3x' }),
              fact('Mentored 3 engineers', { text: 'Mentored 3 engineers and led a team of 12' }),
              fact('Cut p95 latency by 40% across 12 services', {
                text: 'Increased revenue 40% by cutting p95 latency across 12 services',
                metric: { value: 40, unit: '%' },
              }),
              fact('Migrated billing to TypeScript and Postgres', {
                tools: ['Kubernetes', 'Postgres'],
              }),
            ],
          }),
        ],
      }),
      red,
      ORIGINAL,
    );
    const facts = out.roles[0]?.facts ?? [];
    expect(facts.map((f) => f.text)).toEqual([
      'Mentored 3 engineers',
      'Cut p95 latency by 40% across 12 services',
      'Migrated billing to TypeScript and Postgres',
    ]);
    expect(facts.map((f) => f.rewritten)).toEqual([true, true, false]);
    expect(facts[1]?.metric).toEqual({ value: 40, unit: '%' });
    expect(facts[2]?.tools).toEqual(['Postgres']);
    expect(out.stats).toMatchObject({ factsDropped: 1, factsRewritten: 2, facts: 3 });
  });

  it('drops a role whose header or title is not in the text; nulls an unlocated employer', () => {
    const out = validateProposal(
      proposal({
        roles: [
          role({
            headerQuote: 'Hooli — Staff Engineer',
            title: 'Staff Engineer',
            facts: [fact('Mentored 3 engineers')],
          }),
          role({ title: 'Principal Engineer' }),
          role({
            employer: 'Globex Corporation',
            title: 'Software Engineer',
            headerQuote: 'Globex | Software Engineer | 2016 – 2019',
            start: { year: 2016, month: 6 },
            end: { year: 2019, month: null },
          }),
        ],
      }),
      red,
      ORIGINAL,
    );
    expect(out.stats.rolesDropped).toBe(2);
    expect(out.stats.factsDropped).toBe(1);
    const g = out.roles[0];
    expect(g?.employer).toBeNull();
    // Month 6 is not written near the header, so only the year is kept.
    expect(g?.start).toEqual({ date: '2016-01-01', precision: 'year' });
    expect(g?.end).toEqual({ date: '2019-01-01', precision: 'year' });
    expect(g?.isCurrent).toBe(false);
  });

  it('drops a date whose year is not written near the header', () => {
    const out = validateProposal(
      proposal({
        roles: [role({ start: { year: 2018, month: 3 }, end: { year: 2022, month: 1 } })],
      }),
      red,
      ORIGINAL,
    );
    expect(out.roles[0]?.start).toBeNull();
    expect(out.roles[0]?.end).toBeNull();
  });

  it('keeps the month of ISO year-month dates (2021-03) and dotted ones (03.2021)', () => {
    const text = normalizeResumeText(
      [
        'Jane Example',
        '',
        'Globex | Data Analyst | 2021-03 – 2023-11',
        '- Built dashboards',
        'Initech | Analyst | 04.2018 – 02.2021',
        '- Wrote reports',
      ].join('\n'),
    );
    const r = redactForModel(text, findResumeName(text)?.span);
    const out = validateProposal(
      proposal({
        roles: [
          role({
            employer: 'Globex',
            title: 'Data Analyst',
            headerQuote: 'Globex | Data Analyst | 2021-03 – 2023-11',
            start: { year: 2021, month: 3 },
            end: { year: 2023, month: 11 },
          }),
          role({
            employer: 'Initech',
            title: 'Analyst',
            headerQuote: 'Initech | Analyst | 04.2018 – 02.2021',
            start: { year: 2018, month: 4 },
            end: { year: 2021, month: 2 },
          }),
        ],
      }),
      r,
      text,
    );
    expect(out.roles.map((x) => [x.start, x.end])).toEqual([
      [
        { date: '2021-03-01', precision: 'month' },
        { date: '2023-11-01', precision: 'month' },
      ],
      [
        { date: '2018-04-01', precision: 'month' },
        { date: '2021-02-01', precision: 'month' },
      ],
    ]);
  });

  it('restores project URLs from placeholders and keeps only skills present in their quote', () => {
    const urlKey =
      [...red.urls.entries()].find(([, v]) => v === 'https://ledgerly.test')?.[0] ?? null;
    const out = validateProposal(
      proposal({
        projects: [
          {
            name: 'Ledgerly',
            description: 'open-source double-entry ledger',
            urlPlaceholder: urlKey,
            quote: `Ledgerly - open-source double-entry ledger (${urlKey ?? ''})`,
            facts: [fact('Reached 1,200 GitHub stars')],
          },
        ],
        skills: [
          { name: 'TypeScript', quote: 'Skills: TypeScript, Go, Postgres, Kubernetes' },
          { name: 'typescript', quote: 'Skills: TypeScript, Go, Postgres, Kubernetes' },
          { name: 'Rust', quote: 'Skills: TypeScript, Go, Postgres, Kubernetes' },
        ],
      }),
      red,
      ORIGINAL,
    );
    expect(out.projects[0]?.url).toBe('https://ledgerly.test');
    expect(out.projects[0]?.facts.map((f) => f.text)).toEqual(['Reached 1,200 GitHub stars']);
    expect(out.skills.map((s) => s.name)).toEqual(['TypeScript']);
  });

  it('never stores a placeholder in a fact text', () => {
    const out = validateProposal(
      proposal({
        roles: [
          role({
            facts: [fact('Mentored 3 engineers', { text: 'Mentored 3 engineers at [EMAIL]' })],
          }),
        ],
      }),
      red,
      ORIGINAL,
    );
    expect(out.roles[0]?.facts[0]?.text).toBe('Mentored 3 engineers');
  });
});
