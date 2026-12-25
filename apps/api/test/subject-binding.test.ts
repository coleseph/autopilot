/**
 * CO-19 (TM-KEY-02): IAM requires a user_id encryption context but cannot bind it to the caller.
 * The API binds it: while a request with a principal runs, every KMS call whose context names a
 * user_id, and every keyring lookup, must be for the authenticated subject, or the request fails
 * closed and logs a bypass attempt.
 */
import { randomUUID } from 'node:crypto';
import { defineContract } from '@autopilot/contracts';
import { LocalKms, type StoredKey, type WrappedKeyStore } from '@autopilot/crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../src/app';
import { defineRoute } from '../src/routing/defineRoute';
import {
  SubjectBoundKeyring,
  subjectBoundKms,
  SubjectMismatchError,
  withSubject,
} from '../src/routing/subject';
import { testDeps, warnings } from './helpers';

const A = randomUUID();
const B = randomUUID();

function memoryStore(): WrappedKeyStore {
  const rows = new Map<string, StoredKey>();
  return {
    load: (u) => Promise.resolve(rows.get(u) ?? null),
    saveIfAbsent: (u, k) => {
      if (!rows.has(u)) rows.set(u, k);
      return Promise.resolve(rows.get(u) as StoredKey);
    },
    replace: (u, k) => {
      rows.set(u, k);
      return Promise.resolve();
    },
    destroy: (u) => {
      rows.delete(u);
      return Promise.resolve();
    },
  };
}

function setup() {
  const local = new LocalKms();
  const kms = subjectBoundKms(local);
  const keyId = local.createKey();
  const keyring = new SubjectBoundKeyring({ kms, wrappingKeyId: keyId, store: memoryStore() });
  return { local, kms, keyId, keyring };
}

describe('CO-19 subject binding of the KMS encryption context (TM-KEY-02)', () => {
  it('passes calls for the authenticated subject and calls made outside a request', async () => {
    const { kms, keyId, keyring } = setup();
    await keyring.provision(B); // sign-in provisioning runs before any principal exists
    await withSubject(A, async () => {
      await keyring.provision(A);
      await expect(keyring.get(A)).resolves.toBeDefined();
      const blob = await kms.encrypt(keyId, Buffer.from('x'), { user_id: A, purpose: 't' });
      await expect(kms.decrypt(keyId, blob, { user_id: A, purpose: 't' })).resolves.toBeDefined();
    });
    await expect(keyring.get(B)).resolves.toBeDefined();
  });

  it('refuses a KMS call whose context user_id is not the subject of the request', async () => {
    const { kms, keyId } = setup();
    const blob = await kms.encrypt(keyId, Buffer.from('x'), { user_id: B, purpose: 't' });
    await withSubject(A, async () => {
      await expect(kms.decrypt(keyId, blob, { user_id: B, purpose: 't' })).rejects.toThrow(
        SubjectMismatchError,
      );
      await expect(kms.encrypt(keyId, Buffer.from('x'), { user_id: B })).rejects.toThrow(
        SubjectMismatchError,
      );
      await expect(kms.generateDataKey(keyId, { user_id: B })).rejects.toThrow(
        SubjectMismatchError,
      );
    });
  });

  it('refuses a KMS call inside a request whose context has no user_id at all', async () => {
    const { kms, keyId } = setup();
    const blob = await kms.encrypt(keyId, Buffer.from('x'), { owner: B });
    await withSubject(A, async () => {
      await expect(kms.decrypt(keyId, blob, { owner: B })).rejects.toThrow(
        new SubjectMismatchError('kms.decrypt.no_user_id'),
      );
      await expect(kms.encrypt(keyId, Buffer.from('x'), {})).rejects.toThrow(
        new SubjectMismatchError('kms.encrypt.no_user_id'),
      );
      await expect(kms.generateDataKey(keyId, { purpose: 't' })).rejects.toThrow(
        new SubjectMismatchError('kms.generateDataKey.no_user_id'),
      );
    });
  });

  it('refuses the key of another user even when it is already in the keyring cache', async () => {
    const { local, keyring } = setup();
    await keyring.provision(B);
    await keyring.get(B); // cached: a second get makes no KMS call
    const calls = local.calls.length;
    await withSubject(A, async () => {
      await expect(keyring.get(B)).rejects.toThrow(SubjectMismatchError);
      await expect(keyring.provision(B)).rejects.toThrow(SubjectMismatchError);
    });
    expect(local.calls.length).toBe(calls);
  });

  it('keeps the subject across awaits and never leaks it to concurrent requests', async () => {
    const { keyring } = setup();
    await keyring.provision(A);
    await keyring.provision(B);
    const tick = () => new Promise<void>((r) => setImmediate(r));
    await Promise.all([
      withSubject(A, async () => {
        await tick();
        await expect(keyring.get(A)).resolves.toBeDefined();
        await expect(keyring.get(B)).rejects.toThrow(SubjectMismatchError);
      }),
      withSubject(B, async () => {
        await tick();
        await expect(keyring.get(B)).resolves.toBeDefined();
        await expect(keyring.get(A)).rejects.toThrow(SubjectMismatchError);
      }),
    ]);
  });

  it('a route handler that asks for another user key fails closed with 500 and logs it', async () => {
    const { keyring } = setup();
    await keyring.provision(A);
    await keyring.provision(B);
    const res = z.object({ ok: z.literal(true) });
    const mine = defineContract({
      id: 'x.co19.mine',
      method: 'GET',
      path: '/v1/x/co19/mine',
      response: res,
      auth: { kind: 'authenticated', audiences: ['web'] },
    });
    const other = defineContract({
      id: 'x.co19.other',
      method: 'GET',
      path: '/v1/x/co19/other',
      response: res,
      auth: { kind: 'authenticated', audiences: ['web'] },
    });
    const external = defineContract({
      id: 'x.co19.external',
      method: 'GET',
      path: '/v1/x/co19/external',
      response: res,
      auth: { kind: 'authenticated', audiences: ['web'] },
      externalIo: true,
    });
    const app = await buildApp(testDeps(), {
      extraRoutes: (a) => {
        defineRoute(a, mine, {
          handler: async ({ principal }) => {
            await keyring.get(principal?.userId ?? '');
            return { ok: true as const };
          },
        });
        defineRoute(a, other, {
          handler: async () => {
            await keyring.get(B);
            return { ok: true as const };
          },
        });
        defineRoute(a, external, {
          handler: async () => {
            await keyring.get(B);
            return { ok: true as const };
          },
        });
      },
    });
    const get = (url: string) => app.inject({ method: 'GET', url, headers: { 'x-test-user': A } });
    expect((await get('/v1/x/co19/mine')).statusCode).toBe(200);
    warnings.length = 0;
    for (const url of ['/v1/x/co19/other', '/v1/x/co19/external']) {
      const r = await get(url);
      expect(r.statusCode).toBe(500);
      expect(r.body).not.toContain(B);
    }
    const mismatches = warnings.filter((w) => w['code'] === 'subject_mismatch');
    expect(mismatches).toHaveLength(2);
    expect(mismatches.map((w) => w['operation'])).toEqual(['keyring.get', 'keyring.get']);
    expect(JSON.stringify(warnings)).not.toContain(B);
    await app.close();
  });

  it('T-816: every keyring operation names itself and refuses another user inside a request', async () => {
    const { keyring, local } = setup();
    await keyring.provision(B);
    const ops: [string, () => Promise<unknown>][] = [
      ['keyring.get', () => keyring.get(B)],
      ['keyring.provision', () => keyring.provision(B)],
      ['keyring.rewrap', () => keyring.rewrap(B, local.createKey())],
      ['keyring.shred', () => keyring.shred(B)],
    ];
    for (const [op, run] of ops) {
      const err = await withSubject(A, run).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SubjectMismatchError);
      expect((err as SubjectMismatchError).operation).toBe(op);
      expect((err as Error).name).toBe('SubjectMismatchError');
      expect((err as Error).message).toBe(
        `key operation ${op} is for a user other than the authenticated subject`,
      );
    }
    // The refused rewrap and shred never touched the stored key.
    await expect(keyring.get(B)).resolves.toBeDefined();
  });

  it('T-816: a public route is not subject-bound, even when the caller is signed in', async () => {
    const { keyring } = setup();
    await keyring.provision(B);
    const pub = defineContract({
      id: 'auth.co19.public',
      method: 'GET',
      path: '/v1/auth/co19/public',
      response: z.object({ ok: z.literal(true) }),
      auth: { kind: 'public' },
    });
    const app = await buildApp(testDeps(), {
      extraRoutes: (a) => {
        defineRoute(a, pub, {
          handler: async () => {
            // Sign-in flows provision keys before a principal exists; a public route keeps that.
            await keyring.get(B);
            return { ok: true as const };
          },
        });
      },
    });
    const r = await app.inject({ url: '/v1/auth/co19/public', headers: { 'x-test-user': A } });
    expect(r.statusCode).toBe(200);
    await app.close();
  });
});
