/**
 * The crawl board routes with a made-up environment: what the page says for each state of a board, what
 * each refusal of an action looks like, and which database errors become which status.
 */
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import type { CrawlActionResult, CrawlBoardState } from '@autopilot/db/support';
import { registerCrawlBoard } from './crawl-board.js';
import type { AdminEnv } from './env.js';

type Handler = (req: unknown, reply: unknown) => Promise<unknown>;
type Answer = { status: number; body?: string };

const base: CrawlBoardState = {
  boardId: '11111111-1111-4111-8111-111111111111',
  ats: 'greenhouse',
  slug: 'acme',
  hostKey: null,
  lane: null,
  health: null,
  failureCount: 0,
  lastCheckedAt: null,
  readOkAt: null,
  failReason: null,
  failingSince: null,
  pausedReason: null,
  pausedUntil: null,
  retiredAt: null,
  retiredBy: null,
  retiredReason: null,
  openJobs: 4,
  siblings: 2,
};

function setup(tx: Record<string, unknown>, csrf = true) {
  const routes = new Map<string, Handler>();
  const app = {
    get: (p: string, h: Handler) => routes.set(`GET ${p}`, h),
    post: (p: string, h: Handler) => routes.set(`POST ${p}`, h),
  } as unknown as FastifyInstance;
  const env = {
    guard: () =>
      Promise.resolve({ session: { csrf: 'c' }, staff: { email: 'a@b', role: 'admin' } }),
    csrfOk: () => csrf,
    deny: (_r: unknown, status = 403): Answer => ({ status }),
    send: (_r: unknown, status: number, body: string): Answer => ({ status, body }),
    supportTx: (_c: unknown, fn: (t: unknown) => Promise<unknown>) => fn(tx),
  } as unknown as AdminEnv;
  registerCrawlBoard(app, env);
  const call = (route: string, req: { query?: unknown; body?: unknown }) =>
    (routes.get(route) as Handler)(req, {}) as Promise<Answer>;
  return { call };
}

const form = (over: Record<string, unknown> = {}) => ({
  id: base.boardId,
  ats: 'greenhouse',
  lookup: 'acme',
  ticketRef: 'SUP-1',
  _csrf: 'c',
  ...over,
});

describe('the crawl board page', () => {
  it('shows the search alone, a missing board in words, and refuses a query that is too long', async () => {
    const { call } = setup({ findCrawlBoard: () => Promise.resolve(null) });
    expect((await call('GET /crawl/board', { query: {} })).body).not.toContain('No such board.');
    expect(
      (await call('GET /crawl/board', { query: { ats: 'greenhouse', slug: 'x' } })).body,
    ).toContain('No such board.');
    expect((await call('GET /crawl/board', { query: { ats: 'x'.repeat(41) } })).status).toBe(400);
  });

  it('offers the actions that fit the state of the board', async () => {
    const view = async (b: Partial<CrawlBoardState>) =>
      (
        await setup({ findCrawlBoard: () => Promise.resolve({ ...base, ...b }) }).call(
          'GET /crawl/board',
          { query: { ats: 'greenhouse', slug: 'acme' } },
        )
      ).body as string;
    const plain = await view({ health: 'ok', hostKey: 'h', lane: 'ats_feed' });
    expect(plain).toContain('Recheck now');
    expect(plain).toContain('Retire (4 open jobs; 2 sibling boards');
    const paused = await view({
      pausedUntil: new Date('2027-02-01T00:00:00Z'),
      pausedReason: 'operator',
      failReason: 'http_5xx',
      failingSince: new Date('2027-01-01T00:00:00Z'),
    });
    expect(paused).toContain('Lift the pause first');
    expect(paused).not.toContain('Recheck now');
    expect(
      await view({ retiredAt: new Date('2027-01-01T00:00:00Z'), retiredBy: 'operator' }),
    ).toContain('Restore');
    expect(await view({ retiredAt: new Date('2027-01-01T00:00:00Z'), retiredBy: null })).toContain(
      'before T-828',
    );
  });
});

describe('the four actions', () => {
  const run = (route: string, result: CrawlActionResult | Error, body = form(), csrf = true) => {
    const fn = () => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result));
    const { call } = setup(
      {
        findCrawlBoard: () => Promise.resolve(base),
        recheckCrawlBoard: fn,
        pauseCrawlBoard: fn,
        retireCrawlBoard: fn,
        restoreCrawlBoard: fn,
      },
      csrf,
    );
    return call(route, { body });
  };

  it('says what each answer means, and a missing board is a 404', async () => {
    expect((await run('POST /crawl/board/recheck', 'done')).body).toContain('Done.');
    expect((await run('POST /crawl/board/recheck', 'paused')).body).toContain('is paused');
    expect((await run('POST /crawl/board/recheck', 'retired')).body).toContain('is retired');
    expect((await run('POST /crawl/board/restore', 'not_operator')).body).toContain(
      'not retired by an operator',
    );
    expect((await run('POST /crawl/board/recheck', 'missing')).status).toBe(404);
  });

  it('refuses a missing CSRF token, a bad body, and maps the database errors', async () => {
    expect((await run('POST /crawl/board/recheck', 'done', form(), false)).status).toBe(400);
    expect((await run('POST /crawl/board/pause', 'done', form({ days: '5' }))).status).toBe(400);
    expect((await run('POST /crawl/board/pause', 'done', form({ days: '30' }))).status).toBe(200);
    expect((await run('POST /crawl/board/retire', 'done', form({ slug: 'acme' }))).status).toBe(
      200,
    );
    const err = (code: string, message = 'x') =>
      Object.assign(new Error('x'), { cause: { code, message } });
    expect((await run('POST /crawl/board/retire', err('23514'), form({ slug: 'z' }))).status).toBe(
      400,
    );
    expect(
      (
        await run(
          'POST /crawl/board/recheck',
          err('42501', 'too many crawl.recheck decisions this hour'),
        )
      ).status,
    ).toBe(429);
    // A disabled administrator is refused, not told to wait.
    expect(
      (await run('POST /crawl/board/recheck', err('42501', 'an active administrator is required')))
        .status,
    ).toBe(403);
    await expect(run('POST /crawl/board/recheck', err('XX000'))).rejects.toThrow('x');
  });
});
