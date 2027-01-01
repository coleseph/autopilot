/**
 * T-824 on real Postgres: the steps between "stored" and "searchable". AC 2 (no model budget still
 * ends with rules, duplicates and search done), AC 3 (two workers on one step never do a job twice)
 * and AC 4 (every step says how long its oldest job has waited).
 *
 * A trigger in the test database counts each write of a step's result, so "never twice" is read from
 * the table itself and not from what the passes report.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import {
  ensureJobSources,
  importTitleCatalog,
  PROCESSING_STAGES,
  readStageLag,
  refreshRolesAfterListing,
  upsertDiscoveredJobs,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import {
  createEmbedder,
  createGateway,
  createMemoryLedger,
  createReplayEmbeddingTransport,
  EMBEDDING_MODEL,
} from '@autopilot/llm-gateway';
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { runDedupePass } from '../dedupe/pass.js';
import { runEmbedJobsPass } from '../embed/pass.js';
import { runEnrichPass } from '../enrich/pass.js';
import { runRulesPass } from '../enrich/rules.js';
import { posting } from './processing-rig.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('T-824 processing steps', () => {
  let tdb: TestDatabase;
  /** Two workers: each has its own connections, as two processes have. */
  let one: DataAccess;
  let two: DataAccess;
  let sourceId = '';
  const boards: string[] = [];
  const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await tdb.pool.query<T>(text, params)).rows;
  const sys = <T>(fn: (tx: Tx) => Promise<T>) =>
    one.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);

  /** Stores postings `from` to `from + count`, 25 to a company. */
  async function store(from: number, count: number): Promise<void> {
    for (let at = 0; at < count; at += 25) {
      const jobs = Array.from({ length: Math.min(25, count - at) }, (_, i) =>
        posting(from + at + i),
      );
      const boardId = boards[(at / 25) % boards.length] ?? '';
      await sys((tx) => upsertDiscoveredJobs(tx, { sourceId, boardId, jobs }));
    }
  }
  /** How often each job was written by a step, as "times written" to "number of jobs". */
  const writes = async (stage: string) =>
    Object.fromEntries(
      (
        await q<{ times: number; jobs: number }>(
          `SELECT times, count(*)::int AS jobs FROM
             (SELECT count(*)::int AS times FROM step_writes WHERE stage = $1 GROUP BY job_id) w
            GROUP BY times`,
          [stage],
        )
      ).map((r) => [r.times, r.jobs]),
    );
  const spentGateway = () =>
    createGateway({
      consent: allowAllConsent(),
      transport: {
        kind: 'replay',
        send: () => Promise.reject(new Error('a spent budget must stop the call')),
      },
      ledger: createMemoryLedger(),
      limits: { userDailyMicros: 0, routeDailyMicros: {}, defaultRouteDailyMicros: 0 },
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    one = await loginDataAccess(tdb, 'worker', { max: 4 });
    two = await loginDataAccess(tdb, 'worker', { max: 4 });
    await importTitleCatalog(tdb.pool, []);
    const ids = await sys((tx) =>
      ensureJobSources(tx, [
        {
          key: 'fixture_ats',
          name: 'Fixture',
          terms: { ...TEST_TERMS_FLAGS, source: 'fixture_ats' },
          licenceNote: 'test',
        },
      ]),
    );
    sourceId = ids.get('fixture_ats') ?? '';
    for (let c = 0; c < 8; c += 1) {
      const [company] = await q<{ id: string }>(
        'INSERT INTO companies (name) VALUES ($1) RETURNING id',
        [`Company ${String(c)}`],
      );
      const [board] = await q<{ id: string }>(
        "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'fixture', $2, 'import') RETURNING id",
        [company?.id, `c${String(c)}`],
      );
      boards.push(board?.id ?? '');
    }
    await q(`
      CREATE TABLE step_writes (stage text NOT NULL, job_id uuid NOT NULL);
      CREATE FUNCTION note_step_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        INSERT INTO step_writes VALUES (TG_ARGV[0], NEW.id);
        RETURN NULL;
      END $$;
      CREATE TRIGGER note_rules AFTER UPDATE OF enriched_hash ON jobs
        FOR EACH ROW EXECUTE FUNCTION note_step_write('rules');
      CREATE TRIGGER note_roles AFTER UPDATE OF dedupe_fingerprint ON jobs
        FOR EACH ROW WHEN (NEW.dedupe_fingerprint IS NOT NULL)
        EXECUTE FUNCTION note_step_write('roles');
      CREATE FUNCTION refuse_poison() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.title LIKE 'Poison%' THEN RAISE EXCEPTION 'this posting cannot be written'; END IF;
        IF TG_ARGV[0] = 'roles' AND NEW.title = 'Stuck' THEN RAISE EXCEPTION 'no role for it'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER refuse_poison BEFORE UPDATE OF enriched_hash ON jobs
        FOR EACH ROW EXECUTE FUNCTION refuse_poison('rules');
      CREATE TRIGGER refuse_stuck BEFORE UPDATE OF dedupe_fingerprint ON jobs
        FOR EACH ROW EXECUTE FUNCTION refuse_poison('roles')`);
  });
  afterAll(async () => {
    await two.close();
    await one.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    // Role history refuses to be emptied; only this test database may step around that.
    await q(`SET session_replication_role = replica;
             TRUNCATE step_writes, jobs, job_roles CASCADE;
             RESET session_replication_role`);
  });

  it('T-824 AC 2: with no model budget, rules, duplicates and search still finish', async () => {
    await store(0, 100);
    // Every job is wanted by somebody, so every job also waits for the model.
    await runRulesPass(one, { enrichAll: true });
    const model = await runEnrichPass({ data: one, gateway: spentGateway() }, { enrichAll: true });
    await runDedupePass(one);

    expect(model).toMatchObject({ enriched: 0, budgetExhausted: true });
    const [seen] = await q(
      `SELECT count(*) FILTER (WHERE enrich_level = 'basic' AND enriched_hash = content_hash)::int AS read,
              count(*) FILTER (WHERE enrich_status = 'pending')::int AS waiting_for_model,
              count(*) FILTER (WHERE duplicate_of IS NOT NULL)::int AS duplicates,
              count(*) FILTER (WHERE role_id IS NULL)::int AS without_role,
              (SELECT count(*)::int FROM job_search) AS searchable
         FROM jobs`,
    );
    expect(seen).toEqual({
      read: 100,
      waiting_for_model: 100,
      duplicates: 10,
      without_role: 0,
      searchable: 90,
    });
  });

  it('T-824 AC 3: two workers that refuse each other in turn leave no job behind', async () => {
    await store(3_000, 3);
    await runRulesPass(one);
    // One company, three units of one job. Each worker is refused the second job while the other
    // holds the company's lock for a job that is already done.
    const at = new Map<string, () => void>();
    const seen = new Map<string, Promise<void>>();
    const when = (name: string): Promise<void> => {
      const known = seen.get(name);
      if (known !== undefined) return known;
      const made = new Promise<void>((resolve) => at.set(name, resolve));
      seen.set(name, made);
      return made;
    };
    const mark = (name: string): void => {
      void when(name);
      at.get(name)?.();
    };
    /** Holds each of a worker's units before it begins and before it commits until a mark is set. */
    const paced = (data: DataAccess, who: string, waits: Record<string, string>): DataAccess => {
      let n = 0;
      const step = async (name: string): Promise<void> => {
        mark(name);
        const until = waits[name];
        if (until !== undefined) await when(until);
      };
      const withSystemTx: DataAccess['withSystemTx'] = async (ctx, fn) => {
        if (ctx.reason !== 'dedupe and ghost-score jobs') return data.withSystemTx(ctx, fn);
        n += 1;
        const unit = `${who}${String(n)}`;
        await step(`${unit} begins`);
        const result = await data.withSystemTx(ctx, async (tx) => {
          const r = await fn(tx);
          await step(`${unit} holds`);
          return r;
        });
        mark(`${unit} done`);
        return result;
      };
      return { ...data, withSystemTx };
    };
    const small = { unit: 1, width: 1 };
    const first = runDedupePass(
      paced(one, 'a', {
        'a1 begins': 'b1 done',
        'a1 holds': 'b2 done',
        'a2 begins': 'b3 holds',
        'a3 begins': 'b3 done',
        'a3 holds': 'b4 done',
      }),
      small,
    );
    const second = when('a1 begins').then(() =>
      runDedupePass(
        paced(two, 'b', {
          'b2 begins': 'a1 holds',
          'b3 begins': 'a1 done',
          'b3 holds': 'a2 done',
          'b4 begins': 'a3 holds',
        }),
        small,
      ),
    );
    const done = (await Promise.all([first, second])).map((r) => r.fingerprinted);
    expect(done).toEqual([1, 2]);
    expect(await writes('roles')).toEqual({ 1: 3 });
  });

  it('T-824 AC 3: two workers on the same step do every job once', async () => {
    await store(1_000, 600);
    const small = { unit: 20, width: 2 };
    const rules = await Promise.all([runRulesPass(one, small), runRulesPass(two, small)]);
    // The run that found the last units locked leaves them to the other; nothing is left over.
    expect(rules.map((r) => r.read).reduce((a, b) => a + b)).toBe(600);
    expect(await writes('rules')).toEqual({ 1: 600 });

    const roles = await Promise.all([runDedupePass(one, small), runDedupePass(two, small)]);
    expect(roles.map((r) => r.fingerprinted).reduce((a, b) => a + b)).toBe(600);
    expect(await writes('roles')).toEqual({ 1: 600 });
    const [seen] = await q(
      `SELECT count(DISTINCT role_id)::int AS roles, count(*) FILTER (WHERE role_id IS NULL)::int AS none
         FROM jobs`,
    );
    expect(seen).toEqual({ roles: 540, none: 0 });

    // Embedding: the leases hold while the provider works, so no text is sent twice.
    const sent: string[] = [];
    const replay = createReplayEmbeddingTransport();
    const embedder = createEmbedder({
      consent: allowAllConsent(),
      ledger: createMemoryLedger(),
      transport: {
        kind: 'replay',
        embed: (request) => {
          sent.push(...request.texts);
          return replay.embed(request);
        },
      },
    });
    const embedded = await Promise.all([
      runEmbedJobsPass({ data: one, embedder }),
      runEmbedJobsPass({ data: two, embedder }),
    ]);
    expect(embedded.map((e) => e.embedded).reduce((a, b) => a + b)).toBe(600);
    expect(sent).toHaveLength(600);
  });

  it('a second listing of one posting that arrives with the first still finds it', async () => {
    // One job to a unit, two claimers and two workers: the pair is always in different units.
    await store(2_008, 2);
    await runRulesPass(one);
    const each = { unit: 1, width: 2 };
    await Promise.all([runDedupePass(one, each), runDedupePass(two, each)]);
    await runDedupePass(one, each);
    const [seen] = await q(
      `SELECT count(*) FILTER (WHERE duplicate_of IS NOT NULL)::int AS duplicates,
              count(DISTINCT role_id)::int AS roles FROM jobs`,
    );
    expect(seen).toEqual({ duplicates: 1, roles: 1 });
  });

  it('one posting that cannot be written holds up no other, and leaves the queue after five runs', async () => {
    await store(3_000, 40);
    await q("UPDATE jobs SET title = 'Poison pill' WHERE external_id = 'p3007'");
    const first = await runRulesPass(one, { unit: 40 });
    expect(first).toMatchObject({ read: 39, setAside: 1, drained: true });
    for (let run = 0; run < 4; run += 1) await runRulesPass(one);
    const [poison] = await q("SELECT enrich_status FROM jobs WHERE external_id = 'p3007'");
    expect(poison).toEqual({ enrich_status: 'failed' });
    expect(await runRulesPass(one)).toMatchObject({ read: 0, setAside: 0 });
  });

  it('a cluster of postings that cannot be written holds up no good one, in the first run', async () => {
    await store(4_000, 200);
    // Side by side at the head of both lists: more than the failures in a row that end a run.
    const bad = "external_id BETWEEN 'p4000' AND 'p4059'";
    await q(`UPDATE jobs SET title = 'Poison pill', last_seen_at = now() + interval '1 hour'
              WHERE ${bad}`);
    expect(await runRulesPass(one, { unit: 20 })).toMatchObject({ read: 140, setAside: 60 });

    await q(`UPDATE jobs SET title = 'Nurse', normalized_title = 'nurse' WHERE ${bad}`);
    await runRulesPass(one);
    await q(`UPDATE jobs SET title = 'Stuck', first_seen_at = now() - interval '2 days'
              WHERE ${bad}`);
    expect(await runDedupePass(one, { unit: 20 })).toMatchObject({
      fingerprinted: 140,
      setAside: 60,
    });
  });

  it('a text whose cut falls inside an emoji gets its search row, and does not hold up its board', async () => {
    const text = `${'a '.repeat(3_999)}a\u{1F680} and more words after it`;
    const boardId = boards[0] ?? '';
    // As the crawl does it: the listing and the search rows of its roles in one transaction.
    const listing = (jobs: ReturnType<typeof posting>[]) =>
      sys(async (tx) => {
        await upsertDiscoveredJobs(tx, { sourceId, boardId, jobs });
        await refreshRolesAfterListing(tx, { boardId, closedJobIds: [], traceId: 'trace-t824' });
      });

    await listing([{ ...posting(6_001), descriptionText: text }, posting(6_002)]);
    await runRulesPass(one);
    expect(await runDedupePass(one)).toMatchObject({ fingerprinted: 2, setAside: 0 });
    expect(await q('SELECT count(*)::int AS n FROM job_search')).toEqual([{ n: 2 }]);

    // Both postings change in one listing, the first one to a text like the one above.
    await listing([
      { ...posting(6_001), descriptionText: `${text} again` },
      { ...posting(6_002), title: 'Forklift Operator' },
    ]);
    expect(await q("SELECT title FROM jobs WHERE external_id = 'p6002'")).toEqual([
      { title: 'Forklift Operator' },
    ]);
  });

  it('T-824 AC 4: each step reports how long its oldest job has waited, and zero once it is done', async () => {
    const lag = () => sys((tx) => readStageLag(tx, EMBEDDING_MODEL));
    expect(await lag()).toEqual(Object.fromEntries(PROCESSING_STAGES.map((s) => [s, 0])));
    await store(4_000, 3);
    await q(
      "UPDATE jobs SET content_changed_at = now() - interval '1 hour' WHERE external_id = 'p4001'",
    );
    const stored = await lag();
    expect(stored.rules).toBeGreaterThanOrEqual(3_599);
    expect(stored.embed).toBeGreaterThanOrEqual(3_599);
    // The next steps wait for the rules, so one stopped step raises one alarm.
    expect(stored).toMatchObject({ roles: 0, model: 0 });

    await runRulesPass(one, { enrichAll: true });
    await q(
      "UPDATE jobs SET content_changed_at = now() - interval '1 hour', enriched_at = now() - interval '2 hours' WHERE external_id = 'p4002'",
    );
    const read = await lag();
    expect(read.rules).toBe(0);
    expect(read.roles).toBeGreaterThanOrEqual(3_599);
    expect(read.model).toBeGreaterThanOrEqual(7_199);

    await runDedupePass(one);
    const embedder = createEmbedder({
      consent: allowAllConsent(),
      transport: createReplayEmbeddingTransport(),
      ledger: createMemoryLedger(),
    });
    await runEmbedJobsPass({ data: one, embedder });
    expect(await lag()).toMatchObject({ rules: 0, roles: 0, embed: 0 });
  });

  it('a claimed text comes back when the worker that claimed it is gone', async () => {
    await store(5_000, 2);
    await runRulesPass(one);
    await q(
      "UPDATE jobs SET embed_claimed_at = now() - make_interval(secs => CASE external_id WHEN 'p5000' THEN 30 ELSE 400 END)",
    );
    const embedder = createEmbedder({
      consent: allowAllConsent(),
      transport: createReplayEmbeddingTransport(),
      ledger: createMemoryLedger(),
    });
    expect(await runEmbedJobsPass({ data: one, embedder })).toMatchObject({ embedded: 1 });
    expect(
      await q('SELECT external_id FROM jobs j JOIN job_embeddings e ON e.job_id = j.id'),
    ).toEqual([{ external_id: 'p5001' }]);
  });

  it('a changed posting goes through the rules and its role again, once', async () => {
    await store(6_000, 1);
    await runRulesPass(one);
    await runDedupePass(one);
    const marker = randomUUID();
    await sys((tx) =>
      upsertDiscoveredJobs(tx, {
        sourceId,
        boardId: boards[0] ?? '',
        jobs: [{ ...posting(6_000), title: 'Principal Data Engineer', descriptionText: marker }],
      }),
    );
    await runRulesPass(one);
    await runDedupePass(one);
    expect(await writes('rules')).toEqual({ 2: 1 });
    expect(await writes('roles')).toEqual({ 2: 1 });
    const found = await q(
      "SELECT 1 AS hit FROM job_search WHERE doc @@ to_tsquery('english', 'principal')",
    );
    expect(found).toHaveLength(1);
  });
});
