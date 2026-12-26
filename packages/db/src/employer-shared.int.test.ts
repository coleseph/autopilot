/**
 * T-965 AC 5 and D8, D10: invitations, audit and shared reads, with the review conditions of #741.
 * - Invitations are single use, email-bound, expiring, one pending per email, and their token hash
 *   is never readable.
 * - The employer role writes no audit row itself: the definers do, for the GUCs' organisation only.
 * - Every read of a shared copy goes through employer_read_shared and writes exactly one audit row,
 *   and an unverified organisation gets nothing.
 */
import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import { DATABASE_URL } from './__tests__/db.js';
import {
  DENIED,
  hash,
  ids,
  rows,
  stateOf,
  TRACE,
  useEmployerWorld,
} from './__tests__/employer-world.js';
import { withEmployerTx } from './tx.js';

describe.skipIf(DATABASE_URL === undefined)(
  'T-965 employer invitations, audit and shared reads',
  () => {
    const world = useEmployerWorld();
    let admin: pg.Pool;
    let db: Database;
    let mark: Date;
    beforeEach(() => {
      ({ admin, db, mark } = world);
    });

    describe('invitations (D8, review condition)', () => {
      const invite = async (email: string, token: Buffer, expires = "now() + interval '7 days'") =>
        withEmployerTx(db, { employerUserId: ids.a1, orgId: ids.orgA }, (tx) =>
          stateOf(
            tx,
            sql`INSERT INTO employer_invitations (org_id, email, role, token_hash, expires_at, invited_by)
              VALUES (${ids.orgA}, ${email}, 'viewer', ${hash(token)}, ${sql.raw(expires)}, ${ids.a1})`,
          ),
        );
      const accept = (user: string, token: Buffer) =>
        withEmployerTx(db, { employerUserId: user }, async (tx) => {
          const r = await rows<{ org: string | null }>(
            tx,
            sql`SELECT employer_accept_invitation(${hash(token)}, ${TRACE}) AS org`,
          );
          return r[0]?.org ?? null;
        });

      it('T-965 AC 3: one pending invitation per email; the token hash is never readable', async () => {
        expect(await invite('b1@b.test', randomBytes(32))).toBeNull();
        expect(await invite('b1@b.test', randomBytes(32))).toBe('23505');
        // Over 7 days is refused.
        expect(await invite('late@x.test', randomBytes(32), "now() + interval '8 days'")).toBe(
          '23514',
        );
        await withEmployerTx(db, { employerUserId: ids.a1, orgId: ids.orgA }, async (tx) => {
          expect(await stateOf(tx, sql`SELECT token_hash FROM employer_invitations`)).toBe(DENIED);
          expect(await stateOf(tx, sql`SELECT * FROM employer_invitations`)).toBe(DENIED);
        });
      });

      it('T-965 AC 3: accepted once, only by the invited email, never after expiry or revocation', async () => {
        const token = randomBytes(32);
        expect(await invite('b1@b.test', token)).toBeNull();
        // Someone else signed in with the token: the same answer as an unknown token.
        expect(await accept(ids.a2, token)).toBeNull();
        expect(await accept(ids.b1, randomBytes(32))).toBeNull();
        expect(await accept(ids.b1, token)).toBe(ids.orgA);
        expect(await accept(ids.b1, token)).toBeNull();
        const role = await withEmployerTx(
          db,
          { employerUserId: ids.b1, orgId: ids.orgA },
          (_tx, r) => Promise.resolve(r),
        );
        expect(role).toBe('viewer');
        const audit = await admin.query<{ action: string; u: string }>(
          `SELECT action, employer_user_id AS u FROM employer_audit_events WHERE org_id = $1 AND created_at >= $2`,
          [ids.orgA, mark],
        );
        expect(audit.rows).toEqual([{ action: 'invitation.accept', u: ids.b1 }]);

        // Revoked: the owner revokes, and the token no longer works.
        const revoked = randomBytes(32);
        expect(await invite('a2-other@a.test', revoked)).toBeNull();
        await admin.query(`UPDATE employer_users SET email = 'a2-other@a.test' WHERE id = $1`, [
          ids.a2,
        ]);
        await admin.query(`DELETE FROM employer_memberships WHERE employer_user_id = $1`, [ids.a2]);
        await withEmployerTx(db, { employerUserId: ids.a1, orgId: ids.orgA }, async (tx) => {
          await tx.execute(
            sql`UPDATE employer_invitations SET revoked_at = now() WHERE email = 'a2-other@a.test'`,
          );
        });
        expect(await accept(ids.a2, revoked)).toBeNull();

        // Expired.
        const old = randomBytes(32);
        await admin.query(
          `INSERT INTO employer_invitations (org_id, email, role, token_hash, expires_at, invited_by, created_at)
         VALUES ($1, 'a2-other@a.test', 'viewer', $2, now() - interval '1 second', $3, now() - interval '2 days')`,
          [ids.orgA, hash(old), ids.a1],
        );
        expect(await accept(ids.a2, old)).toBeNull();
      });
    });

    it('T-965 D10: the employer role writes no audit row itself; the definer writes one for its own organisation', async () => {
      await withEmployerTx(db, { employerUserId: ids.a1, orgId: ids.orgA }, async (tx) => {
        expect(
          await stateOf(
            tx,
            sql`INSERT INTO employer_audit_events (org_id, employer_user_id, action, trace_id)
              VALUES (${ids.orgB}, ${ids.b1}, 'org.create', 'forged')`,
          ),
        ).toBe(DENIED);
        expect(await stateOf(tx, sql`UPDATE employer_audit_events SET action = 'x.y'`)).toBe(
          DENIED,
        );
        expect(await stateOf(tx, sql`DELETE FROM employer_audit_events`)).toBe(DENIED);
        await tx.execute(
          sql`SELECT employer_record_audit('member.remove', 'member', ${ids.a2}, ${TRACE})`,
        );
      });
      const audit = await admin.query<{ org: string; u: string; action: string }>(
        `SELECT org_id AS org, employer_user_id AS u, action FROM employer_audit_events
        WHERE created_at >= $1 ORDER BY created_at`,
        [mark],
      );
      expect(audit.rows).toEqual([
        { org: ids.orgB, u: ids.b1, action: 'org.create' },
        { org: ids.orgA, u: ids.a1, action: 'member.remove' },
      ]);
      // Outside an organisation the definer refuses.
      await withEmployerTx(db, { employerUserId: ids.a1 }, async (tx) => {
        expect(
          await stateOf(
            tx,
            sql`SELECT employer_record_audit('member.remove', NULL, NULL, ${TRACE})`,
          ),
        ).toBe(DENIED);
      });
    });

    it('T-965 D7: creating an organisation makes the caller its only owner, audited', async () => {
      const org = await withEmployerTx(db, { employerUserId: ids.a2 }, async (tx) => {
        const r = await rows<{ id: string }>(
          tx,
          sql`SELECT employer_create_org(' New Co ', ${TRACE}) AS id`,
        );
        return r[0]?.id ?? '';
      });
      const role = await withEmployerTx(db, { employerUserId: ids.a2, orgId: org }, (_tx, r) =>
        Promise.resolve(r),
      );
      expect(role).toBe('owner');
      const created = await admin.query<{ name: string; v: string }>(
        'SELECT name, verification_status AS v FROM employer_orgs WHERE id = $1',
        [org],
      );
      expect(created.rows).toEqual([{ name: 'New Co', v: 'unverified' }]);
      const audit = await admin.query(
        'SELECT 1 FROM employer_audit_events WHERE org_id = $1 AND action = $2',
        [org, 'org.create'],
      );
      expect(audit.rowCount).toBe(1);
    });

    describe('shared reads (D9, AC 5)', () => {
      const read = (copy: string) =>
        withEmployerTx(db, { employerUserId: ids.a2, orgId: ids.orgA }, async (tx) => {
          const r = await rows<{ p: unknown }>(
            tx,
            sql`SELECT employer_read_shared('test_copy', ${copy}::uuid, ${TRACE}) AS p`,
          );
          return r[0]?.p ?? null;
        });
      const auditOf = async () =>
        (
          await admin.query<{ action: string; id: string; u: string }>(
            `SELECT action, subject_id AS id, employer_user_id AS u FROM employer_audit_events
            WHERE org_id = $1 AND created_at >= $2 ORDER BY created_at, id`,
            [ids.orgA, mark],
          )
        ).rows;

      it('T-965 AC 5: an unverified organisation gets nothing, and its attempt is audited', async () => {
        expect(await read(ids.copyA)).toBeNull();
        expect(await auditOf()).toEqual([
          { action: 'shared.read_refused', id: ids.copyA, u: ids.a2 },
        ]);
      });

      it("T-965 AC 5: every read writes exactly one audit row; another organisation's copy reads as missing", async () => {
        await admin.query(
          `UPDATE employer_orgs SET verification_status = 'verified' WHERE id = $1`,
          [ids.orgA],
        );
        expect(await read(ids.copyA)).toEqual({ copy: 'A' });
        expect(await auditOf()).toEqual([{ action: 'shared.read', id: ids.copyA, u: ids.a2 }]);
        expect(await read(ids.copyB)).toBeNull();
        await admin.query(`UPDATE shared_test_copies SET share_state = 'revoked' WHERE id = $1`, [
          ids.copyA,
        ]);
        expect(await read(ids.copyA)).toBeNull();
        expect((await auditOf()).map((r) => r.action)).toEqual([
          'shared.read',
          'shared.read_missing',
          'shared.read_missing',
        ]);
        const b = await admin.query(
          'SELECT 1 FROM employer_audit_events WHERE org_id = $1 AND action LIKE $2 AND created_at >= $3',
          [ids.orgB, 'shared.%', mark],
        );
        expect(b.rowCount).toBe(0);
      });

      it('T-965 AC 5: a direct read of a shared table is refused, and an unknown kind is refused', async () => {
        await withEmployerTx(db, { employerUserId: ids.a2, orgId: ids.orgA }, async (tx) => {
          expect(await stateOf(tx, sql`SELECT payload FROM shared_test_copies`)).toBe(DENIED);
          expect(
            await stateOf(
              tx,
              sql`SELECT employer_read_shared('resume', ${ids.copyA}::uuid, ${TRACE})`,
            ),
          ).toBe('22023');
        });
        // Outside an organisation, the read is refused before anything else.
        await withEmployerTx(db, { employerUserId: ids.a2 }, async (tx) => {
          expect(
            await stateOf(
              tx,
              sql`SELECT employer_read_shared('test_copy', ${ids.copyA}::uuid, ${TRACE})`,
            ),
          ).toBe(DENIED);
        });
      });
    });
  },
);
