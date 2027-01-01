/**
 * T-702 part 2 and CO-18: the service logins exist, inherit exactly their group role, can never become
 * another group, hold no password, and carry the session safety settings.
 */
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

const LOGINS = [
  ['autopilot_app_login', 'autopilot_app'],
  ['autopilot_worker_login', 'autopilot_worker'],
  ['autopilot_privacy_login', 'autopilot_worker'],
  // CO-18: the gmail fleet's own login (migration co18_gmail_login).
  // CO-28 expand: it is also a member of its own narrow group; the contract step drops autopilot_worker.
  ['autopilot_gmail_login', ['autopilot_gmail', 'autopilot_worker']],
  // T-950 part 4: the crawl fleet's own login (migration 0113); the group is the workers' for now.
  ['autopilot_crawl_login', 'autopilot_worker'],
  ['autopilot_support_login', 'autopilot_support'],
  // T-1014: the job mail gate; its group may run two functions and holds no table.
  ['autopilot_mail_gate_login', 'autopilot_mail_gate'],
  // T-1014: the sorter of employers' replies.
  ['autopilot_mail_login', 'autopilot_mail'],
  // T-1016: the forwarder of employers' replies.
  ['autopilot_forward_login', 'autopilot_forward'],
] as const satisfies readonly (readonly [string, string | readonly string[]])[];
const groupsOf = (g: string | readonly string[]): readonly string[] => [g].flat();
const GROUPS = [
  'autopilot_gmail',
  'autopilot_app',
  'autopilot_worker',
  'autopilot_support',
  'autopilot_analytics',
  'autopilot_migrator',
  'autopilot_breakglass',
  'autopilot_mail_gate',
  'autopilot_mail',
  'autopilot_forward',
];

describe.skipIf(DATABASE_URL === undefined)('service login roles (T-702)', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
  });
  afterAll(async () => {
    await tdb.drop();
  });

  // SET SESSION AUTHORIZATION makes the login the session user, so SET ROLE is checked against the
  // login itself (as on RDS), whatever the test server's authentication method is.
  async function asLogin<T>(login: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await tdb.pool.connect();
    try {
      await c.query(`SET SESSION AUTHORIZATION ${login}`);
      return await fn(c);
    } finally {
      await c.query('RESET SESSION AUTHORIZATION').catch(() => undefined);
      c.release();
    }
  }

  it.each(LOGINS)(
    '%s is a plain login with no password and no privileges of its own',
    async (login) => {
      const { rows } = await tdb.pool.query<Record<string, boolean | null | string>>(
        `SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit,
              (SELECT passwd FROM pg_shadow WHERE usename = r.rolname) AS passwd
         FROM pg_roles r WHERE rolname = $1`,
        [login],
      );
      expect(rows[0]).toEqual({
        rolcanlogin: true,
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolbypassrls: false,
        rolinherit: true,
        passwd: null,
      });
    },
  );

  it.each(LOGINS)('%s inherits %s and no other group', async (login, group) => {
    await asLogin(login, async (c) => {
      for (const g of GROUPS) {
        const { rows } = await c.query<{ m: boolean }>(
          `SELECT pg_has_role(current_user, $1, 'USAGE') AS m`,
          [g],
        );
        expect(rows[0]?.m, `${login} -> ${g}`).toBe(groupsOf(group).includes(g));
      }
    });
  });

  it.each(LOGINS)('%s cannot SET ROLE to any group it is not in', async (login, group) => {
    await asLogin(login, async (c) => {
      for (const g of GROUPS.filter((x) => !groupsOf(group).includes(x)))
        await expect(c.query(`SET ROLE ${g}`), `${login} -> ${g}`).rejects.toThrow(
          /permission denied/u,
        );
    });
  });

  it('the logins carry the session safety settings; workers keep long transactions to 5 minutes', async () => {
    const { rows } = await tdb.pool.query<{ rolname: string; rolconfig: string[] }>(
      `SELECT rolname, rolconfig FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname`,
      [LOGINS.map((l) => l[0])],
    );
    const cfg = Object.fromEntries(rows.map((r) => [r.rolname, r.rolconfig]));
    expect(cfg['autopilot_app_login']).toEqual(
      expect.arrayContaining(['statement_timeout=30s', 'idle_in_transaction_session_timeout=60s']),
    );
    expect(cfg['autopilot_support_login']).toEqual(
      expect.arrayContaining(['statement_timeout=30s', 'idle_in_transaction_session_timeout=60s']),
    );
    // T-806: worker and privacy also carry a statement timeout (the gmail login keeps only the idle one).
    for (const login of ['autopilot_worker_login', 'autopilot_privacy_login']) {
      expect(cfg[login]).toEqual(
        expect.arrayContaining([
          'statement_timeout=600s',
          'idle_in_transaction_session_timeout=300s',
        ]),
      );
      expect(cfg[login]).toHaveLength(2);
    }
    expect(cfg['autopilot_gmail_login']).toEqual(['idle_in_transaction_session_timeout=300s']);
    expect(cfg['autopilot_mail_gate_login']).toEqual([
      'statement_timeout=5s',
      'idle_in_transaction_session_timeout=10s',
    ]);
    expect(cfg['autopilot_mail_login']).toEqual([
      'statement_timeout=30s',
      'idle_in_transaction_session_timeout=60s',
    ]);
    expect(cfg['autopilot_forward_login']).toEqual([
      'statement_timeout=30s',
      'idle_in_transaction_session_timeout=60s',
    ]);
    expect(cfg['autopilot_crawl_login']).toEqual(['idle_in_transaction_session_timeout=300s']);
  });

  it('the app login reaches app tables only through its group grants', async () => {
    await asLogin('autopilot_app_login', async (c) => {
      const { rows } = await c.query<{ ok: boolean }>(
        `SELECT has_table_privilege(current_user, 'public.applications', 'SELECT') AS ok`,
      );
      expect(rows[0]?.ok).toBe(true);
    });
  });
});
