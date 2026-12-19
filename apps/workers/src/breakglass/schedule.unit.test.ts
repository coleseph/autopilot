import { describe, expect, it } from 'vitest';
import {
  createCloudWatchPgauditSource,
  createLambdaReviewBroker,
  runBreakglassReviews,
  type DueReview,
  type ReviewBroker,
} from './schedule.js';
import type { ReviewInput, ReviewResult } from './review.js';

const due = (id: string, overdue = false): DueReview => ({
  id,
  incidentId: 'INC-1042',
  requesterId: 'r',
  windowFrom: 1_000,
  windowTo: 2_000,
  overdue,
});
const ok: ReviewResult = {
  statements: 1,
  usersNotified: 0,
  findings: { bulkReads: [], nonReads: 0, unparsed: 0 },
  needsHuman: false,
};

function run(items: DueReview[], failIds: string[] = []) {
  const marked: string[] = [];
  const pages: string[] = [];
  const inputs: ReviewInput[] = [];
  const broker: ReviewBroker = {
    dueReviews: () => Promise.resolve(items),
    markReviewed: (id) => {
      marked.push(id);
      return Promise.resolve();
    },
  };
  const summary = runBreakglassReviews({
    broker,
    review: (input) => {
      inputs.push(input);
      return failIds.includes(input.requestId)
        ? Promise.reject(new Error('logs behind'))
        : Promise.resolve(ok);
    },
    page: (m) => pages.push(m),
  });
  return { summary, marked, pages, inputs };
}

describe('scheduled break-glass review', () => {
  it('reviews each due session over its own window and marks it afterwards', async () => {
    const r = run([due('a'), due('b')]);
    expect(await r.summary).toEqual({ due: 2, reviewed: 2, failed: 0 });
    expect(r.marked).toEqual(['a', 'b']);
    expect(r.inputs[0]?.window).toEqual({ from: new Date(1_000), to: new Date(2_000) });
    expect(r.pages).toEqual([]);
  });

  it('leaves a failed session unmarked, carries on, and pages only once it is overdue', async () => {
    const r = run([due('a'), due('b', true), due('c')], ['a', 'b']);
    expect(await r.summary).toEqual({ due: 3, reviewed: 1, failed: 2 });
    expect(r.marked).toEqual(['c']);
    expect(r.pages).toHaveLength(1);
    expect(r.pages[0]).toContain('b');
    expect(r.pages[0]).toContain('overdue');
  });

  it('does nothing when no session is due', async () => {
    const r = run([]);
    expect(await r.summary).toEqual({ due: 0, reviewed: 0, failed: 0 });
  });
});

describe('CloudWatch pgaudit source', () => {
  it('asks for the break-glass login only, with the export-lag margin, and reports how far logs reach', async () => {
    const queries: unknown[] = [];
    const source = createCloudWatchPgauditSource({
      filterEvents: (q) => {
        queries.push(q);
        return Promise.resolve([{ message: 'line 1', timestamp: 1_500 }]);
      },
      newestEventTime: () => Promise.resolve(9_000_000),
    });
    const out = await source.fetch({ from: new Date(1_000), to: new Date(2_000) });
    expect(out.lines).toEqual(['line 1']);
    expect(out.coveredUntil).toEqual(new Date(9_000_000));
    expect(queries[0]).toMatchObject({
      startTime: 1_000,
      filterPattern: '"autopilot_breakglass_login"',
    });
    const empty = createCloudWatchPgauditSource({
      filterEvents: () => Promise.resolve([]),
      newestEventTime: () => Promise.resolve(null),
    });
    expect((await empty.fetch({ from: new Date(1), to: new Date(2) })).coveredUntil).toEqual(
      new Date(0),
    );
  });
});

describe('Lambda review broker port', () => {
  const row = {
    id: 'a',
    incidentId: 'INC-1042',
    requesterId: 'r',
    windowFrom: 1,
    windowTo: 2,
    overdue: false,
  };
  it('parses the due list strictly and fails on an error or a malformed answer', async () => {
    const good = createLambdaReviewBroker(() => Promise.resolve({ ok: true, value: [row] }));
    expect(await good.dueReviews()).toEqual([row]);
    const refused = createLambdaReviewBroker(() =>
      Promise.resolve({ ok: false, reason: 'invalid' }),
    );
    await expect(refused.dueReviews()).rejects.toThrow();
    const bad = createLambdaReviewBroker(() =>
      Promise.resolve({ ok: true, value: [{ ...row, windowFrom: 'x' }] }),
    );
    await expect(bad.dueReviews()).rejects.toThrow();
  });
  it('treats an already reviewed mark as done and any other refusal as a failure', async () => {
    const sent: unknown[] = [];
    const reply = (reason: string | null) =>
      createLambdaReviewBroker((p) => {
        sent.push(p);
        return Promise.resolve(reason === null ? { ok: true, value: null } : { ok: false, reason });
      });
    await reply(null).markReviewed('a');
    await reply('already_reviewed').markReviewed('a');
    await expect(reply('not_ended').markReviewed('a')).rejects.toThrow('not_ended');
    expect(sent[0]).toEqual({ op: 'mark_reviewed', id: 'a' });
  });
});
