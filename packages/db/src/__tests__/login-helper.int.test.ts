/** T-702: the throwaway logins the integration suites use look like the deployed ones and clean up. */
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, loginDataAccess, type LoginKind } from './db.js';

const SHAPES: readonly (readonly [LoginKind, string | readonly string[]])[] = [
  ['app', 'autopilot_app'],
  ['worker', 'autopilot_worker'],
  ['privacy', 'autopilot_worker'],
  // The gmail login also joins its own group role (0089, CO-28), which its process SET ROLEs to.
  ['gmail', ['autopilot_gmail', 'autopilot_worker']],
];

describe.skipIf(DATABASE_URL === undefined)('throwaway login roles', () => {
  it('are plain logins in the deployed group only, usable through the facade, and dropped on teardown', async () => {
    const tdb = await createTestDatabase();
    const roles: string[] = [];
    try {
      for (const [kind, group] of SHAPES) {
        const url = new URL(await tdb.loginUrl(kind));
        roles.push(decodeURIComponent(url.username));
        const shape = await tdb.pool.query<{ super: boolean; bypass: boolean; groups: string[] }>(
          `SELECT r.rolsuper AS super, r.rolbypassrls AS bypass,
                  coalesce((SELECT array_agg(g.rolname::text ORDER BY g.rolname)::text[] FROM pg_auth_members m
                              JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid AND m.inherit_option), '{}') AS groups
             FROM pg_roles r WHERE r.rolname = $1`,
          [url.username],
        );
        expect(shape.rows[0]).toEqual({ super: false, bypass: false, groups: [group].flat() });
        const data = await loginDataAccess(tdb, kind, { max: 1 });
        try {
          await data.ping();
        } finally {
          await data.close();
        }
      }
      // Asking again reuses the role instead of failing on a duplicate.
      expect(await tdb.loginUrl('app')).toBe(await tdb.loginUrl('app'));
    } finally {
      await tdb.drop();
    }
    const admin = new pg.Client({ connectionString: DATABASE_URL });
    await admin.connect();
    try {
      const left = await admin.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1)', [
        roles,
      ]);
      expect(left.rows).toEqual([]);
    } finally {
      await admin.end();
    }
  });
});
