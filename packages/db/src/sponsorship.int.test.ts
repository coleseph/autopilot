/**
 * T-855, real Postgres: the import writes dated counts once for each employer and year; a person can read them
 * and flag a wrong company match, and cannot write a count or move a flag to "kept".
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataAccessHandle } from './access.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';
import {
  flagWrongMatch,
  hiddenPairs,
  importSignals,
  signalsByKeys,
  type SignalRow,
} from './sponsorship.js';

const row = (over: Partial<SignalRow> = {}): SignalRow => ({
  employerId: 'harbor robotics|CA',
  employerKey: 'harbor robotics',
  name: 'Harbor Robotics, Inc.',
  year: 2024,
  certified: 3,
  kinds: [{ group: '15', label: 'Computer and math', count: 3 }],
  fileName: 'LCA_Disclosure_Data_FY2024_Q4.xlsx',
  fileUrl: 'https://www.dol.gov/agencies/eta/foreign-labor/performance',
  ...over,
});

describe.skipIf(DATABASE_URL === undefined)('sponsorship signals (T-855)', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  let worker: DataAccessHandle;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker');
  });
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });
  const imp = (rows: SignalRow[]) =>
    worker.withSystemTx(
      { scope: 'sponsorship_import', reason: 'test import', trace: testTraceOrigin() },
      (tx) => importSignals(tx, rows),
    );

  it('T-855 AC 1: imports once for each employer and year, and a person reads it with its source', async () => {
    await imp([
      row(),
      row({
        employerId: 'northwind data|WA',
        employerKey: 'northwind data',
        name: 'Northwind Data LLC',
        certified: 1,
      }),
    ]);
    await imp([row({ certified: 5 })]);
    const got = await app.withUserTx(randomUUID(), (tx) => signalsByKeys(tx, ['harbor robotics']));
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ certified: 5, year: 2024, fileUrl: row().fileUrl });
  });

  it('T-855 AC 2: a flag hides the pair for everybody, counts again, and has no person', async () => {
    const a = randomUUID();
    await app.withUserTx(a, (tx) => flagWrongMatch(tx, 'harbor robotics', 'harbor robotics|CA'));
    await app.withUserTx(randomUUID(), (tx) =>
      flagWrongMatch(tx, 'harbor robotics', 'harbor robotics|CA'),
    );
    const seen = await app.withUserTx(randomUUID(), (tx) =>
      hiddenPairs(tx, ['harbor robotics', 'northwind data']),
    );
    expect([...seen]).toEqual(['harbor robotics|harbor robotics|CA']);
    const r = await tdb.pool.query('SELECT reports, state FROM sponsorship_flags');
    expect(r.rows).toEqual([{ reports: 2, state: 'open' }]);
    await expect(
      app.withUserTx(a, (tx) => tx.execute(sql`UPDATE sponsorship_flags SET state = 'kept'`)),
    ).rejects.toThrow();
    await expect(
      app.withUserTx(a, (tx) => tx.execute(sql`UPDATE sponsorship_signals SET certified = 999`)),
    ).rejects.toThrow();
  });
});
