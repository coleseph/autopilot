/**
 * T-894 part 4 on real Postgres: the worker pass of board confirmation. A board somebody added is
 * confirmed when the company's own front page links to it (the address the user typed is never
 * asked); a staff decision gets its jobs moved; a domain_link board loses the confirmation only
 * when the page definitely does not link to it; staff and import confirmations are never removed;
 * a board staff withdrew is never checked; an unconfirmed board nobody has is retired and comes back.
 */
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { createDiscoveryRuntime, type Transport, type TransportRequest } from '@autopilot/sources';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { originIt } from '@autopilot/observability/testing';
import { runBoardConfirmation } from './board-confirmation.js';

const it = originIt(vitestIt);
const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';

describe.skipIf(DATABASE_URL === undefined)('T-894 the board confirmation pass', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  /** The front page of each company's own domain. */
  const pages = new Map<string, string>();
  const requested: string[] = [];
  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T>(text, values)).rows;

  const transport: Transport = (req: TransportRequest) => {
    const { hostname, pathname } = req.url;
    requested.push(`${hostname}${pathname}`);
    const text = pathname === '/robots.txt' ? '' : (pages.get(hostname) ?? null);
    const status = pathname === '/robots.txt' ? 404 : text === null ? 404 : 200;
    return Promise.resolve({
      status,
      headers: { 'content-type': pathname === '/robots.txt' ? 'text/plain' : 'text/html' },
      body: Readable.from([Buffer.from(text ?? '')]),
    });
  };
  const runtime = () =>
    createDiscoveryRuntime({
      userAgent: UA,
      transport,
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
      hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
    });
  const link = (slug: string) =>
    `<html><a href="https://boards.greenhouse.io/${slug}">Jobs</a></html>`;

  async function registryCompany(name: string, domain: string): Promise<string> {
    const r = await q<{ id: string }>(
      'INSERT INTO companies (name, normalized_name, domain) VALUES ($1, $2, $3) RETURNING id',
      [name, name.toLowerCase(), domain],
    );
    return r[0]?.id ?? '';
  }
  async function board(slug: string, via: string | null, people = 1, ageDays = 0): Promise<string> {
    const c = await q<{ id: string }>(
      'INSERT INTO companies (name, normalized_name) VALUES ($1, $2) RETURNING id',
      [slug, slug],
    );
    const b = await q<{ id: string }>(
      `INSERT INTO company_boards (company_id, ats, slug, confirmed_via, discovered_via, created_at)
       VALUES ($1, 'greenhouse', $2, $3, 'user', now() - make_interval(days => $4)) RETURNING id`,
      [c[0]?.id, slug, via, ageDays],
    );
    for (let i = 0; i < people; i += 1) {
      const u = await q<{ id: string }>(
        `INSERT INTO users (workos_user_id, email, status) VALUES ($1, $2, 'active') RETURNING id`,
        [`w-${randomUUID()}`, `${randomUUID()}@x.test`],
      );
      await q('INSERT INTO user_boards (user_id, board_id) VALUES ($1, $2)', [u[0]?.id, b[0]?.id]);
    }
    return b[0]?.id ?? '';
  }
  const via = async (id: string) =>
    (
      await q<{ v: string | null }>('SELECT confirmed_via AS v FROM company_boards WHERE id = $1', [
        id,
      ])
    )[0]?.v;
  const aged = (id: string) =>
    q("UPDATE company_boards SET confirm_checked_at = now() - interval '8 days' WHERE id = $1", [
      id,
    ]);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-894 AC 4: a board the company front page links to is confirmed once, and checked again after a week', async () => {
    const real = await registryCompany('Linkco', 'linkco.example');
    pages.set('linkco.example', link('linkco'));
    const id = await board('linkco', null);
    const r = await runBoardConfirmation(data, runtime());
    expect(r.confirmed).toBe(1);
    expect(await via(id)).toBe('domain_link');
    expect(
      (await q<{ c: string }>('SELECT company_id AS c FROM company_boards WHERE id = $1', [id]))[0]
        ?.c,
    ).toBe(real);
    const before = requested.length;
    await runBoardConfirmation(data, runtime());
    expect(requested.length).toBe(before);
  });

  it('T-894 AC 4: a board the page does not link to stays hidden and is not asked again before a week', async () => {
    await registryCompany('Nolink', 'nolink.example');
    pages.set('nolink.example', link('somebody-else'));
    const id = await board('nolink', null);
    await runBoardConfirmation(data, runtime());
    expect(await via(id)).toBeNull();
    const before = requested.length;
    await runBoardConfirmation(data, runtime());
    expect(requested.length).toBe(before);
  });

  it('T-894 AC 4: the weekly check withdraws a domain_link board whose link is gone, and keeps staff and import boards', async () => {
    await registryCompany('Lapsed', 'lapsed.example');
    pages.set('lapsed.example', link('elsewhere'));
    const lapsed = await board('lapsed', 'domain_link');
    const staff = await board('lapsed-staff', 'staff');
    const imported = await board('lapsed-import', 'import');
    for (const id of [lapsed, staff, imported]) await aged(id);
    const r = await runBoardConfirmation(data, runtime());
    expect(r.withdrawn).toBe(1);
    expect(await via(lapsed)).toBeNull();
    expect(await via(staff)).toBe('staff');
    expect(await via(imported)).toBe('import');
  });

  it('T-894 AC 4: a refusal or an error proves nothing: the board keeps its confirmation', async () => {
    await registryCompany('Quiet', 'quiet.example');
    // No page for the host: the fetch answers 404, which is "unreachable", not "no link".
    const id = await board('quiet', 'domain_link');
    await aged(id);
    const r = await runBoardConfirmation(data, runtime());
    expect(r.withdrawn).toBe(0);
    expect(await via(id)).toBe('domain_link');
  });

  it('T-894 AC 4: a board staff withdrew is never checked, even with the link on the front page', async () => {
    await registryCompany('Blocked', 'blocked.example');
    pages.set('blocked.example', link('blocked'));
    const id = await board('blocked', null);
    await q('UPDATE company_boards SET confirm_blocked_at = now() WHERE id = $1', [id]);
    const before = requested.length;
    await runBoardConfirmation(data, runtime());
    expect(await via(id)).toBeNull();
    expect(requested.slice(before).some((r) => r.startsWith('blocked.example'))).toBe(false);
  });

  it('T-894 AC 4: a staff decision gets its jobs moved by the worker', async () => {
    const id = await board('staffed', null);
    const job = await q<{ id: string }>(
      `INSERT INTO jobs (title, company_id, board_id, terms_flags)
       SELECT 'Engineer', company_id, id, $2::jsonb FROM company_boards WHERE id = $1 RETURNING id`,
      [id, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    const target = await registryCompany('Staffed Real', 'staffed-real.example');
    await q(
      `UPDATE company_boards SET confirm_company_id = $2, confirmed_via = 'staff', confirm_pending_at = now()
        WHERE id = $1`,
      [id, target],
    );
    const r = await runBoardConfirmation(data, runtime());
    expect(r.applied).toBe(1);
    expect(
      (await q<{ c: string }>('SELECT company_id AS c FROM jobs WHERE id = $1', [job[0]?.id]))[0]
        ?.c,
    ).toBe(target);
    expect(
      (
        await q<{ p: boolean }>(
          'SELECT confirm_pending_at IS NOT NULL AS p FROM company_boards WHERE id = $1',
          [id],
        )
      )[0]?.p,
    ).toBe(false);
  });

  it('T-894 AC 4: a staff confirm to another company renames the company the board left, so an exclusion still covers it', async () => {
    const id = await board('leftco', null);
    const left = (
      await q<{ c: string }>('SELECT company_id AS c FROM company_boards WHERE id = $1', [id])
    )[0]?.c;
    const real = await registryCompany('Realco', 'realco.example');
    // Exactly what support_board_confirm writes: the target stays in confirm_company_id.
    await q(
      `UPDATE company_boards SET confirmed_via = 'staff', confirm_company_id = $2, confirm_pending_at = now() WHERE id = $1`,
      [id, real],
    );
    await runBoardConfirmation(data, runtime());
    expect(
      (await q<{ c: string }>('SELECT company_id AS c FROM company_boards WHERE id = $1', [id]))[0]
        ?.c,
    ).toBe(real);
    expect(
      (
        await q<{ n: string }>('SELECT normalized_name AS n FROM companies WHERE id = $1', [left])
      )[0]?.n,
    ).toBe('realco');
  });

  it('T-894 AC 4: a decision flipped between the read and the apply ends as the last decision says', async () => {
    const id = await board('flipped', null);
    await q(
      `UPDATE company_boards SET confirmed_via = 'staff', confirm_pending_at = now() WHERE id = $1`,
      [id],
    );
    // The pass has read the board as "confirm"; staff then withdraw it before the pass applies it.
    let flipped = false;
    const racing = {
      withSystemTx: (...a: Parameters<DataAccess['withSystemTx']>) => {
        if (!flipped && a[0].reason === 'apply a staff board decision') {
          flipped = true;
          return q(
            `UPDATE company_boards SET confirmed_via = NULL, confirm_blocked_at = now(), confirm_pending_at = now() WHERE id = $1`,
            [id],
          ).then(() => data.withSystemTx(...a));
        }
        return data.withSystemTx(...a);
      },
    } as unknown as DataAccess;
    await runBoardConfirmation(racing, runtime());
    expect(await via(id)).toBeNull();
    expect(
      (
        await q<{ b: boolean }>(
          'SELECT confirm_blocked_at IS NOT NULL AS b FROM company_boards WHERE id = $1',
          [id],
        )
      )[0]?.b,
    ).toBe(true);
  });

  it('T-894 AC 4: one decision that fails does not stop the ones behind it, and the pass says so', async () => {
    const bad = await board('bad-decision', null);
    const good = await board('good-decision', null);
    await q(
      `UPDATE company_boards SET confirmed_via = 'staff', confirm_pending_at = now() - interval '1 hour' WHERE id = $1`,
      [bad],
    );
    await q(
      `UPDATE company_boards SET confirmed_via = 'staff', confirm_pending_at = now() WHERE id = $1`,
      [good],
    );
    const failing = {
      withSystemTx: (...a: Parameters<DataAccess['withSystemTx']>) =>
        a[0].reason === 'apply a staff board decision' && failures === 0 && ++failures
          ? Promise.reject(new Error('boom'))
          : data.withSystemTx(...a),
    } as unknown as DataAccess;
    let failures = 0;
    const r = await runBoardConfirmation(failing, runtime());
    expect(r.failed).toBe(1);
    expect(r.applied).toBe(1);
    const pending = async (b: string) =>
      (
        await q<{ p: boolean }>(
          'SELECT confirm_pending_at IS NOT NULL AS p FROM company_boards WHERE id = $1',
          [b],
        )
      )[0]?.p;
    expect(await pending(good)).toBe(false);
    expect(await pending(bad)).toBe(true);
  });

  it('T-894 AC 4: a board nobody has any more is retired after a week, and adding it again brings it back', async () => {
    const id = await board('unclaimed', null, 0, 8);
    const fresh = await board('unclaimed-new', null, 0, 1);
    const r = await runBoardConfirmation(data, runtime());
    expect(r.retired).toBeGreaterThanOrEqual(1);
    const row = async (b: string) =>
      (
        await q<{ reason: string | null }>(
          'SELECT retired_reason AS reason FROM company_boards WHERE id = $1',
          [b],
        )
      )[0]?.reason;
    expect(await row(id)).toBe('unclaimed');
    expect(await row(fresh)).toBeNull();
    const { addUserBoardRow } = await import('@autopilot/db');
    const user = await q<{ id: string }>(
      `INSERT INTO users (workos_user_id, email, status) VALUES ($1, $2, 'active') RETURNING id`,
      [`w-${randomUUID()}`, `${randomUUID()}@x.test`],
    );
    await data.withSystemTx(
      {
        scope: 'discovery',
        reason: 'test',
        trace: (await import('@autopilot/contracts/testing')).testTraceOrigin(),
      },
      (tx) =>
        addUserBoardRow(tx, {
          userId: user[0]?.id ?? '',
          company: 'unclaimed',
          normalizedName: 'unclaimed',
          ats: 'greenhouse',
          slug: 'unclaimed',
        }),
    );
    expect(await row(id)).toBeNull();
  });
});
