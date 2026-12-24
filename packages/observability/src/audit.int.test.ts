/** T-105 integration (real Postgres): audit writer and trace propagation into audit_events. */
import { randomUUID } from 'node:crypto';
import { createDataAccess, migrateDatabase, type DataAccess } from '@autopilot/db';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeAudit, writeAuditDetached } from './audit.js';
import { installTestTracer } from './test-support.js';
import { currentTraceId, injectCarrier, withExtractedContext, withSpan } from './tracing.js';

const URL_ = process.env['DATABASE_URL'];

function dbUrl(name: string): string {
  const u = new URL(URL_ as string);
  u.pathname = `/${name}`;
  return u.href;
}

describe.skipIf(URL_ === undefined)('audit writer', () => {
  const name = `autopilot_t_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const user = randomUUID();
  const login = `t_audit_${name.slice(-12)}`;
  const password = `pw_${randomUUID().replaceAll('-', '')}`;
  let access: DataAccess;
  let admin: pg.Client;
  let reader: pg.Pool;

  beforeAll(async () => {
    installTestTracer();
    admin = new pg.Client({ connectionString: URL_ });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await migrateDatabase(dbUrl(name));
    reader = new pg.Pool({ connectionString: dbUrl(name), max: 2 });
    reader.on('error', () => undefined);
    await reader.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'w_audit',
      'audit@x.test',
    ]);
    // The code under test connects as a login shaped like the deployed API's (T-702): not a
    // superuser, no BYPASSRLS, a member of autopilot_app only.
    await admin.query(
      `CREATE ROLE ${login} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_app PASSWORD '${password}'`,
    );
    const u = new URL(dbUrl(name));
    u.username = login;
    u.password = password;
    access = createDataAccess({ connectionString: u.href });
  });
  afterAll(async () => {
    await access.close();
    await reader.end();
    await new Promise((r) => setTimeout(r, 200));
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS ${login}`);
    await admin.end();
  });

  type Row = {
    actor: string;
    target_type: string | null;
    reason: string | null;
    trace_id: string | null;
  };
  const rows = async (action: string): Promise<Row[]> =>
    (await reader.query<Row>('SELECT * FROM audit_events WHERE action = $1', [action])).rows;

  it('commits with the action and carries the trace id', async () => {
    let trace: string | null = null;
    await withSpan('req', async () => {
      trace = currentTraceId();
      await access.withUserTx(user, (tx) =>
        writeAudit(tx, {
          userId: user,
          actor: `user:${user}`,
          action: 'export.request',
          target: { type: 'export', id: 'exp-1' },
          reason: 'user_request',
        }),
      );
    });
    const [row] = await rows('export.request');
    expect(row).toMatchObject({
      actor: `user:${user}`,
      target_type: 'export',
      reason: 'user_request',
      trace_id: trace,
    });
  });

  it('rolls back with the action', async () => {
    await expect(
      access.withUserTx(user, async (tx) => {
        await writeAudit(tx, { userId: user, actor: `user:${user}`, action: 'data.delete' });
        throw new Error('action failed');
      }),
    ).rejects.toThrow('action failed');
    expect(await rows('data.delete')).toHaveLength(0);
  });

  it('persists a detached failure event after rollback', async () => {
    await access.withUserTx(user, () => Promise.reject(new Error('denied'))).catch(() => undefined);
    await writeAuditDetached(access, {
      userId: user,
      actor: `user:${user}`,
      action: 'authz.denied',
      reason: 'not_owner',
    });
    expect(await rows('authz.denied')).toHaveLength(1);
  });

  it('rejects non-enum actions, reasons and actors', async () => {
    const bad = (e: object) =>
      access.withUserTx(user, (tx) =>
        writeAudit(tx, {
          userId: user,
          actor: `user:${user}`,
          action: 'export.request',
          ...e,
        } as never),
      );
    await expect(bad({ action: 'made.up' })).rejects.toThrow();
    await expect(bad({ reason: 'jane@example.com' })).rejects.toThrow();
    await expect(bad({ actor: 'someone' })).rejects.toThrow();
  });

  it('audit_events is append-only', async () => {
    await expect(reader.query("UPDATE audit_events SET action = 'x'")).rejects.toThrow();
    await expect(reader.query('DELETE FROM audit_events')).rejects.toThrow();
  });

  it('one trace links the API span, worker step and audit row (AC 1)', async () => {
    let apiTrace: string | null = null;
    let carrier;
    await withSpan('api.request', () => {
      apiTrace = currentTraceId();
      carrier = injectCarrier();
      return Promise.resolve();
    });
    await withExtractedContext(carrier, 'workflow.step', () =>
      access.withUserTx(user, (tx) =>
        writeAudit(tx, { userId: user, actor: 'system:worker', action: 'auto.enable' }),
      ),
    );
    const [row] = await rows('auto.enable');
    expect(row?.trace_id).toBe(apiTrace);
  });
});
