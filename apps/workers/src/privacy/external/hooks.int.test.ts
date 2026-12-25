/**
 * T-701 1e: the WorkOS, Google grant and site deletion hooks, run by the T-210 deletion engine on
 * real Postgres. Each hook acts on the deleted user only, is idempotent, writes one id-only audit
 * row, and a transient failure (or a published site with no publisher) blocks the database delete.
 */
import { randomUUID } from 'node:crypto';
import { CredentialCipher, LocalKms, type FieldRef } from '@autopilot/crypto';
import { createWrappedKeyStore, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { GoogleHttpError, refreshTokenRef } from '@autopilot/inbox';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runAccountDeletion, type DeletionDeps } from '../deletion.js';
import type { ExternalDeletionHook } from '../hooks.js';
import { createMemoryDeletionLedger } from '../ledger.js';
import {
  createWorkOsUsers,
  googleGrantDeletionHook,
  SiteUnpublishUnavailableError,
  siteUnpublishHook,
  workosDeletionHook,
} from './hooks.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('account deletion hooks (T-701 1e)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const kms = new LocalKms();
  const keyId = kms.createKey();
  const cipher = new CredentialCipher(kms, keyId);
  const ledger = createMemoryDeletionLedger();

  const workosCalls: string[] = [];
  let workosStatus = 204;
  const workos = createWorkOsUsers({
    apiKey: 'workos-fake-key-for-tests',
    baseUrl: 'https://workos.test',
    fetch: (url, init) => {
      workosCalls.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`);
      return Promise.resolve(new Response(null, { status: workosStatus }));
    },
  });
  const revoked: string[] = [];
  let revokeError: Error | undefined;
  const oauth = {
    revoke: (token: string) => {
      if (revokeError) return Promise.reject(revokeError);
      revoked.push(token);
      return Promise.resolve();
    },
  };
  const removed: string[] = [];
  const publisher = {
    remove: (slug: string) => {
      removed.push(slug);
      return Promise.resolve();
    },
  };

  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);

  /** A user with a WorkOS id, a sealed Gmail token and optionally a published site. */
  async function addUser(opts: { site?: boolean; gmail?: boolean } = {}) {
    const id = randomUUID();
    await q(
      `INSERT INTO users (id, workos_user_id, email, wrapped_dek) VALUES ($1,$2,$3, decode('aa','hex'))`,
      [id, `wos_${id}`, `${id.slice(0, 8)}@example.test`],
    );
    if (opts.gmail !== false) {
      const conn = randomUUID();
      const ref: FieldRef = refreshTokenRef(id, conn);
      const sealed = await cipher.encrypt(ref, `refresh-${id.slice(0, 8)}`);
      await q(
        `INSERT INTO gmail_connections (id, user_id, email, enc_refresh_token, status)
         VALUES ($1,$2,$3,$4,'active')`,
        [conn, id, `${id.slice(0, 8)}@gmail.test`, Buffer.from(sealed)],
      );
    }
    if (opts.site === true)
      await q(
        `INSERT INTO portfolio_sites (user_id, hostname, published_at) VALUES ($1,$2, now())`,
        [id, `site-${id.slice(0, 8)}.sites.test`],
      );
    const r = await q(
      `INSERT INTO deletion_requests (user_id, requested_at, scheduled_for, status)
       VALUES ($1, now(), (now() - interval '1 minute')::text, 'scheduled') RETURNING id`,
      [id],
    );
    return { id, requestId: (r.rows[0] as { id: string }).id };
  }

  const hooks = (pub: typeof publisher | null = publisher): ExternalDeletionHook[] => [
    googleGrantDeletionHook({ data, opener: cipher, oauth }),
    siteUnpublishHook({ data, publisher: pub ?? undefined }),
    workosDeletionHook({ data, workos }),
  ];
  const deps = (h: ExternalDeletionHook[]): DeletionDeps => {
    const store = createWrappedKeyStore(data);
    return {
      data,
      keyring: { shred: (id) => store.destroy(id) },
      objects: { deleteByPrefix: () => Promise.resolve(0) },
      hooks: h,
      ledger,
    };
  };
  const exists = async (id: string) =>
    ((await q('SELECT 1 FROM users WHERE id = $1', [id])).rowCount ?? 0) > 0;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'privacy');
  }, 60_000);
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('revokes the grant, unpublishes the site and deletes the WorkOS user, for that user only', async () => {
    const other = await addUser({ site: true });
    const { id, requestId } = await addUser({ site: true });
    workosCalls.length = 0;
    revoked.length = 0;
    removed.length = 0;

    const proof = await runAccountDeletion(deps(hooks()), id, requestId);

    expect(proof.hooks.map((h) => h.name)).toEqual([
      'google.revoke',
      'site.unpublish',
      'workos.delete_user',
    ]);
    expect(revoked).toEqual([`refresh-${id.slice(0, 8)}`]);
    expect(removed).toEqual([`site-${id.slice(0, 8)}`]);
    expect(workosCalls).toEqual([`DELETE /user_management/users/wos_${id}`]);
    expect(await exists(id)).toBe(false);
    expect(await exists(other.id)).toBe(true);

    const audit = await q(
      `SELECT user_id, actor, target_type, target_id, reason FROM audit_events
        WHERE action = 'account.delete.hook' AND target_id = $1 ORDER BY id`,
      [id],
    );
    expect(audit.rows).toEqual(
      ['google.revoke', 'site.unpublish', 'workos.delete_user'].map((name) => ({
        user_id: null,
        actor: `system:hook.${name}`,
        target_type: 'user',
        target_id: id,
        reason: 'user_request',
      })),
    );
  });

  it('each hook is a no-op once its third-party record is gone, and WorkOS 404 counts as deleted', async () => {
    const { id } = await addUser({ gmail: false });
    workosStatus = 404;
    revoked.length = 0;
    removed.length = 0;
    for (const hook of hooks()) {
      await hook.run(id);
      await hook.run(id);
    }
    expect(revoked).toEqual([]);
    expect(removed).toEqual([]);
    workosStatus = 204;
  });

  it('a published site with no publisher blocks the database delete', async () => {
    const { id, requestId } = await addUser({ site: true });
    await expect(runAccountDeletion(deps(hooks(null)), id, requestId)).rejects.toBeInstanceOf(
      SiteUnpublishUnavailableError,
    );
    expect(await exists(id)).toBe(true);
  });

  it('a transient Google or WorkOS failure blocks the delete; a permanent Google refusal does not', async () => {
    const g = await addUser();
    revokeError = new GoogleHttpError(503, 'revoke');
    await expect(runAccountDeletion(deps(hooks()), g.id, g.requestId)).rejects.toThrow('503');
    expect(await exists(g.id)).toBe(true);

    const w = await addUser();
    revokeError = undefined;
    workosStatus = 500;
    await expect(runAccountDeletion(deps(hooks()), w.id, w.requestId)).rejects.toThrow(
      'identity provider answered 500',
    );
    expect(await exists(w.id)).toBe(true);
    workosStatus = 204;

    const p = await addUser();
    revokeError = new GoogleHttpError(401, 'revoke');
    await runAccountDeletion(deps(hooks()), p.id, p.requestId);
    expect(await exists(p.id)).toBe(false);
    revokeError = undefined;
  });
});
