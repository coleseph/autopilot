/**
 * T-965 part 2b, D3: employer sign-in. employer_sign_in creates or refreshes the person's
 * employer_users row from the employer provider's subject, audits it, and answers null for a
 * disabled account. The gate it opens never outlives the call, and no other role can open it.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import { DATABASE_URL } from './__tests__/db.js';
import { ids, rows, stateOf, TRACE, useEmployerWorld } from './__tests__/employer-world.js';
import { employerSignIn, withEmployerTx } from './tx.js';

describe.skipIf(DATABASE_URL === undefined)('T-965 employer sign-in', () => {
  const world = useEmployerWorld();
  let admin: pg.Pool;
  let db: Database;
  let mark: Date;
  beforeEach(() => {
    ({ admin, db, mark } = world);
  });
  const signIn = (providerSub: string, email: string, displayName: string | null = null) =>
    employerSignIn(db, { providerSub, email, displayName, traceId: TRACE });

  it('creates the row once, refreshes the email from the provider, and audits each sign-in', async () => {
    const sub = `user_${randomUUID()}`;
    const first = await signIn(sub, 'New@Example.test', 'Ana');
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    const again = await signIn(sub, 'moved@example.test');
    expect(again).toBe(first);
    const row = await admin.query<{ email: string; display_name: string | null }>(
      'SELECT email, display_name FROM employer_users WHERE provider_sub = $1',
      [sub],
    );
    expect(row.rows).toEqual([{ email: 'moved@example.test', display_name: 'Ana' }]);
    const audits = await admin.query<{ action: string; org_id: string | null }>(
      'SELECT action, org_id FROM employer_audit_events WHERE employer_user_id = $1 AND created_at >= $2',
      [first, mark],
    );
    expect(audits.rows).toEqual([
      { action: 'auth.sign_in', org_id: null },
      { action: 'auth.sign_in', org_id: null },
    ]);
  });

  it('a disabled account gets null and a refused audit row', async () => {
    const sub = `user_${randomUUID()}`;
    const id = await signIn(sub, 'gone@example.test');
    await admin.query("UPDATE employer_users SET status = 'disabled' WHERE id = $1", [id]);
    expect(await signIn(sub, 'gone@example.test')).toBeNull();
    const audits = await admin.query<{ action: string }>(
      'SELECT action FROM employer_audit_events WHERE employer_user_id = $1 ORDER BY created_at, id',
      [id],
    );
    expect(audits.rows.map((r) => r.action)).toEqual(['auth.sign_in', 'auth.sign_in_refused']);
  });

  it('a disabled account is left exactly as it was: no email or name refresh', async () => {
    const sub = `user_${randomUUID()}`;
    const id = await signIn(sub, 'kept@example.test', 'Kept');
    await admin.query("UPDATE employer_users SET status = 'disabled' WHERE id = $1", [id]);
    const before = await admin.query(
      'SELECT email, display_name, updated_at FROM employer_users WHERE id = $1',
      [id],
    );
    expect(await signIn(sub, 'taken-over@example.test', 'Someone')).toBeNull();
    const after = await admin.query(
      'SELECT email, display_name, updated_at FROM employer_users WHERE id = $1',
      [id],
    );
    expect(after.rows).toEqual(before.rows);
  });

  it('the gate is closed after the call and opens nothing for the employer role itself', async () => {
    await withEmployerTx(db, { employerUserId: ids.a1 }, async (tx) => {
      await tx.execute(
        sql`SELECT employer_sign_in(${`user_${randomUUID()}`}, 'x@example.test', NULL, ${TRACE})`,
      );
      const gate = await rows<{ g: string | null }>(
        tx,
        sql`SELECT current_setting('app.employer_sign_in', true) AS g, current_setting('app.employer_user_id', true) AS u`,
      );
      expect(gate[0]?.g ?? '').toBe('');
      expect((gate[0] as unknown as { u: string }).u).toBe(ids.a1);
      // The employer role turning the gate on itself writes nothing: the policy is the migrator's.
      expect(
        await stateOf(
          tx,
          sql`SELECT set_config('app.employer_sign_in', 'on', true); INSERT INTO employer_users (provider_sub, email) VALUES ('forged', 'f@example.test')`,
        ),
      ).not.toBeNull();
    });
  });

  it('refuses an empty subject', async () => {
    await expect(signIn('', 'a@example.test')).rejects.toThrow();
  });
});
