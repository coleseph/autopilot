import { describe, expect, it } from 'vitest';
import { EXIT_MIGRATION_CONFIG, EXIT_MIGRATION_FAILED, runMigrate } from './migrate-main.js';

describe('migrate entry (T-702 AC 3)', () => {
  it('exits 0 and names what it applied', async () => {
    const out: string[] = [];
    const code = await runMigrate(
      { DATABASE_URL: 'postgres://x' },
      (l) => out.push(l),
      () => Promise.resolve(['0049_a', '0050_b']),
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
});
