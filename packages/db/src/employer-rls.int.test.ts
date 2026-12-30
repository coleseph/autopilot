/**
 * T-965 AC 3 (database half) and the review conditions of #741 on organisations. Connected as the
 * deployed employer login shape, with two organisations A and B (__tests__/employer-world.ts):
 * - a member of A, inside A's withEmployerTx, gets no row of B from any employer table, and changes
 *   none; withEmployerTx refuses B; setting app.employer_org_id to B by hand opens nothing either,
 *   because the policies require a live membership (app_current_employer_org);
 * - the organisation picker shows only the caller's own memberships;
 * - an organisation keeps an owner, also under two concurrent demotions.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import { DATABASE_URL } from './__tests__/db.js';
import {
  DENIED,
  EMPLOYER_TABLES,
  hash,
  ids,
  rows,
  stateOf,
  useEmployerWorld,
} from './__tests__/employer-world.js';
import { NotOrgMemberError, withEmployerTx } from './tx.js';

describe.skipIf(DATABASE_URL === undefined)('T-965 employer isolation', () => {
  const world = useEmployerWorld();
  let admin: pg.Pool;
  let db: Database;
  let loginUrl: string;
  beforeEach(() => {
    ({ admin, db, loginUrl } = world);
  });

  it('T-965 AC 3: a member of A sees and changes no row of B on any employer table', async () => {
    await withEmployerTx(db, { employerUserId: ids.a1, orgId: ids.orgA }, async (tx, role) => {
      expect(role).toBe('owner');
      const orgIds = await rows<{ id: string }>(tx, sql`SELECT id FROM employer_orgs`);
      expect(orgIds.map((r) => r.id)).toEqual([ids.orgA]);
      const members = await rows<{ u: string }>(
        tx,
        sql`SELECT employer_user_id AS u FROM employer_memberships ORDER BY 1`,
      );
      expect(members.map((r) => r.u).sort()).toEqual([ids.a1, ids.a2].sort());
      const people = await rows<{ id: string }>(tx, sql`SELECT id FROM employer_users`);
      expect(people.map((r) => r.id).sort()).toEqual([ids.a1, ids.a2].sort());
      for (const t of ['employer_invitations', 'employer_audit_events'])
        expect(await rows(tx, sql.raw(`SELECT id FROM ${t}`)), t).toEqual([]);
      // Writes aimed at B's rows change nothing.
      const changed = [
        await tx.execute(sql`UPDATE employer_orgs SET name = 'x' WHERE id = ${ids.orgB}`),
        await tx.execute(
          sql`UPDATE employer_memberships SET role = 'viewer' WHERE org_id = ${ids.orgB}`,
        ),
        await tx.execute(sql`DELETE FROM employer_memberships WHERE org_id = ${ids.orgB}`),
        await tx.execute(
          sql`UPDATE employer_invitations SET revoked_at = now() WHERE id = ${ids.invB}`,
        ),
        await tx.execute(sql`UPDATE employer_users SET display_name = 'x' WHERE id = ${ids.b1}`),
      ];
      expect(changed.map((r) => r.rowCount)).toEqual([0, 0, 0, 0, 0]);
      // An invitation into B is refused by the policy's WITH CHECK.
      expect(
        await stateOf(
          tx,
          sql`INSERT INTO employer_invitations (org_id, email, role, token_hash, expires_at, invited_by)
              VALUES (${ids.orgB}, 'x@x.test', 'viewer', ${hash(randomBytes(32))}, now() + interval '1 day', ${ids.a1})`,
        ),
      ).toBe(DENIED);
    });
    const b = await admin.query<{ name: string }>('SELECT name FROM employer_orgs WHERE id = $1', [
      ids.orgB,
    ]);
    expect(b.rows[0]?.name).toBe('Org B');
  });

  it('T-965 AC 3: withEmployerTx refuses an organisation the caller is not a live member of', async () => {
    await expect(
      withEmployerTx(db, { employerUserId: ids.a1, orgId: ids.orgB }, () => Promise.resolve(1)),
    ).rejects.toBeInstanceOf(NotOrgMemberError);
    await expect(
      withEmployerTx(db, { employerUserId: ids.a1, orgId: randomUUID() }, () => Promise.resolve(1)),
    ).rejects.toBeInstanceOf(NotOrgMemberError);
    await admin.query(`UPDATE employer_users SET status = 'disabled' WHERE id = $1`, [ids.a2]);
    await expect(
      withEmployerTx(db, { employerUserId: ids.a2, orgId: ids.orgA }, () => Promise.resolve(1)),
    ).rejects.toBeInstanceOf(NotOrgMemberError);
  });

  it('T-965 AC 3: a GUC set by hand without a membership opens nothing (review condition)', async () => {
    const c = new pg.Client({ connectionString: loginUrl });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        "SELECT set_config('role', 'autopilot_employer', true), set_config('app.employer_user_id', $1, true), set_config('app.employer_org_id', $2, true)",
        [ids.a1, ids.orgB],
      );
      const org = await c.query<{ org: string | null }>('SELECT app_current_employer_org() AS org');
      expect(org.rows[0]?.org).toBeNull();
      for (const t of EMPLOYER_TABLES) {
        const col = t === 'employer_memberships' ? 'org_id' : 'id';
        const res = await c.query(`SELECT ${col} FROM ${t} WHERE ${col} <> $1`, [ids.a1]);
        expect(res.rows, t).toEqual([]);
      }
      // A forged user id with no membership anywhere sees nothing either.
      await c.query("SELECT set_config('app.employer_user_id', $1, true)", [randomUUID()]);
      expect((await c.query('SELECT id FROM employer_users')).rows).toEqual([]);
      expect((await c.query('SELECT * FROM employer_orgs_of()')).rows).toEqual([]);
    } finally {
      await c.query('ROLLBACK');
      await c.end();
    }
  });

  it("T-965 AC 3: the organisation picker lists only the caller's own memberships", async () => {
    await admin.query(
      `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, 'viewer')`,
      [ids.orgB, ids.a2],
    );
    const picked = await withEmployerTx(db, { employerUserId: ids.a2 }, async (tx, role) => {
      expect(role).toBeNull();
      // With no organisation chosen, no organisation-scoped row is visible.
      expect(await rows(tx, sql`SELECT id FROM employer_orgs`)).toEqual([]);
      return rows<{ org_id: string; role: string }>(
        tx,
        sql`SELECT org_id, role FROM employer_orgs_of()`,
      );
    });
    expect(picked).toEqual([
      { org_id: ids.orgA, role: 'recruiter' },
      { org_id: ids.orgB, role: 'viewer' },
    ]);
  });

  it('T-965 D7: the last owner cannot be removed or demoted', async () => {
    await withEmployerTx(db, { employerUserId: ids.a1, orgId: ids.orgA }, async (tx) => {
      expect(
        await stateOf(
          tx,
          sql`UPDATE employer_memberships SET role = 'viewer' WHERE employer_user_id = ${ids.a1}`,
        ),
      ).toBe('23514');
      expect(
        await stateOf(tx, sql`DELETE FROM employer_memberships WHERE employer_user_id = ${ids.a1}`),
      ).toBe('23514');
      // A recruiter can be removed, and a second owner lets the first step down.
      expect(
        await stateOf(
          tx,
          sql`UPDATE employer_memberships SET role = 'owner' WHERE employer_user_id = ${ids.a2}`,
        ),
      ).toBeNull();
      expect(
        await stateOf(
          tx,
          sql`UPDATE employer_memberships SET role = 'viewer' WHERE employer_user_id = ${ids.a1}`,
        ),
      ).toBeNull();
    });
    // Deleting the organisation itself cascades through its memberships.
    await admin.query('DELETE FROM employer_orgs WHERE id = $1', [ids.orgA]);
    const left = await admin.query('SELECT 1 FROM employer_memberships WHERE org_id = $1', [
      ids.orgA,
    ]);
    expect(left.rowCount).toBe(0);
  });

  it('T-965 D7: two concurrent demotions of the last two owners leave one owner (review condition)', async () => {
    await admin.query(
      `UPDATE employer_memberships SET role = 'owner' WHERE org_id = $1 AND employer_user_id = $2`,
      [ids.orgA, ids.a2],
    );
    const open = async (user: string) => {
      const c = new pg.Client({ connectionString: loginUrl });
      await c.connect();
      await c.query('BEGIN');
      await c.query(
        "SELECT set_config('role', 'autopilot_employer', true), set_config('app.employer_user_id', $1, true), set_config('app.employer_org_id', $2, true)",
        [user, ids.orgA],
      );
      return c;
    };
    const c1 = await open(ids.a1);
    const c2 = await open(ids.a2);
    try {
      await c1.query(
        `UPDATE employer_memberships SET role = 'recruiter' WHERE employer_user_id = $1`,
        [ids.a1],
      );
      // c2 waits on the organisation row lock that c1's trigger holds, then sees c1's demotion.
      const second = c2
        .query(`UPDATE employer_memberships SET role = 'recruiter' WHERE employer_user_id = $1`, [
          ids.a2,
        ])
        .then(
          () => null,
          (err: unknown) => (err as { code?: string }).code ?? 'unknown',
        );
      await new Promise((r) => setTimeout(r, 200));
      await c1.query('COMMIT');
      expect(await second).toBe('23514');
    } finally {
      await c2.query('ROLLBACK').catch(() => undefined);
      await c1.end();
      await c2.end();
    }
    const owners = await admin.query<{ u: string }>(
      `SELECT employer_user_id AS u FROM employer_memberships WHERE org_id = $1 AND role = 'owner'`,
      [ids.orgA],
    );
    expect(owners.rows).toEqual([{ u: ids.a2 }]);
  });

  it('T-965 D7: a direct delete of the last owner is refused, also for the superuser', async () => {
    const err = await admin
      .query('DELETE FROM employer_memberships WHERE org_id = $1 AND employer_user_id = $2', [
        ids.orgA,
        ids.a1,
      ])
      .then(
        () => null,
        (e: unknown) => (e as { code?: string }).code ?? 'unknown',
      );
    expect(err).toBe('23514');
  });

  describe('owner-only writes (#752 condition)', () => {
    const invitation = randomUUID();
    beforeEach(async () => {
      await admin.query(
        `INSERT INTO employer_invitations (id, org_id, email, role, token_hash, expires_at, invited_by)
         VALUES ($1, $2, 'pending@a.test', 'viewer', $3, now() + interval '1 day', $4)`,
        [invitation, ids.orgA, hash(randomBytes(32)), ids.a1],
      );
    });

    it.each(['recruiter', 'viewer'])(
      'T-965 D7: a %s reads the organisation but cannot change members, the name or invitations',
      async (role) => {
        await admin.query(`UPDATE employer_memberships SET role = $1 WHERE employer_user_id = $2`, [
          role,
          ids.a2,
        ]);
        await withEmployerTx(db, { employerUserId: ids.a2, orgId: ids.orgA }, async (tx, r) => {
          expect(r).toBe(role);
          expect(
            await rows(tx, sql`SELECT employer_user_id FROM employer_memberships`),
          ).toHaveLength(2);
          const changed = [
            await tx.execute(
              sql`UPDATE employer_memberships SET role = 'owner' WHERE employer_user_id = ${ids.a2}`,
            ),
            await tx.execute(
              sql`DELETE FROM employer_memberships WHERE employer_user_id = ${ids.a1}`,
            ),
            await tx.execute(sql`UPDATE employer_orgs SET name = 'taken' WHERE id = ${ids.orgA}`),
            await tx.execute(
              sql`UPDATE employer_invitations SET revoked_at = now() WHERE id = ${invitation}`,
            ),
          ];
          expect(changed.map((c) => c.rowCount)).toEqual([0, 0, 0, 0]);
          expect(
            await stateOf(
              tx,
              sql`INSERT INTO employer_invitations (org_id, email, role, token_hash, expires_at, invited_by)
                  VALUES (${ids.orgA}, 'x@x.test', 'viewer', ${hash(randomBytes(32))}, now() + interval '1 day', ${ids.a2})`,
            ),
          ).toBe(DENIED);
        });
      },
    );

    it('T-965 D7: an owner changes members, the name and invitations', async () => {
      await withEmployerTx(db, { employerUserId: ids.a1, orgId: ids.orgA }, async (tx) => {
        const changed = [
          await tx.execute(sql`UPDATE employer_orgs SET name = 'Org A2' WHERE id = ${ids.orgA}`),
          await tx.execute(
            sql`UPDATE employer_invitations SET revoked_at = now() WHERE id = ${invitation}`,
          ),
          await tx.execute(
            sql`UPDATE employer_memberships SET role = 'viewer' WHERE employer_user_id = ${ids.a2}`,
          ),
          await tx.execute(
            sql`DELETE FROM employer_memberships WHERE employer_user_id = ${ids.a2}`,
          ),
        ];
        expect(changed.map((c) => c.rowCount)).toEqual([1, 1, 1, 1]);
        expect(
          await stateOf(
            tx,
            sql`INSERT INTO employer_invitations (org_id, email, role, token_hash, expires_at, invited_by)
                VALUES (${ids.orgA}, 'x@x.test', 'viewer', ${hash(randomBytes(32))}, now() + interval '1 day', ${ids.a1})`,
          ),
        ).toBeNull();
      });
    });
  });
});
