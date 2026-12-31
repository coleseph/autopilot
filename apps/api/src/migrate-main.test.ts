import { describe, expect, it } from 'vitest';
import {
  EXIT_MIGRATION_CONFIG,
  EXIT_MIGRATION_FAILED,
  migrateDbosSchema,
  runMigrate,
} from './migrate-main.js';

describe('migrate entry (T-702 AC 3)', () => {
  it('exits 0 and names what it applied', async () => {
    const out: string[] = [];
    const code = await runMigrate(
      { DATABASE_URL: 'postgres://x' },
      (l) => out.push(l),
      () => Promise.resolve(['0049_a', '0050_b']),
      () => Promise.resolve(),
    );
    expect(code).toBe(0);
    expect(out).toEqual(['applied 0049_a', 'applied 0050_b', 'autopilot-migrate: ok (2 applied)']);
  });

  it('T-969 AC 5: records the environment on every run, and an unknown one as none', async () => {
    const seen: unknown[] = [];
    for (const env of ['prod', 'staging', 'production', '', undefined])
      await runMigrate(
        { DATABASE_URL: 'postgres://x', AUTOPILOT_ENV: env },
        () => undefined,
        (_url, _auth, _commit, deployEnv) => {
          seen.push(deployEnv);
          return Promise.resolve([]);
        },
        () => Promise.resolve(),
      );
    expect(seen).toEqual(['prod', 'staging', null, null, null]);
  });

  it('exits non-zero on a failed migration, with the error class only', async () => {
    const out: string[] = [];
    const code = await runMigrate(
      { DATABASE_URL: 'postgres://x' },
      (l) => out.push(l),
      () =>
        Promise.reject(
          Object.assign(new Error('relation "secret_table" row 42'), { name: 'DatabaseError' }),
        ),
    );
    expect(code).toBe(EXIT_MIGRATION_FAILED);
    expect(out).toEqual(['autopilot-migrate: failed: DatabaseError']);
  });

  it('exits 78 without DATABASE_URL and never tries to migrate', async () => {
    let called = false;
    const code = await runMigrate(
      {},
      () => undefined,
      () => {
        called = true;
        return Promise.resolve([]);
      },
    );
    expect(code).toBe(EXIT_MIGRATION_CONFIG);
    expect(called).toBe(false);
  });

  it('stops before any migration when IAM auth is set without a usable CA bundle', async () => {
    const out: string[] = [];
    let migrated = false;
    const code = await runMigrate(
      {
        DATABASE_URL: 'postgres://u@h/db',
        DB_IAM_AUTH: '1',
        AWS_REGION: 'us-east-1',
        DB_SSL_CA_FILE: '/dev/null',
      },
      (l) => out.push(l),
      () => {
        migrated = true;
        return Promise.resolve([]);
      },
    );
    expect(code).toBe(EXIT_MIGRATION_FAILED);
    expect(migrated).toBe(false);
    expect(out).toEqual(['autopilot-migrate: failed: PoolAuthError']);
  });

  it('runs the DBOS step once, after the migration succeeded, and not when it failed', async () => {
    const order: string[] = [];
    const dbos = (): Promise<void> => {
      order.push('dbos');
      return Promise.resolve();
    };
    await runMigrate(
      { DATABASE_URL: 'postgres://x' },
      () => undefined,
      () => {
        order.push('migrate');
        return Promise.resolve([]);
      },
      dbos,
    );
    expect(order).toEqual(['migrate', 'dbos']);
    order.length = 0;
    const code = await runMigrate(
      { DATABASE_URL: 'postgres://x' },
      () => undefined,
      () => Promise.reject(new Error('x')),
      dbos,
    );
    expect(code).toBe(EXIT_MIGRATION_FAILED);
    expect(order).toEqual([]);
  });

  const SENTINEL = 'SENTINEL-IAM-TOKEN-9f3a';
  const auth = {
    iam: { region: 'us-east-1', token: () => Promise.resolve(SENTINEL) },
    sslCa: '-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----',
  };

  it('hands DBOS a URL without the token and restores PGPASSWORD afterwards', async () => {
    let seenUrl = '';
    let seenEnv: string | undefined;
    delete process.env['PGPASSWORD'];
    await migrateDbosSchema('postgres://m@h:5432/d', '/app/ca.pem', auth, (u) => {
      seenUrl = u;
      seenEnv = process.env['PGPASSWORD'];
      return Promise.resolve();
    });
    expect(seenUrl).not.toContain(SENTINEL);
    expect(seenUrl).toContain('sslmode=verify-full');
    expect(seenEnv).toBe(SENTINEL);
    expect(process.env['PGPASSWORD']).toBeUndefined();
  });

  it('a failing DBOS step leaks the token to neither the error, stdout nor stderr', async () => {
    const written: string[] = [];
    const spies = [process.stdout, process.stderr].map((stream) => {
      const orig = stream.write.bind(stream);
      stream.write = (chunk: unknown, ...rest: unknown[]) => {
        written.push(String(chunk));
        return (orig as (...a: unknown[]) => boolean)(chunk, ...rest);
      };
      return () => {
        stream.write = orig;
      };
    });
    const out: string[] = [];
    try {
      // The real DBOS.migrate against a closed port: it fails and logs the way it would in a deploy.
      const code = await runMigrate(
        { DATABASE_URL: 'postgres://m@127.0.0.1:1/d' },
        (l) => out.push(l),
        () => Promise.resolve([]),
        (u, c) => migrateDbosSchema(u, c, auth),
      );
      expect(code).toBe(EXIT_MIGRATION_FAILED);
    } finally {
      for (const restore of spies) restore();
    }
    expect([...written, ...out].join('\n')).not.toContain(SENTINEL);
  });

  describe('T-959: the deployed commit', () => {
    const SHA = 'a1b2c3d4e5'.repeat(4);
    const run = async (env: Record<string, string>) => {
      const seen: (string | null | undefined)[] = [];
      const out: string[] = [];
      const code = await runMigrate(
        { DATABASE_URL: 'postgres://x', ...env },
        (l) => out.push(l),
        (_url, _auth, commit) => {
          seen.push(commit);
          return Promise.resolve([]);
        },
        () => Promise.resolve(),
      );
      return { code, seen, out };
    };

    it('passes DEPLOY_COMMIT_SHA to the migrate step', async () => {
      expect(await run({ DEPLOY_COMMIT_SHA: SHA })).toMatchObject({ code: 0, seen: [SHA] });
    });

    it('clears the record when it is unset or empty, so no review of an older build counts', async () => {
      expect((await run({})).seen).toEqual([null]);
      expect((await run({ DEPLOY_COMMIT_SHA: '' })).seen).toEqual([null]);
    });

    it('exits 78 on a malformed commit and never migrates', async () => {
      for (const bad of ['abc', SHA.toUpperCase(), `${SHA}0`, `${SHA.slice(0, 39)}g`]) {
        const r = await run({ DEPLOY_COMMIT_SHA: bad });
        expect(r.code).toBe(EXIT_MIGRATION_CONFIG);
        expect(r.seen).toEqual([]);
        expect(r.out).toEqual([
          'autopilot-migrate: DEPLOY_COMMIT_SHA must be 40 lowercase hex characters',
        ]);
      }
    });
  });
});
