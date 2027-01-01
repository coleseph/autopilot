/**
 * What staff decide about a held job, and what the listing worker does next (T-968 part 4b,
 * docs/design/T-968.md section 5): the real staff function, the real worker, one database.
 */
import { randomUUID } from 'node:crypto';
import { employerJobGet } from '@autopilot/db';
import { connectSupport, withStaffTx, type StaffTx } from '@autopilot/db/support';
import { expect, it, describe } from 'vitest';
import { formOf, library, TRACE, useListingRig, type ListingRig } from './listing-rig.js';

const ASK = 'Please send your salary history with your application.';

describe.skipIf(process.env['DATABASE_URL'] === undefined)('T-968 held jobs', () => {
  const rig = useListingRig();

  /** Runs `fn` as a new admin with a security key, through the console's own login role. */
  async function asAdmin<T>(r: ListingRig, fn: (tx: StaffTx, admin: string) => Promise<T>) {
    const admin = randomUUID();
    await r.tdb.pool.query(
      `INSERT INTO staff_users (id, auth_subject, email, role) VALUES ($1, $2, $3, 'admin')`,
      [admin, `sub-${admin}`, `${admin}@corp.test`],
    );
    await r.tdb.pool.query(
      `INSERT INTO staff_security_keys (staff_user_id, credential_id, public_key, aaguid) VALUES ($1, $2, 'AQID', $3)`,
      [admin, `cred-${admin}`, randomUUID()],
    );
    const conn = connectSupport(new URL(`/${r.tdb.name}`, process.env['DATABASE_URL']).href, 1);
    try {
      return await withStaffTx(conn.db, { traceId: TRACE }, (tx) => fn(tx, admin));
    } finally {
      await conn.close();
    }
  }
  const decide = async (r: ListingRig, jobId: string, decision: 'clear' | 'send_back') => {
    const { revision } = await r.job(jobId);
    const reason = decision === 'clear' ? 'text_is_fine' : 'text_needs_change';
    return asAdmin(r, (tx, admin) =>
      tx.decideHeldJob(admin, { jobId, revision, decision, reason }),
    );
  };

  it('T-968 AC 5: a job staff let through is checked once more and listed; a later edit is held again', async () => {
    const r = await rig();
    const id = await r.publish({ description: `Our team builds bridges. ${ASK}` });
    expect(await r.tick()).toMatchObject({ held: 1 });
    expect(await decide(r, id, 'clear')).toBe('cleared');
    // The worker takes it at once: the two-minute wait is for jobs whose check failed.
    expect(await r.tick()).toMatchObject({ listed: 1 });
    expect(await r.publicCopy(id)).toMatchObject({ closed_at: null });
    await r.edit(id, { description: `Our team builds roads. ${ASK}` });
    expect(await r.tick()).toMatchObject({ held: 1 });
    expect((await r.publicCopy(id))?.closed_at).not.toBeNull();
    expect(await r.audits(id)).toEqual(['job.held', 'job.staff_cleared', 'job.listed', 'job.held']);
  });

  it('what staff let through is for that form too: a new form alone is held again', async () => {
    const r = await rig();
    const id = await r.publish({ description: `Our team builds bridges. ${ASK}` });
    await r.tick();
    expect(await decide(r, id, 'clear')).toBe('cleared');
    expect(await r.tick()).toMatchObject({ listed: 1 });
    const before = (await r.job(id)).revision;
    await r.republish(id, formOf(library('email'), library('phone')));
    expect((await r.job(id)).revision).toBe(before + 1);
    expect(await r.tick()).toMatchObject({ held: 1 });
    expect((await r.job(id)).hold_codes).toEqual(['description_asks_blocked']);
  });

  it('letting one thing through does not let another through', async () => {
    const r = await rig();
    const id = await r.publish({ description: `Our team builds bridges. ${ASK}` });
    await r.tick();
    await r.tdb.pool.query(`UPDATE employer_jobs SET hold_codes = '{scam_score}' WHERE id = $1`, [
      id,
    ]);
    expect(await decide(r, id, 'clear')).toBe('cleared');
    expect(await r.tick()).toMatchObject({ held: 1 });
    expect((await r.job(id)).hold_codes).toEqual(['description_asks_blocked']);
  });

  it('a job sent back tells the employer why, and publishing the corrected text lists it', async () => {
    const r = await rig();
    const id = await r.publish({ description: `Our team builds bridges. ${ASK}` });
    await r.tick();
    expect(await decide(r, id, 'send_back')).toBe('sent_back');
    expect(await r.as((tx) => employerJobGet(tx, id))).toMatchObject({
      status: 'draft',
      holdCodes: ['description_asks_blocked'],
    });
    expect(await r.tick()).toMatchObject({ listed: 0, held: 0 });
    await r.edit(id, { description: 'Our team builds bridges.' });
    await r.republish(id, formOf(library('email')));
    expect((await r.job(id)).hold_codes).toEqual([]);
    expect(await r.tick()).toMatchObject({ listed: 1 });
  });
});
