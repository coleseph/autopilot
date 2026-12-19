import { describe, expect, it } from 'vitest';
import {
  jaccard,
  matchItem,
  planMerge,
  type ExistingBank,
  type ExistingItem,
} from './merge-plan.js';
import type { ValidatedImport, ValidFact, ValidRole } from './validate.js';

/** Any injective function works for planning; the repository uses sha256. */
const hash = (s: string) => `h:${s}`;
const vfact = (text: string, at = 0): ValidFact => ({
  text,
  metric: null,
  tools: [],
  span: [at, at + text.length],
  rewritten: false,
});
const vrole = (over: Partial<ValidRole> = {}): ValidRole => ({
  kind: 'role',
  employer: 'Initech',
  title: 'Senior Software Engineer',
  location: null,
  employmentType: null,
  start: { date: '2019-03-01', precision: 'month' },
  end: null,
  isCurrent: true,
  header: [0, 10],
  facts: [],
  ...over,
});
const imp = (roles: ValidRole[], over: Partial<ValidatedImport> = {}): ValidatedImport => ({
  roles,
  projects: [],
  skills: [],
  stats: { roles: roles.length, facts: 0, rolesDropped: 0, factsDropped: 0, factsRewritten: 0 },
  ...over,
});
const item = (over: Partial<ExistingItem> = {}): ExistingItem => ({
  id: 'item-1',
  kind: 'role',
  origin: 'resume',
  employer: 'Initech',
  title: 'Senior Software Engineer',
  matchKey: 'initech|senior software engineer',
  startDate: '2019-03-01',
  endDate: null,
  location: null,
  employmentType: null,
  isCurrent: true,
  ...over,
});
const empty: ExistingBank = { items: [], facts: [], skillNames: [], projectNames: [] };

describe('role matching (section 8)', () => {
  it('matches on key with start within 2 months, or same employer with a similar title and overlap', () => {
    expect(
      matchItem(vrole({ start: { date: '2019-05-01', precision: 'month' } }), [item()])?.id,
    ).toBe('item-1');
    // Same title at the same employer years earlier (a boomerang hire) is a separate role.
    expect(
      matchItem(
        vrole({
          start: { date: '2015-01-01', precision: 'month' },
          end: { date: '2016-01-01', precision: 'month' },
          isCurrent: false,
        }),
        [item()],
      ),
    ).toBeNull();
    // A later start with overlapping dates is still the same role (fallback rule).
    expect(
      matchItem(vrole({ start: { date: '2019-07-01', precision: 'month' } }), [item()])?.id,
    ).toBe('item-1');
    expect(matchItem(vrole({ title: 'Sr Software Engineer II' }), [item()])).toBeNull();
    expect(matchItem(vrole({ title: 'Senior Software Engineer II' }), [item()])?.id).toBe('item-1');
    expect(matchItem(vrole({ employer: 'Globex' }), [item()])).toBeNull();
    expect(matchItem(vrole({ kind: 'education' }), [item()])).toBeNull();
  });

  it('jaccard on tokens', () => {
    expect(jaccard('a b c', 'a b c')).toBe(1);
    expect(jaccard('a b', 'c d')).toBe(0);
  });
});

describe('planMerge', () => {
  it('a first import inserts everything and dedupes within the import', () => {
    const plan = planMerge(
      imp(
        [
          vrole({
            facts: [vfact('Shipped billing'), vfact('Shipped billing.'), vfact('Cut costs')],
          }),
        ],
        {
          skills: [
            { name: 'Go', span: [0, 2] },
            { name: 'go', span: [5, 7] },
          ],
        },
      ),
      empty,
      hash,
    );
    expect(plan.insertItems).toHaveLength(1);
    expect(plan.insertItems[0]?.matchKey).toBe('initech|senior software engineer');
    expect(plan.insertFacts.map((f) => f.text)).toEqual(['Shipped billing', 'Cut costs']);
    expect(plan.insertFacts.every((f) => 'inserted' in f.item)).toBe(true);
    expect(plan.insertSkills).toEqual([{ name: 'Go' }]);
  });

  it("re-import A' after review: no duplicates, edits and flags untouched, only changed and added bullets are new", () => {
    const existing: ExistingBank = {
      items: [item({ location: 'Remote' })],
      facts: [
        {
          id: 'f-verified',
          itemId: 'item-1',
          text: 'Shipped billing',
          textHash: hash('shipped billing'),
          origin: 'resume',
          userEditedAt: null,
        },
        {
          id: 'f-never',
          itemId: 'item-1',
          text: 'Cut costs',
          textHash: hash('cut costs'),
          origin: 'resume',
          userEditedAt: null,
        },
        {
          id: 'f-edited',
          itemId: 'item-1',
          text: 'Mentored three engineers (my words)',
          textHash: hash('x'),
          origin: 'resume',
          userEditedAt: new Date(),
        },
        {
          id: 'f-changed',
          itemId: 'item-1',
          text: 'Wrote docs for the API',
          textHash: hash('wrote docs for the api'),
          origin: 'resume',
          userEditedAt: null,
        },
      ],
      skillNames: ['Go'],
      projectNames: ['Ledgerly'],
    };
    const plan = planMerge(
      imp(
        [
          vrole({
            location: 'New York',
            employmentType: 'full_time',
            facts: [
              vfact('Shipped billing', 100),
              vfact('Cut costs', 200),
              vfact('Mentored three engineers (my words)', 300),
              vfact('Wrote public docs for the payments API', 400),
              vfact('Launched the mobile app', 500),
            ],
          }),
        ],
        {
          skills: [
            { name: 'go', span: [0, 2] },
            { name: 'Rust', span: [3, 7] },
          ],
          projects: [{ name: 'ledgerly', description: null, url: null, span: [0, 8], facts: [] }],
        },
      ),
      existing,
      hash,
    );
    expect(plan.insertItems).toEqual([]);
    expect(plan.fillItems).toEqual([
      { id: 'item-1', set: { employmentType: 'full_time', header: [0, 10] } },
    ]);
    expect(plan.insertFacts.map((f) => f.text)).toEqual([
      'Wrote public docs for the payments API',
      'Launched the mobile app',
    ]);
    expect(
      plan.insertFacts.every((f) => 'existing' in f.item && f.item.existing === 'item-1'),
    ).toBe(true);
    // The edited fact is matched but keeps its old anchor.
    expect(plan.refreshFactSpans.map((r) => r.id)).toEqual(['f-verified', 'f-never']);
    expect(plan.insertSkills).toEqual([{ name: 'Rust' }]);
    expect(plan.insertProjects).toEqual([]);
    expect(plan.stats).toEqual({ itemsMatched: 1, itemsNew: 0, factsMatched: 3, factsNew: 2 });
  });

  it('never fills a field the user set and never re-anchors a user-authored fact', () => {
    const plan = planMerge(
      imp([vrole({ employer: 'Initech', facts: [vfact('Cut costs')] })]),
      {
        ...empty,
        items: [item({ origin: 'user', employer: 'Initech', location: 'Austin' })],
        facts: [
          {
            id: 'f',
            itemId: 'item-1',
            text: 'Cut costs',
            textHash: hash('cut costs'),
            origin: 'user',
            userEditedAt: null,
          },
        ],
      },
      hash,
    );
    expect(plan.fillItems).toEqual([]);
    expect(plan.refreshFactSpans).toEqual([]);
    expect(plan.insertFacts).toEqual([]);
  });
});
