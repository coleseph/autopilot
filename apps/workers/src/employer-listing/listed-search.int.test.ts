/**
 * T-968 part 4: a listed employer job goes through the same steps as a crawled one (T-824) and is
 * found by search with exactly the pay and places the employer gave (T-961). Closing it takes it out
 * of search in the same transaction, with no worker in between.
 */
import type { DataAccess } from '@autopilot/db';
import { DATABASE_URL, loginDataAccess } from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, describe, expect, it as vitestIt } from 'vitest';
import { runDedupePass } from '../dedupe/pass.js';
import { runSearchReconcile } from '../dedupe/search-reconcile.js';
import { runRulesPass } from '../enrich/rules.js';
import { useListingRig, type ListingRig } from './listing-rig.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('T-968 listed jobs in search', () => {
  const rig = useListingRig();
  const opened: { close(): Promise<void> }[] = [];
  afterAll(async () => {
    for (const d of opened) await d.close();
  });

  const steps = async (r: ListingRig) => {
    const data = await loginDataAccess(r.tdb, 'worker', { max: 4 });
    opened.push(data);
    return {
      data,
      run: async (d: DataAccess = data) => {
        await runRulesPass(d);
        await runDedupePass(d);
      },
      found: async (id: string) =>
        (
          await r.tdb.pool.query<Record<string, unknown>>(
            `SELECT s.source_tiers, s.pay_min_annual::float8 AS min, s.pay_max_annual::float8 AS max,
                    s.remote_type, s.place_ids, r.open
               FROM jobs j JOIN job_roles r ON r.id = j.role_id JOIN job_search s ON s.role_id = r.id
              WHERE j.external_id = $1`,
            [id],
          )
        ).rows[0],
    };
  };

  it('T-968 AC 5: a listed job is found by search with the pay, work type and places the employer stated', async () => {
    const r = await rig();
    const s = await steps(r);
    const id = await r.publish({
      // The text says something else on purpose: the fields win.
      description: 'Fully remote. Pay: $20 - $30 per hour. Join our payments team in Denver, CO.',
      pay: { min: 60, max: 75.5, currency: 'USD', period: 'hour' },
      remotePolicy: 'hybrid',
    });
    await r.tick();
    await s.run();
    expect(await s.found(id)).toEqual({
      source_tiers: ['employer_posted'],
      min: 124_800,
      max: 157_040,
      remote_type: 'hybrid',
      place_ids: [r.places.austin.id],
      open: true,
    });
    expect(await r.publicCopy(id)).toMatchObject({ comp_source: 'employer', comp_period: 'hour' });
    // T-830: and with the hourly figures as the employer wrote them, also after the rules ran.
    const written = await r.tdb.pool.query(
      `SELECT pay_orig_min::float8 AS min, pay_orig_max::float8 AS max FROM jobs WHERE external_id = $1`,
      [id],
    );
    expect(written.rows).toEqual([{ min: 60, max: 75.5 }]);
  });

  it('T-968 D12: closing takes the job out of search at once, and reopening brings it back after the checks', async () => {
    const r = await rig();
    const s = await steps(r);
    const id = await r.publish();
    await r.tick();
    await s.run();
    expect(await s.found(id)).toBeDefined();
    await r.close(id);
    expect(await s.found(id)).toBeUndefined();
    // The role's own state follows, and does not bring the row back.
    await runSearchReconcile(s.data);
    const role = await r.tdb.pool.query<{ open: boolean }>(
      'SELECT r.open FROM job_roles r JOIN jobs j ON j.role_id = r.id WHERE j.external_id = $1',
      [id],
    );
    expect(role.rows).toEqual([{ open: false }]);
    expect(await s.found(id)).toBeUndefined();
    await r.reopen(id);
    await r.tick();
    await s.run();
    expect(await s.found(id)).toMatchObject({ open: true });
  });

  it('T-968 AC 5: the employer’s copy leads the role it shares with a crawled one', async () => {
    const r = await rig('Initech');
    const s = await steps(r);
    const company = await r.tdb.pool.query<{ id: string }>(
      `INSERT INTO companies (name, normalized_name, domain) VALUES ('Initech', 'initech', $1) RETURNING id`,
      [r.domain],
    );
    const text = 'Build and run our payments service with a small team. '.repeat(8);
    const crawled = await r.tdb.pool.query<{ id: string }>(
      `INSERT INTO jobs (company_id, external_id, title, normalized_title, location, remote_type, description_text,
                         content_hash, first_seen_at, last_seen_at, terms_flags)
         SELECT $1, 'crawled', 'Backend engineer', 'backend engineer', 'Austin, TX', 'onsite', $2, 'h', now(), now(),
                '{"v":1,"source":"x1","access":"public_api","automatedApply":"allowed","attributionRequired":false,"rawRetentionDays":0,"reviewedAt":"2026-12-31"}'
         RETURNING id`,
      [company.rows[0]?.id, text],
    );
    await s.run();
    const id = await r.publish({ description: text });
    expect(await r.tick()).toMatchObject({ listed: 1 });
    await s.run();
    /** Which of the two copies leads, the crawled one first; both are in one role. */
    const sharedRole = async () => {
      const { rows } = await r.tdb.pool.query<{ role_id: string; lead: boolean }>(
        `SELECT j.role_id, r.primary_job_id = j.id AS lead FROM jobs j JOIN job_roles r ON r.id = j.role_id
          WHERE j.id = $1 OR j.external_id = $2 ORDER BY lead`,
        [crawled.rows[0]?.id, id],
      );
      expect(new Set(rows.map((x) => x.role_id)).size).toBe(1);
      return rows.map((x) => x.lead);
    };
    expect(await sharedRole()).toEqual([false, true]);

    // Held: the employer's text leaves search at once. The crawled copy is open, so the next
    // reconcile (every 10 minutes) puts the role back, built from that copy.
    await r.edit(id, { description: `${text} Please send your salary history with it.` });
    expect(await r.tick()).toMatchObject({ held: 1 });
    expect(await s.found(id)).toBeUndefined();
    await runSearchReconcile(s.data);
    expect(await s.found('crawled')).toMatchObject({ open: true, source_tiers: ['job_board'] });
    const lead = await r.tdb.pool.query<{ primary_job_id: string }>(
      'SELECT r.primary_job_id FROM job_roles r JOIN jobs j ON j.role_id = r.id WHERE j.external_id = $1',
      ['crawled'],
    );
    expect(lead.rows).toEqual([{ primary_job_id: crawled.rows[0]?.id }]);

    // Let through by staff (held.int.test.ts) and listed again, it finds the same role and leads it.
    await r.tdb.pool.query(
      `UPDATE employer_jobs SET status = 'checking', cleared_codes = hold_codes, cleared_revision = revision,
              hold_codes = '{}' WHERE id = $1`,
      [id],
    );
    expect(await r.tick()).toMatchObject({ listed: 1 });
    await s.run();
    expect(await sharedRole()).toEqual([false, true]);
  });
});
