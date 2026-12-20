import { describe, expect, it } from 'vitest';
import { EXIT_MIGRATION_CONFIG, EXIT_MIGRATION_FAILED, runMigrate } from './migrate-main.js';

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
});
