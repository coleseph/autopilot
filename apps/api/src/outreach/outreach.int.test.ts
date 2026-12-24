/** T-604 contacts and public opt-out on real Postgres (design sections 6, 7 and 10). */
import type { AppError } from '@autopilot/contracts';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { MemoryKv } from '@autopilot/kv';
import { createOutreachService, OPTOUT_DAILY_CAP } from './service';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('outreach service (T-604)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  const keys = [{ version: 1, key: new Uint8Array(32).fill(7) }];
  const errors: Record<string, unknown>[] = [];
  const logger = {
    error: (o: Record<string, unknown>) => void errors.push(o),
    warn: () => undefined,
    info: () => undefined,
  };
  const make = (kv = new MemoryKv(() => Date.now())) =>
    createOutreachService({ data, kv, keys, logger });
  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 4 });
    for (const id of [a, b])
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `wos_${id}`,
        `${id}@example.test`,
      ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('adds a typed contact, shows the address back, and refuses a duplicate', async () => {
    const svc = make();
    const body = { name: 'Pat Lee', email: 'Pat.Lee@Example.com' };
    expect(await data.withUserTx(a, (tx) => svc.add(tx, a, body))).toBe('added');
    expect(await data.withUserTx(a, (tx) => svc.add(tx, a, body))).toBe('duplicate');
    const list = await data.withUserTx(a, (tx) => svc.list(tx, { limit: 100, offset: 0 }));
    expect(list).toHaveLength(1);
    expect(list[0]?.email).toBe('pat.lee@example.com');
    expect(await data.withUserTx(b, (tx) => svc.list(tx, { limit: 100, offset: 0 }))).toEqual([]);
  });

  it('the public opt-out suppresses the address for every user, and answers the same for unknown ones', async () => {
    const svc = make();
    await expect(svc.optOut('pat.lee@example.com')).resolves.toBeUndefined();
    await expect(svc.optOut('nobody@example.org')).resolves.toBeUndefined();
    // Another user cannot add the opted-out address, in any casing.
    expect(
      await data.withUserTx(b, (tx) =>
        svc.add(tx, b, { name: 'Pat', email: 'PAT.LEE@example.com' }),
      ),
    ).toBe('suppressed');
    // The audit row names the scope and holds no address.
    const audit = await q(
      `SELECT target_id, reason, trace_id FROM audit_events WHERE action = 'system_scope.use'`,
    );
    expect(JSON.stringify(audit.rows)).toContain('contact_optout');
    expect(JSON.stringify(audit.rows)).not.toContain('pat.lee');
  });

  it('past the global daily cap it still suppresses, and the alarm fires without an address', async () => {
    const kv = new MemoryKv(() => Date.now());
    const svc = make(kv);
    const day = new Date().toISOString().slice(0, 10);
    for (let i = 0; i < OPTOUT_DAILY_CAP; i += 1) await kv.incr(`optout:day:${day}`, 86_400);
    await expect(svc.optOut('someone@example.net')).resolves.toBeUndefined();
    expect(errors.at(-1)).toMatchObject({ alarm: 'optout_daily_cap' });
    expect(JSON.stringify(errors)).not.toContain('someone@');
    expect(
      await data.withUserTx(b, (tx) => svc.add(tx, b, { name: 'S', email: 'someone@example.net' })),
    ).toBe('suppressed');
  });

  it('mark-suppressed works only on the caller’s own contact', async () => {
    const svc = make();
    await data.withUserTx(a, (tx) => svc.add(tx, a, { name: 'Sam', email: 'sam@example.com' }));
    const [sam] = (
      await data.withUserTx(a, (tx) => svc.list(tx, { limit: 100, offset: 0 }))
    ).filter((c) => c.name === 'Sam');
    expect(sam).toBeDefined();
    const id = sam?.id ?? '';
    const foreign = await data
      .withUserTx(b, (tx) => svc.markSuppressed(tx, b, id))
      .catch((e: unknown) => e);
    expect((foreign as AppError).code).toBe('not_found');
    await data.withUserTx(a, (tx) => svc.markSuppressed(tx, a, id));
    const after = await data.withUserTx(a, (tx) => svc.list(tx, { limit: 100, offset: 0 }));
    expect(after.find((c) => c.id === id)?.suppressed).toBe(true);
    // Now suppressed for everyone.
    expect(
      await data.withUserTx(b, (tx) => svc.add(tx, b, { name: 'Sam', email: 'sam@example.com' })),
    ).toBe('suppressed');
  });

  it('writes audit events for add, mark and opt-out without any address', async () => {
    const rows = await q(
      `SELECT action, user_id, target_id, trace_id FROM audit_events WHERE action IN ('contact.add','contact.mark_suppressed','outreach.optout')`,
    );
    const actions = rows.rows.map((r: { action: string }) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining(['contact.add', 'contact.mark_suppressed', 'outreach.optout']),
    );
    expect(JSON.stringify(rows.rows)).not.toMatch(/@|pat\.lee|sam/);
  });
});
