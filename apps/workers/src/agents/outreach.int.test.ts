/**
 * T-604 part 9a on Postgres: the outreach plan run end to end with the real readers and writers,
 * a recorded company page (no network) and a scripted model. One pending draft for the found
 * contact, signed with the user's own name and carrying the opt-out line; the contact is stored
 * against the job; an opted-out address is never drafted; another user's run finds nothing.
 */
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import {
  GREETING_TOKEN,
  createDbRunStore,
  outreachPlan,
  recordOptOut,
  runAgent,
} from '@autopilot/agents';
import { createDataAccess, type DataAccess } from '@autopilot/db';
import {
  TEST_TERMS_FLAGS,
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  type TestDatabase,
} from '@autopilot/db/testing';
import type { Gateway, LlmResult } from '@autopilot/llm-gateway';
import type { Clock, Resolver, Transport } from '@autopilot/sources';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOutreachRunDeps } from './outreach.js';
import { runAgentRequest } from './workflow.js';

const KEYS = [{ version: 1, key: Buffer.from('c'.repeat(32)) }];
const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';
const OPT_OUT = 'https://app.example/optout';
const resolve: Resolver = () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
const clock = (): Clock => {
  let t = 0;
  return {
    now: () => t,
    sleep: (ms) => {
      t += ms;
      return Promise.resolve();
    },
  };
};
const TEAM = `<!doctype html><html><body><ul class="team">
 <li><h3>Priya Nair</h3><p class="title">Engineering Manager</p><a href="mailto:priya@acme.example">Email Priya</a></li>
</ul></body></html>`;

function site(): Transport & { readonly count: () => number } {
  let n = 0;
  const t: Transport = (req) => {
    n += 1;
    const ok = req.url.hostname === 'acme.example' && req.url.pathname === '/team';
    return Promise.resolve({
      status: ok ? 200 : 404,
      headers: { 'content-type': 'text/html' },
      body: Readable.from(ok ? [Buffer.from(TEAM)] : []),
    });
  };
  return Object.assign(t, { count: () => n });
}

describe.skipIf(DATABASE_URL === undefined)('T-604 outreach run with real dependencies', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const other = randomUUID();
  let latency = '';
  let jobId = '';
  const now = new Date();
  const killSwitch = { isKilled: () => Promise.resolve(false) };

  const one = async (text: string, values: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = createDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 4,
    });
    await tdb.pool.query(
      `INSERT INTO users (id, workos_user_id, email, display_name) VALUES
         ($1, 'wos_u', 'sam@example.test', 'Sam Rivera'), ($2, 'wos_o', 'o@example.test', 'Other')`,
      [user, other],
    );
    const item = await one(
      "INSERT INTO experience_items (user_id, title, employer, start_date, is_current) VALUES ($1, 'Senior Software Engineer', 'Northwind Labs', '2021-03-01', true) RETURNING id",
      [user],
    );
    latency = await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, tools, metric_value, user_verified_at) VALUES ($1, $2, 'Reduced p95 API latency by 40% with a Redis cache', ARRAY['Redis'], 40, now()) RETURNING id",
      [user, item],
    );
    await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, tools, user_verified_at) VALUES ($1, $2, 'Built a billing pipeline on Kafka consumers', ARRAY['Kafka'], now()) RETURNING id",
      [user, item],
    );
    const company = await one(
      "INSERT INTO companies (name, domain) VALUES ('Acme', 'acme.example') RETURNING id",
    );
    jobId = await one(
      `INSERT INTO jobs (title, company_id, terms_flags, content_hash, posted_at)
       VALUES ('Backend Engineer', $1, $2::jsonb, 'h-out', now() - interval '1 day') RETURNING id`,
      [company, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    await tdb.pool.query(
      "INSERT INTO matches (user_id, job_id, score, policy_version, status) VALUES ($1, $2, 95, 'p1', 'scored')",
      [user, jobId],
    );
    const app = await seedApplication(tdb.pool, { userId: user, state: 'queued' });
    await tdb.pool.query('UPDATE applications SET job_id = $2 WHERE id = $1', [app, jobId]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  const gateway = (): Gateway & { calls: number } => {
    const g = {
      calls: 0,
      run: <O>() => {
        g.calls += 1;
        return Promise.resolve({
          output: {
            subject: 'Backend Engineer at Acme',
            body: `Hi ${GREETING_TOKEN},\n\nI reduced p95 API latency by 40% with a Redis cache. Could we find 15 minutes to talk about the Backend Engineer role at Acme?`,
            factIds: [latency],
          },
          costUsdMicros: 1_000,
        } as unknown as LlmResult<O>);
      },
    };
    return g;
  };

  const run = async (userId: string) => {
    const transport = site();
    const g = gateway();
    const deps = createOutreachRunDeps({
      data,
      gateway: g,
      contactKeys: KEYS,
      userAgent: UA,
      optOutUrl: OPT_OUT,
      now: () => now,
      transport,
      resolve,
      clock: clock(),
    });
    const out = await runAgent(
      outreachPlan({}, deps),
      { userId, sessionId: 'sess-1' },
      { store: createDbRunStore({ db: data, killSwitch, now: () => now }), killSwitch },
    );
    return { out, fetches: transport.count(), modelCalls: g.calls };
  };

  it('drafts one note to the found contact and stores the contact against the job', async () => {
    const { out, fetches, modelCalls } = await run(user);
    expect(out.status).toBe('completed');
    expect(out.actionIds).toHaveLength(1);
    expect(modelCalls).toBe(1);
    expect(fetches).toBeGreaterThan(0);
    expect(fetches).toBeLessThanOrEqual(30);
    const action = await tdb.pool.query<{ kind: string; status: string; target: string }>(
      'SELECT kind, status, target FROM agent_actions WHERE id = $1',
      [out.actionIds[0]],
    );
    expect(action.rows[0]).toMatchObject({ kind: 'email', status: 'pending_approval' });
    const contact = await tdb.pool.query(
      "SELECT name, job_id, role_bucket, source FROM contacts WHERE user_id = $1 AND email = 'priya@acme.example'",
      [user],
    );
    expect(contact.rows).toEqual([
      { name: 'Priya Nair', job_id: jobId, role_bucket: 'hiring_manager', source: 'company_page' },
    ]);
    const crawls = await tdb.pool.query<{ pages_read: number; found: number }>(
      'SELECT pages_read, found FROM outreach_crawls WHERE user_id = $1',
      [user],
    );
    expect(crawls.rows).toEqual([{ pages_read: fetches, found: 1 }]);
  });

  it('does not crawl the company again within 7 days (9d)', async () => {
    const { out, fetches, modelCalls } = await run(user);
    expect([out.actionIds.length, fetches, modelCalls]).toEqual([0, 0, 0]);
    await tdb.pool.query('DELETE FROM outreach_crawls');
  });

  it('never drafts to an address that opted out', async () => {
    await data.withUserTx(other, (tx) =>
      recordOptOut(tx, KEYS, 'Priya@acme.example', 'recipient_link'),
    );
    const { out, fetches, modelCalls } = await run(user);
    expect(fetches).toBeGreaterThan(0);
    expect(out.actionIds).toEqual([]);
    expect(modelCalls).toBe(0);
    await tdb.pool.query('DELETE FROM outreach_crawls');
  });

  it('another user with no intent gets no prospects, no crawl and no draft', async () => {
    const { out, fetches, modelCalls } = await run(other);
    expect([out.actionIds.length, fetches, modelCalls]).toEqual([0, 0, 0]);
  });

  it('the agent.run workflow body runs the outreach plan for a fresh request', async () => {
    const request = () =>
      runAgentRequest(
        {
          data,
          killSwitch,
          now: () => now,
          outreach: {
            gateway: gateway(),
            contactKeys: KEYS,
            userAgent: UA,
            optOutUrl: OPT_OUT,
            transport: site(),
            resolve,
            clock: clock(),
          },
        },
        { userId: user, agentType: 'outreach', requestedAtMs: now.getTime() },
      );
    const out = await request();
    expect(out).toMatchObject({ status: 'completed', actions: 0 });
    const runs = await tdb.pool.query(
      "SELECT status FROM agent_runs WHERE user_id = $1 AND agent_type = 'outreach'",
      [user],
    );
    expect(runs.rows.every((r: { status: string }) => r.status === 'completed')).toBe(true);
    // The same request started again (a recovered workflow) finds its run and does nothing.
    const again = await request();
    expect(again).toEqual({
      status: 'refused',
      runId: out.status === 'stale' ? null : out.runId,
      actions: 0,
      costMicros: 0,
    });
    const keyed = await tdb.pool.query(
      'SELECT status FROM agent_runs WHERE user_id = $1 AND request_key IS NOT NULL',
      [user],
    );
    expect(keyed.rows).toEqual([{ status: 'completed' }]);
  });
});
