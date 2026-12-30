/** T-991: the real identity store, on Postgres, is what keeps sign-up closed. */
import { createTestDatabase, DATABASE_URL, loginDataAccess } from '@autopilot/db/testing';
import type { TestDatabase } from '@autopilot/db/testing';
import type { DataAccess } from '@autopilot/db';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createDbIdentityStore } from './db-stores';
import { inviteHash } from './invites';
import { InviteRequired } from './services';

const it = originIt(vitestIt);
const KEY = Buffer.alloc(32, 7);

describe.skipIf(DATABASE_URL === undefined)(
  'the sign-up gate in the database store (T-991)',
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;

    beforeAll(async () => {
      tdb = await createTestDatabase();
      data = await loginDataAccess(tdb, 'app');
    });
    afterAll(async () => {
      await data.close();
      await tdb.drop();
    });

    const signUp = (setting: string | undefined, code?: string) => {
      const idp = `w_${randomUUID()}`;
      const store = createDbIdentityStore(data, { PUBLIC_SIGNUP: setting });
      const made = store.createUser({
        providerUserId: idp,
        email: `${idp}@x.test`,
        inviteHash: code === undefined ? undefined : inviteHash(KEY, code),
      });
      return { made, idp };
    };
    const rows = async (idp: string) =>
      (await tdb.pool.query('SELECT 1 FROM users WHERE workos_user_id = $1', [idp])).rows.length;

    it.each([undefined, 'false', 'TRUE', '1', ''])(
      'T-991 AC 6: the setting %j refuses a sign-up without a code and leaves no user',
      async (setting) => {
        const { made, idp } = signUp(setting);
        await expect(made).rejects.toBeInstanceOf(InviteRequired);
        expect(await rows(idp)).toBe(0);
      },
    );

    it('T-991 AC 1: a live code makes one account and cannot be used again', async () => {
      await tdb.pool.query(
        `INSERT INTO invites (id, code_hash, expires_at)
       VALUES (gen_random_uuid(), $1, now() + interval '1 day')`,
        [inviteHash(KEY, 'AAAA-BBBB')],
      );
      const first = signUp('false', 'aaaa bbbb');
      await first.made;
      expect(await rows(first.idp)).toBe(1);
      const second = signUp('false', 'AAAA-BBBB');
      await expect(second.made).rejects.toBeInstanceOf(InviteRequired);
      expect(await rows(second.idp)).toBe(0);
    });

    it('T-991 AC 6: a public sign-up needs no code', async () => {
      const { made, idp } = signUp('true');
      await made;
      expect(await rows(idp)).toBe(1);
    });
  },
);
