/**
 * T-836 part 1 (docs/design/T-835.md 3.1): an organisation is made with a kind, and requireOrgKind
 * reads it live. The definer takes only the three known kinds, the caller becomes the only owner,
 * and the kind is stored as given.
 */
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { DATABASE_URL } from './__tests__/db.js';
import { ids, rows, TRACE, useEmployerWorld } from './__tests__/employer-world.js';
import { OrgKindError, requireOrgKind } from './employer.js';
import { withEmployerTx } from './tx.js';

describe.skipIf(DATABASE_URL === undefined)('T-836 organisation kinds', () => {
  const world = useEmployerWorld();

  it('T-836: each known kind is stored, an unknown one is refused, and the caller owns it', async () => {
    const { db, admin } = world;
    for (const kind of ['employer', 'school', 'student_org'] as const) {
      const org = await withEmployerTx(db, { employerUserId: ids.a2 }, async (tx) => {
        const r = await rows<{ id: string }>(
          tx,
          sql`SELECT employer_create_org(${`K ${kind}`}, ${kind}, ${TRACE}) AS id`,
        );
        return r[0]?.id ?? '';
      });
      const stored = await admin.query<{ kind: string }>(
        'SELECT kind FROM employer_orgs WHERE id = $1',
        [org],
      );
      expect(stored.rows).toEqual([{ kind }]);
      await withEmployerTx(db, { employerUserId: ids.a2, orgId: org }, async (tx, role) => {
        expect(role).toBe('owner');
        await requireOrgKind(tx, [kind]);
        await expect(requireOrgKind(tx, ['nothing'])).rejects.toBeInstanceOf(OrgKindError);
      });
    }
    await expect(
      withEmployerTx(db, { employerUserId: ids.a2 }, (tx) =>
        tx.execute(sql`SELECT employer_create_org('Bad', 'government', ${TRACE})`),
      ),
    ).rejects.toThrow();
  });

  it('T-836: the old two-argument form still makes an employer', async () => {
    const { db, admin } = world;
    const org = await withEmployerTx(db, { employerUserId: ids.a2 }, async (tx) => {
      const r = await rows<{ id: string }>(
        tx,
        sql`SELECT employer_create_org('Old', ${TRACE}) AS id`,
      );
      return r[0]?.id ?? '';
    });
    const stored = await admin.query<{ kind: string }>(
      'SELECT kind FROM employer_orgs WHERE id = $1',
      [org],
    );
    expect(stored.rows).toEqual([{ kind: 'employer' }]);
  });
});
