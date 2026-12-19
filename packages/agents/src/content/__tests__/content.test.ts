import type { Gateway, LlmResult } from '@autopilot/llm-gateway';
import { describe, expect, it } from 'vitest';
import { DraftSpec } from '../../drafts.js';
import type { KillSwitch } from '../../kill-switch.js';
import { runAgent, type RunStore } from '../../runner.js';
import { ENABLED_CHANNELS } from '../../types.js';
import { blogSlug, exportBlogMarkdown } from '../export.js';
import { eligiblePostFacts, MAX_POST_FACTS, type FactRow } from '../facts.js';
import { contentPlan, type ContentDeps } from '../plan.js';
import { checkPostProvenance } from '../provenance.js';

const F1 = '00000000-0000-4000-8000-000000000001';
const F2 = '00000000-0000-4000-8000-000000000002';
const F3 = '00000000-0000-4000-8000-000000000003';
const FACTS = [
  { id: F1, text: 'Cut p95 checkout latency from 900 ms to 310 ms by caching price lookups.' },
  { id: F2, text: 'Led a team of 4 engineers migrating billing to Postgres in 2025.' },
];
const row = (over: Partial<FactRow> = {}): FactRow => ({
  id: F1,
  text: 'A fact.',
  isPublic: true,
  neverUse: false,
  userVerifiedAt: new Date('2026-12-01T00:00:00Z'),
  ...over,
});
const pad = (s: string) =>
  `${s} ${'We measured it, shipped it and wrote down what we learned. '.repeat(5)}`;
const GOOD = {
  title: null,
  body: pad('I cut p95 checkout latency from 900 ms to 310 ms by caching price lookups.'),
  factIds: [F1],
};

describe('eligiblePostFacts', () => {
  it('keeps only verified, public, not never-use facts with text', () => {
    const rows = [
      row({ id: 'a' }),
      row({ id: 'b', isPublic: false }),
      row({ id: 'c', neverUse: true }),
      row({ id: 'd', userVerifiedAt: null }),
      row({ id: 'e', text: '   ' }),
      row({ id: 'f', text: null }),
    ];
    expect(eligiblePostFacts(rows).map((f) => f.id)).toEqual(['a']);
  });
  it('caps how many facts reach the prompt', () => {
    const rows = Array.from({ length: 30 }, (_, i) => row({ id: `id${String(i)}` }));
    expect(eligiblePostFacts(rows)).toHaveLength(MAX_POST_FACTS);
  });
});

describe('checkPostProvenance', () => {
  const check = (
    over: Partial<typeof GOOD> = {},
    banned: string[] = [],
    platform = 'linkedin' as const,
  ) => checkPostProvenance({ ...GOOD, ...over }, platform, FACTS, banned);

  it('accepts a post whose numbers and citations come from the facts', () => {
    expect(check()).toEqual([]);
  });
  it('rejects a cited fact that was not supplied, and a post that cites nothing', () => {
    expect(check({ factIds: [F3] })).toContain('unknown_fact');
    expect(check({ factIds: [] })).toContain('no_facts_cited');
  });
  it('rejects a number the cited facts do not contain (no invented metrics)', () => {
    expect(check({ body: pad('I cut latency by 70% and saved $2M.') })).toContain(
      'unsupported_number',
    );
    // a number from a fact that was supplied but not cited is still unsupported
    expect(check({ body: pad('I led a team of 4 engineers.'), factIds: [F1] })).toContain(
      'unsupported_number',
    );
    expect(check({ body: pad('I led a team of 4 engineers.'), factIds: [F2] })).toEqual([]);
  });
  it('rejects links, addresses and mentions the facts do not contain', () => {
    expect(check({ body: pad('Read more at https://evil.example/x') })).toContain(
      'unsupported_link',
    );
    expect(check({ body: pad('Thanks @someone') })).toContain('unsupported_link');
    expect(check({ body: pad('Mail me: me@example.com.') })).toContain('unsupported_link');
  });
  it('enforces banned phrases, length, hashtags and the blog title', () => {
    expect(check({}, ['checkout latency'])).toContain('banned_phrase');
    expect(check({ body: 'short' })).toContain('too_short');
    expect(check({ body: 'x'.repeat(3_001) })).toContain('too_long');
    expect(check({ body: `${GOOD.body} #a #b #c #d` })).toContain('too_many_hashtags');
    expect(check({ body: 'y'.repeat(1_600), title: null }, [], 'blog' as never)).toContain(
      'missing_title',
    );
  });
  it('is linear on hostile input', () => {
    const started = Date.now();
    checkPostProvenance(
      { title: null, body: `${'1'.repeat(200_000)} ${'@'.repeat(200_000)}`, factIds: [F1] },
      'linkedin',
      FACTS,
      [],
    );
    expect(Date.now() - started).toBeLessThan(1_500);
  });
});

function gatewayReturning(output: unknown, seen: unknown[] = []): Gateway {
  return {
    run: (_route, _ctx, input) => {
      seen.push(input);
      return Promise.resolve({
        output,
        cacheHit: false,
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
        costUsdMicros: 5_000,
        promptVersion: 'draft-post@test',
      } as LlmResult<never>);
    },
  };
}

function memoryStore() {
  const drafts: unknown[] = [];
  const ended: string[] = [];
  const store: RunStore = {
    createRun: () => Promise.resolve({ runId: 'run-1', existing: false }),
    createPendingAction: (_u, _r, d) => {
      drafts.push(d);
      return Promise.resolve(`action-${String(drafts.length)}`);
    },
    endRun: (_u, _r, status) => {
      ended.push(status);
      return Promise.resolve();
    },
  };
  return { store, drafts, ended };
}
const killSwitch: KillSwitch = { isKilled: () => Promise.resolve(false) };
const start = { userId: 'u1', sessionId: 's1' };

function deps(gateway: Gateway, rows: FactRow[]): ContentDeps {
  return {
    gateway,
    loadFacts: () => Promise.resolve(rows),
    loadBannedPhrases: () => Promise.resolve(['synergy']),
  };
}
const ROWS = [
  row({ id: F1, text: FACTS[0]?.text ?? '' }),
  row({ id: F2, text: FACTS[1]?.text ?? '' }),
];

describe('content plan', () => {
  it('turns a valid generation into one pending copy-channel draft that cites its facts (AC 1)', async () => {
    const { store, drafts, ended } = memoryStore();
    const seen: unknown[] = [];
    const out = await runAgent(
      contentPlan(
        { platform: 'linkedin', angle: 'faster checkout' },
        deps(gatewayReturning(GOOD, seen), ROWS),
      ),
      start,
      { store, killSwitch },
    );
    expect(out.status).toBe('completed');
    expect(out.actionIds).toEqual(['action-1']);
    expect(ended).toEqual(['completed']);
    const draft = DraftSpec.parse(drafts[0]);
    expect(draft).toMatchObject({ kind: 'post', channel: 'copy', factIds: [F1] });
    expect(seen[0]).toMatchObject({ platform: 'linkedin', bannedPhrases: ['synergy'] });
  });

  it('only ever uses the copy channel, so no social API is called (AC 2)', async () => {
    const { store, drafts } = memoryStore();
    await runAgent(
      contentPlan({ platform: 'linkedin', angle: 'x' }, deps(gatewayReturning(GOOD), ROWS)),
      start,
      { store, killSwitch },
    );
    const channel = (drafts[0] as { channel: 'copy' }).channel;
    expect(channel).toBe('copy');
    expect(ENABLED_CHANNELS.has(channel)).toBe(true);
    expect(ENABLED_CHANNELS.has('linkedin_share')).toBe(false);
  });

  it('keeps private, unverified and never-use facts out of the prompt', async () => {
    const { store } = memoryStore();
    const seen: { facts: { id: string }[] }[] = [];
    const rows = [...ROWS, row({ id: F3, text: 'Secret salary 200000', isPublic: false })];
    await runAgent(
      contentPlan({ platform: 'linkedin', angle: 'x' }, deps(gatewayReturning(GOOD, seen), rows)),
      start,
      { store, killSwitch },
    );
    expect(seen[0]?.facts.map((f) => f.id)).toEqual([F1, F2]);
  });

  it('a post with an invented number fails the run and creates no draft', async () => {
    const { store, drafts, ended } = memoryStore();
    const bad = { ...GOOD, body: pad('I cut latency by 70% and doubled revenue.') };
    const out = await runAgent(
      contentPlan({ platform: 'linkedin', angle: 'x' }, deps(gatewayReturning(bad), ROWS)),
      start,
      { store, killSwitch },
    );
    expect(out.status).toBe('failed');
    expect(drafts).toHaveLength(0);
    expect(ended).toEqual(['failed']);
  });

  it('refuses to draft from fewer than two public facts, without calling the model', async () => {
    const { store, drafts } = memoryStore();
    const seen: unknown[] = [];
    const out = await runAgent(
      contentPlan(
        { platform: 'linkedin', angle: 'x' },
        deps(gatewayReturning(GOOD, seen), [ROWS[0] as FactRow]),
      ),
      start,
      { store, killSwitch },
    );
    expect(out.status).toBe('failed');
    expect(seen).toHaveLength(0);
    expect(drafts).toHaveLength(0);
  });

  it('a blog draft carries its title as the subject', async () => {
    const { store, drafts } = memoryStore();
    const blog = {
      title: 'How we cut checkout latency',
      body: pad('y'.repeat(1_500)).replace(/y+/, 'I cut it from 900 ms to 310 ms.'),
      factIds: [F1],
    };
    blog.body += ' '.repeat(1) + 'x'.repeat(1_500);
    const out = await runAgent(
      contentPlan({ platform: 'blog', angle: 'x' }, deps(gatewayReturning(blog), ROWS)),
      start,
      { store, killSwitch },
    );
    expect(out.status).toBe('completed');
    expect(drafts[0]).toMatchObject({ subject: 'How we cut checkout latency' });
  });
});

describe('blog export', () => {
  it('writes a draft Markdown file whose title cannot escape the front matter', () => {
    const out = exportBlogMarkdown({
      title: 'Hello: "world"\n---\ninjected: true',
      body: '  ## Body\n\ntext  ',
      date: new Date('2026-12-19T10:00:00Z'),
    });
    expect(out.path).toBe('posts/2026-12-19-hello-world-injected-true.md');
    expect(out.content.split('\n').slice(0, 5)).toEqual([
      '---',
      'title: "Hello: \\"world\\"\\n---\\ninjected: true"',
      'date: 2026-12-19',
      'draft: true',
      '---',
    ]);
    expect(out.content.endsWith('## Body\n\ntext\n')).toBe(true);
  });
  it('makes safe slugs', () => {
    expect(blogSlug('../../etc/passwd')).toBe('etc-passwd');
    expect(blogSlug('!!!')).toBe('post');
    expect(blogSlug('a'.repeat(200))).toHaveLength(80);
  });
});
