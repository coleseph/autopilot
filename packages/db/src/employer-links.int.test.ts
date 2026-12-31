/**
 * T-967 part 2a (docs/design/T-967.md D2 to D4), real Postgres: the pasted link is stored with its limits
 * under the employer login, and the worker's three definers decide before any board row is written.
 */
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { DATABASE_URL, loginDatabase } from './__tests__/db.js';
import { ids, TRACE } from './__tests__/employer-world.js';
import { useClaimsWorld } from './__tests__/claims-world.js';
import {
  claimLinkRequests,
  employerLinkCreate,
  linkAuthorize,
  linkDecide,
} from './employer-links.js';
import { withSystemTx } from './tx.js';
import { testTraceOrigin } from '@autopilot/contracts/testing';

describe.skipIf(DATABASE_URL === undefined)('T-967 pasted links', () => {
  const w = useClaimsWorld();
  const { world, owner, recruiter, ownerB } = w;
  const create = (url: string, run = owner()) => run((tx) => employerLinkCreate(tx, url, TRACE));
  const worker = async <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(
      await loginDatabase(world.tdb, 'worker'),
      { scope: 'employer_link', reason: 'test', trace: testTraceOrigin() },
      fn,
    );
  const count = async (table: string) =>
    Number(
      (await world.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n,
    );

  it('T-967 D2: an owner or recruiter stores an https link and gets an answer; nothing else is accepted', async () => {
    const a = await create('https://boards.greenhouse.io/acme');
    expect(a.kind).toBe('queued');
    expect((await create('https://careers.acme.test/jobs', recruiter())).kind).toBe('queued');
    for (const bad of [
      'http://careers.acme.test',
      'https://user:pw@careers.acme.test/x',
      'https://acme.test/ a',
      `https://acme.test/${'a'.repeat(2100)}`,
    ])
      expect((await create(bad)).kind).toBe('invalid_url');
    await w.world.admin.query(
      `UPDATE employer_orgs SET verification_status = 'pending' WHERE id = $1`,
      [ids.orgA],
    );
    await expect(create('https://acme.test/x')).rejects.toBeTruthy();
    const audit = await world.admin.query(
      `SELECT 1 FROM employer_audit_events WHERE action = 'employer_link.request'`,
    );
    expect(audit.rowCount).toBe(2);
  });

  it('T-967: at most five open requests and twenty a day for one organisation', async () => {
    for (let i = 0; i < 5; i += 1)
      expect((await create(`https://acme.test/${String(i)}`)).kind).toBe('queued');
    expect((await create('https://acme.test/six')).kind).toBe('too_many_open');
    await world.admin.query(
      `UPDATE employer_link_requests SET status = 'refused', terminal_at = now() WHERE org_id = $1`,
      [ids.orgA],
    );
    for (let i = 0; i < 15; i += 1)
      await world.admin.query(
        `INSERT INTO employer_link_requests (org_id, created_by, url, status, terminal_at) VALUES ($1, $2, 'https://acme.test/x', 'failed', now())`,
        [ids.orgA, ids.a1],
      );
    expect((await create('https://acme.test/late')).kind).toBe('daily_cap');
    expect((await create('https://other.test/ok', ownerB())).kind).toBe('queued');
  });

  it('T-967 D3: the worker authorises a page under a verified domain or a stored confirmed board of that domain, and no one else', async () => {
    const ask = (org: string, ats: string, slug: string, host: string) =>
      worker((tx) => linkAuthorize(tx, { orgId: org, ats, slug, host }));
    expect(await ask(ids.orgA, 'jsonld', 'careers.acme.test', 'careers.acme.test')).toBe(true);
    expect(await ask(ids.orgA, 'jsonld', 'acme.test', 'acme.test')).toBe(true);
    // A link from the organisation's own page to a board on another host proves nothing.
    expect(await ask(ids.orgA, 'greenhouse', 'rival', 'acme.test')).toBe(false);
    expect(await ask(ids.orgA, 'jsonld', 'x', 'acme.test')).toBe(false);
    expect(await ask(ids.orgA, 'jsonld', 'evilacme.test', 'evilacme.test')).toBe(false);
    expect(await ask(ids.orgA, 'jsonld', 'rival.test', 'rival.test')).toBe(false);
    expect(await ask(ids.orgB, 'jsonld', 'careers.acme.test', 'careers.acme.test')).toBe(false);
    const slug = (
      await world.admin.query<{ slug: string }>('SELECT slug FROM company_boards WHERE id = $1', [
        w.st.board,
      ])
    ).rows[0]?.slug;
    expect(await ask(ids.orgA, 'greenhouse', slug ?? '', 'boards.greenhouse.io')).toBe(true);
    expect(await ask(ids.orgB, 'greenhouse', slug ?? '', 'boards.greenhouse.io')).toBe(false);
    expect(await ask(ids.orgA, 'greenhouse', 'unknown-board', 'boards.greenhouse.io')).toBe(false);
    await world.admin.query(`UPDATE company_boards SET confirmed_via = NULL WHERE id = $1`, [
      w.st.board,
    ]);
    expect(await ask(ids.orgA, 'greenhouse', slug ?? '', 'boards.greenhouse.io')).toBe(false);
  });

  it('T-967 D3: a refused link leaves no company_boards row, a listed board is due at once, and a decision happens once', async () => {
    const boards = await count('company_boards');
    const created = await create('https://boards.greenhouse.io/rival');
    const taken = await worker((tx) => claimLinkRequests(tx, 5));
    expect(taken.map((r) => r.url)).toEqual(['https://boards.greenhouse.io/rival']);
    expect(await worker((tx) => claimLinkRequests(tx, 5))).toEqual([]);
    const id = created.kind === 'queued' ? created.id : '';
    expect(
      await worker((tx) => linkDecide(tx, id, { status: 'refused', code: 'not_your_domain' })),
    ).toBe(true);
    expect(
      await worker((tx) => linkDecide(tx, id, { status: 'failed', code: 'unreachable' })),
    ).toBe(false);
    expect(await count('company_boards')).toBe(boards);
    const row = (
      await world.admin.query<{ status: string; code: string; terminal_at: Date | null }>(
        'SELECT status, code, terminal_at FROM employer_link_requests WHERE id = $1',
        [id],
      )
    ).rows[0];
    expect([row?.status, row?.code, row?.terminal_at === null]).toEqual([
      'refused',
      'not_your_domain',
      false,
    ]);

    const second = await create('https://boards.greenhouse.io/acme');
    await worker((tx) => claimLinkRequests(tx, 5));
    const sid = second.kind === 'queued' ? second.id : '';
    const slug =
      (
        await world.admin.query<{ slug: string }>('SELECT slug FROM company_boards WHERE id = $1', [
          w.st.board,
        ])
      ).rows[0]?.slug ?? '';
    await world.admin.query(
      `UPDATE company_boards SET due_at = now() + interval '1 day' WHERE id = $1`,
      [w.st.board],
    );
    expect(
      await worker((tx) =>
        linkDecide(tx, sid, { status: 'listed', ats: 'greenhouse', slug, jobs: 3 }),
      ),
    ).toBe(true);
    const due = await world.admin.query<{ soon: boolean }>(
      `SELECT due_at <= now() AS soon FROM company_boards WHERE id = $1`,
      [w.st.board],
    );
    expect(due.rows[0]?.soon).toBe(true);
    const unknown = await create('https://boards.greenhouse.io/none');
    await worker((tx) => claimLinkRequests(tx, 5));
    expect(
      await worker((tx) =>
        linkDecide(tx, unknown.kind === 'queued' ? unknown.id : '', {
          status: 'listed',
          ats: 'greenhouse',
          slug: 'none',
          jobs: 1,
        }),
      ),
    ).toBe(false);
    const audit = await world.admin.query<{ subject_id: string; employer_user_id: string | null }>(
      `SELECT subject_id, employer_user_id FROM employer_audit_events WHERE action = 'system.link_decided' ORDER BY created_at, id`,
    );
    expect(audit.rows.map((r) => r.subject_id)).toEqual([
      `${id}:refused:not_your_domain`,
      `${sid}:listed`,
    ]);
    expect(audit.rows.every((r) => r.employer_user_id === null)).toBe(true);
  });

  it('T-967: the worker definers need their scope', async () => {
    await expect(
      withSystemTx(
        await loginDatabase(world.tdb, 'worker'),
        { scope: 'visibility_stats', reason: 'x', trace: testTraceOrigin() },
        (tx) => tx.execute(sql`SELECT * FROM app_link_claim(5)`),
      ),
    ).rejects.toBeTruthy();
  });
});
