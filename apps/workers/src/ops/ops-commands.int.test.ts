/** T-805 3b: the ops CLIs take their trace from the origin they are handed, and still change the switches. */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { createOpsDataAccess, type OpsDataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runRevokeCommand } from './revoke.js';
import { runSwitchCommand } from './switch.js';

describe.skipIf(DATABASE_URL === undefined)('ops commands', () => {
  let tdb: TestDatabase;
  let ops: OpsDataAccess;
  const staffId = randomUUID();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    ops = createOpsDataAccess({ connectionString: await tdb.loginUrl('ops'), max: 2 });
  });
  afterAll(async () => {
    await ops.close();
    await tdb.drop();
  });

  it('sets and reads a kill switch and the minimum extension version', async () => {
    const trace = testTraceOrigin();
    const on = await runSwitchCommand(
      ops,
      { kind: 'set', key: 'auto.kill', on: true, staffId },
      trace,
    );
    expect(on.switches['auto.kill']).toBe(true);
    const min = await runSwitchCommand(
      ops,
      { kind: 'min-version', version: '2.0.0', staffId },
      trace,
    );
    expect(min.extensionMinVersion).toBe('2.0.0');
    const status = await runSwitchCommand(ops, { kind: 'status' }, trace);
    expect(status.switches['auto.kill']).toBe(true);
    const audit = await tdb.pool.query('SELECT trace_id FROM audit_events WHERE trace_id = $1', [
      trace.traceId,
    ]);
    expect(audit.rowCount).toBeGreaterThan(0);
  });

  it('sets and reads a bulk revocation floor under the given origin', async () => {
    const at = new Date('2026-12-01T00:00:00Z');
    const floors = await runRevokeCommand(
      ops,
      { kind: 'set', key: 'sessions.not_before', at, staffId },
      testTraceOrigin(),
    );
    expect(floors.sessions?.toISOString()).toBe(at.toISOString());
  });
});
