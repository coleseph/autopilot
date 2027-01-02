/**
 * T-968 part 4c: the employer worker as a process, over real Postgres with one login per loop. A
 * published job is listed by the running loop, its embedding call is in the model ledger, a company
 * claim is looked at, and the process stops cleanly.
 */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { withListingTx, withVerifierTx, listingRecordEmbedding } from '@autopilot/db';
import { DATABASE_URL, loginDatabase } from '@autopilot/db/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { startEmployerWorker, type RunningEmployerWorker } from './employer-main.js';
import { custom, formOf, useListingRig, type ListingRig } from './employer-listing/listing-rig.js';
import { loadEmployerWorkerConfig } from './employer-worker/config.js';

const at = (login: string) => `postgres://${login}@localhost/autopilot`;
const TRACE = 'd'.repeat(32);

/** The process as deployed, but with this database's own test logins. */
async function start(r: ListingRig, env: Record<string, string>): Promise<RunningEmployerWorker> {
  return startEmployerWorker({
    ...loadEmployerWorkerConfig({
      ENV: 'test',
      LISTING_DATABASE_URL: at('autopilot_listing_login'),
      VERIFIER_DATABASE_URL: at('autopilot_verifier_login'),
      HEALTH_PORT: '0',
      LLM_MODE: 'replay',
      ...env,
      LOG_LEVEL: 'error',
    }),
    LISTING_DATABASE_URL: await r.tdb.loginUrl('listing'),
    VERIFIER_DATABASE_URL: await r.tdb.loginUrl('verifier'),
  });
}

describe.skipIf(DATABASE_URL === undefined)('T-968: the employer worker process', () => {
  const rig = useListingRig();
  let running: RunningEmployerWorker | undefined;
  afterEach(async () => {
    await running?.stop();
    running = undefined;
  });

  it('T-968 AC 5: lists a published job, writes the ledger row, looks at claims and stops', async () => {
    const r = await rig();
    const id = await r.publish(
      {},
      formOf(custom('ours', 'Which part of the job would you like most?')),
    );
    const claim = randomUUID();
    await r.tdb.pool.query(
      `INSERT INTO employer_domain_claims (id, org_id, domain, method, token_hash, expires_at)
         VALUES ($1, $2, 'claim.invalid', 'dns', sha256('t'), now() - interval '1 minute')`,
      [claim, r.org],
    );
    running = await start(r, { EMPLOYER_LISTING: '1' });
    const ready = await fetch(`http://127.0.0.1:${String(running.healthPort)}/readyz`);
    expect(ready.status).toBe(200);
    await expect.poll(async () => (await r.job(id)).status, { timeout: 10_000 }).toBe('listed');
    const status = async () =>
      (
        await r.tdb.pool.query<{ status: string }>(
          'SELECT status FROM employer_domain_claims WHERE id = $1',
          [claim],
        )
      ).rows[0]?.status;
    await expect.poll(status, { timeout: 10_000 }).toBe('expired');
    const ledger = await r.tdb.pool.query<Record<string, unknown>>(
      'SELECT user_id, route, model, outcome, transport, output_tokens::int AS out FROM llm_calls',
    );
    expect(ledger.rows.length).toBeGreaterThan(0);
    for (const row of ledger.rows)
      expect(row).toEqual({
        user_id: null,
        route: 'embed',
        model: 'voyage-4-lite',
        outcome: 'ok',
        transport: 'replay',
        out: 0,
      });
    const { healthPort } = running;
    await running.stop();
    await expect(fetch(`http://127.0.0.1:${String(healthPort)}/healthz`)).rejects.toThrow();
  });

  it('lists nothing until listing is switched on, and still looks at claims', async () => {
    const r = await rig();
    const id = await r.publish();
    running = await start(r, {});
    const ready = await fetch(`http://127.0.0.1:${String(running.healthPort)}/readyz`);
    expect(ready.status).toBe(200);
    await running.stop();
    expect((await r.job(id)).status).toBe('checking');
    const tried = await r.tdb.pool.query(
      'SELECT 1 FROM employer_jobs WHERE id = $1 AND check_tried_at IS NOT NULL',
      [id],
    );
    expect(tried.rowCount).toBe(0);
  });

  it('does not start, and closes its logins, when the health port is taken', async () => {
    const r = await rig();
    const id = await r.publish();
    const other = createServer().listen(0, '127.0.0.1');
    await new Promise((done) => other.once('listening', done));
    const { port } = other.address() as AddressInfo;
    try {
      const env = { EMPLOYER_LISTING: '1', HEALTH_HOST: '127.0.0.1', HEALTH_PORT: String(port) };
      await expect(start(r, env)).rejects.toThrow('EADDRINUSE');
    } finally {
      await new Promise((done) => other.close(done));
    }
    const login = new URL(await r.tdb.loginUrl('listing')).username;
    const open = async () =>
      (
        await r.tdb.pool.query(
          'SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND usename = $1',
          [login],
        )
      ).rowCount;
    await expect.poll(open).toBe(0);
    expect((await r.job(id)).status).toBe('checking');
  });

  it('T-968 test 7: only the listing role writes the row, and never a negative one', async () => {
    const r = await rig();
    const row = {
      model: 'voyage-4-lite',
      tokens: 10,
      costUsdMicros: 1,
      outcome: 'ok',
      transport: 'live',
      traceId: TRACE,
    };
    const listing = await loginDatabase(r.tdb, 'listing');
    const verifier = await loginDatabase(r.tdb, 'verifier');
    const write = (over: Partial<typeof row>) =>
      withListingTx(listing, (tx) => listingRecordEmbedding(tx, { ...row, ...over }));
    await write({});
    await expect(write({ tokens: -1 })).rejects.toThrow();
    await expect(write({ costUsdMicros: -1 })).rejects.toThrow();
    await expect(
      withVerifierTx(verifier, (tx) => listingRecordEmbedding(tx, row)),
    ).rejects.toThrow();
    const n = await r.tdb.pool.query('SELECT 1 FROM llm_calls WHERE trace_id = $1', [TRACE]);
    expect(n.rowCount).toBe(1);
  });
});
