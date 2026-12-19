import { describe, expect, it } from 'vitest';
import type { CitableFact } from '../provenance/types.js';
import { checkBrief, type BriefSource } from './brief.js';
import { checkStories, storyText, type DraftStory } from './stories.js';

const ITEM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ITEM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const F1 = '11111111-1111-4111-8111-111111111111';
const F2 = '22222222-2222-4222-8222-222222222222';
const F3 = '33333333-3333-4333-8333-333333333333';

const facts: CitableFact[] = [
  {
    id: F1,
    itemId: ITEM_A,
    text: 'Reduced checkout API p95 latency by 40% by adding a Redis cache',
  },
  {
    id: F2,
    itemId: ITEM_A,
    text: 'Wrote the incident runbook used by the payments on-call rotation',
  },
  { id: F3, itemId: ITEM_B, text: 'Migrated 12 services from Jenkins to GitHub Actions' },
];
const ctx = {
  facts,
  roles: [
    { itemId: ITEM_A, title: 'Backend Engineer', employer: 'Acme' },
    { itemId: ITEM_B, title: 'Platform Engineer', employer: 'Initech' },
  ],
  postingTerms: ['Kubernetes', 'Redis'],
  bannedPhrases: ['rockstar'],
};

const story = (over: Partial<DraftStory> = {}): DraftStory => ({
  itemId: ITEM_A,
  title: 'Cutting checkout latency',
  competencies: ['ownership', 'technical_depth', 'not_a_competency'],
  situation: [{ text: 'At Acme the checkout API was slow.', factIds: [F1] }],
  task: [],
  action: [{ text: 'I added a Redis cache in front of the checkout API.', factIds: [F1] }],
  result: [{ text: 'Checkout p95 latency fell by 40%.', factIds: [F1] }],
  ...over,
});

describe('checkStories (T-601 §5.3, AC 1)', () => {
  it('keeps a supported story, cites facts and filters competencies', () => {
    const out = checkStories([story()], ctx);
    expect(out.stories).toHaveLength(1);
    const s = out.stories[0];
    expect(s?.factIds).toEqual([F1]);
    expect(s?.competencies).toEqual(['ownership', 'technical_depth']);
    expect(s === undefined ? '' : storyText(s)).toContain('Redis cache');
  });

  it('drops an uncited sentence', () => {
    const out = checkStories(
      [story({ situation: [{ text: 'The team was under pressure.', factIds: [] }] })],
      ctx,
    );
    expect(out.stories[0]?.situation).toEqual([]);
    expect(out.issues.some((i) => i.code === 'uncited')).toBe(true);
  });

  it('drops a sentence citing a fact from another role', () => {
    const out = checkStories(
      [story({ action: [{ text: 'I migrated 12 services to GitHub Actions.', factIds: [F3] }] })],
      ctx,
    );
    expect(out.stories).toHaveLength(0);
    expect(out.issues.some((i) => i.code === 'cross_role_citation')).toBe(true);
  });

  it('drops an invented number', () => {
    const out = checkStories(
      [story({ result: [{ text: 'Checkout latency fell by 65%.', factIds: [F1] }] })],
      ctx,
    );
    expect(out.stories[0]?.result).toEqual([]);
    expect(out.issues.some((i) => i.code === 'invented_number')).toBe(true);
  });

  it('drops a story whose action is empty after checks', () => {
    const out = checkStories(
      [story({ action: [{ text: 'I deployed Kubernetes across 30 clusters.', factIds: [F1] }] })],
      ctx,
    );
    expect(out.stories).toHaveLength(0);
    expect(out.droppedStories).toBe(1);
  });

  it('replaces a title with an unsupported posting term or number', () => {
    const out = checkStories([story({ title: 'Kubernetes rollout for 30 teams' })], ctx);
    expect(out.stories[0]?.title).toBe('Backend Engineer');
  });

  it('drops a story for an unknown item and a duplicate fact set', () => {
    const out = checkStories(
      [
        story(),
        story({ title: 'Same facts again' }),
        story({ itemId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }),
      ],
      ctx,
    );
    expect(out.stories).toHaveLength(1);
    expect(out.droppedStories).toBe(2);
  });

  it('never keeps a story without fact ids', () => {
    const out = checkStories(
      [
        story(),
        story({
          itemId: ITEM_B,
          action: [
            { text: 'I migrated 12 services from Jenkins to GitHub Actions.', factIds: [F3] },
          ],
          situation: [],
          result: [],
        }),
      ],
      ctx,
    );
    for (const s of out.stories) expect(s.factIds.length).toBeGreaterThan(0);
  });
});

const sources: BriefSource[] = [
  {
    id: 's1',
    kind: 'posting',
    text: 'Globex builds payment infrastructure for 4,000 online merchants. The platform team runs Kubernetes on AWS. Our CEO Jane Smith started the company in Chicago.',
  },
  {
    id: 's6',
    kind: 'company',
    text: 'Globex. Domain globex.example. Industry: Fintech. Size: 201-500.',
  },
];
const bctx = { sources, postingTerms: ['Kubernetes', 'AWS'], userNameParts: ['Sam', 'Rivera'] };

describe('checkBrief (T-601 §7.3, AC 2)', () => {
  const ok = {
    text: 'Globex builds payment infrastructure for online merchants.',
    sourceIds: ['s1'],
    topic: 'product' as const,
  };
  const ok2 = {
    text: 'The platform team runs Kubernetes on AWS.',
    sourceIds: ['s1'],
    topic: 'stack' as const,
  };

  it('keeps supported claims, each with a source', () => {
    const out = checkBrief([ok, ok2], bctx);
    expect(out.status).toBe('ready');
    expect(out.claims).toHaveLength(2);
    for (const c of out.claims) expect(c.sourceIds.length).toBeGreaterThan(0);
  });

  it('drops a claim with no source or an unknown source', () => {
    const out = checkBrief([ok, ok2, { ...ok, sourceIds: [] }, { ...ok, sourceIds: ['s9'] }], bctx);
    expect(out.claims).toHaveLength(2);
    expect(out.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['uncited', 'unknown_fact']),
    );
  });

  it('drops a number or a name the sources do not contain', () => {
    const out = checkBrief(
      [
        ok,
        ok2,
        { text: 'Globex serves 9,000 merchants.', sourceIds: ['s1'], topic: 'product' },
        { text: 'Globex recently partnered with Stripe.', sourceIds: ['s1'], topic: 'other' },
      ],
      bctx,
    );
    expect(out.claims.map((c) => c.text)).toEqual([ok.text, ok2.text]);
  });

  it('drops links, people and the user', () => {
    const out = checkBrief(
      [
        ok,
        ok2,
        { text: 'See https://globex.example for more.', sourceIds: ['s1'], topic: 'other' },
        {
          text: 'CEO Jane Smith started the company in Chicago.',
          sourceIds: ['s1'],
          topic: 'team',
        },
        { text: 'Sam would fit the platform team.', sourceIds: ['s1'], topic: 'team' },
      ],
      bctx,
    );
    expect(out.claims).toHaveLength(2);
    expect(
      out.issues.filter(
        (i) => i.detail === 'link' || i.detail === 'person' || i.detail === 'user_name',
      ),
    ).toHaveLength(3);
  });

  it('is thin with fewer than two claims', () => {
    const out = checkBrief([ok], bctx);
    expect(out.status).toBe('thin');
    expect(out.claims).toEqual([]);
  });
});
