/**
 * T-968 part 4 against real Postgres 16, as the deployed listing login (docs/design/T-968.md section 8,
 * tests 2 and 5): what is listed, what is held for a person, what waits, and what comes down.
 */
import { DATABASE_URL } from '@autopilot/db/testing';
import { describe, expect, it } from 'vitest';
import { custom, formOf, library, useListingRig } from './listing-rig.js';

const FEE = 'You must pay a fee of $50 to start.';

describe.skipIf(DATABASE_URL === undefined)('T-968 listing worker', () => {
  const rig = useListingRig();

  it('T-968 AC 5: a job that asks for a payment is held and never reaches jobs; a clean one is listed as employer_posted', async () => {
    const r = await rig();
    const bad = await r.publish({ description: `Great role. ${FEE}` });
    const good = await r.publish();
    expect(await r.tick()).toMatchObject({ listed: 1, held: 1, error: 0 });
    expect(await r.job(bad)).toMatchObject({
      status: 'held',
      hold_codes: ['scam_score'],
      hold_findings: [{ code: 'scam_score', rule: 'payment_request' }],
      job_id: null,
    });
    expect(await r.publicCopy(bad)).toBeUndefined();
    expect(await r.job(good)).toMatchObject({ status: 'listed', hold_codes: [] });
    expect(await r.publicCopy(good)).toMatchObject({
      title: 'Backend engineer',
      source_tier: 'employer_posted',
      comp_source: 'employer',
      comp_period: 'year',
      pay_min: '120000',
      pay_max: '150000',
      location: 'Austin, TX',
      remote_type: 'onsite',
      closed_at: null,
      domain: r.domain,
      schema: { ats: 'autopilot', source: 'native', fields: [{ key: 'lib_email' }] },
    });
    expect(await r.audits(bad)).toEqual(['job.held']);
    expect(await r.audits(good)).toEqual(['job.listed']);
    // Nothing is left to do.
    expect(await r.tick()).toMatchObject({ listed: 0, held: 0 });
  });

  it('T-968 AC 5: with the embedder down a job stays checking, and is listed once it is back', async () => {
    const r = await rig();
    const id = await r.publish({}, formOf(custom('why', 'Why this team?')));
    r.vectors.down = true;
    expect(await r.tick()).toMatchObject({ listed: 0, held: 0, error: 1 });
    expect((await r.job(id)).status).toBe('checking');
    expect(await r.publicCopy(id)).toBeUndefined();
    r.vectors.down = false;
    // It waits two minutes before it is taken up again.
    expect(await r.tick()).toMatchObject({ listed: 0, error: 0 });
    await r.tdb.pool.query(
      `UPDATE employer_jobs SET check_tried_at = now() - interval '3 minutes' WHERE id = $1`,
      [id],
    );
    expect(await r.tick()).toMatchObject({ listed: 1 });
  });

  it('T-968 AC 2: a rewording only the embedder recognises is refused, a near miss is held, and both name the question', async () => {
    const r = await rig();
    const reworded = 'How big was the cheque you took home before this?';
    const near = 'Tell us about your finances';
    r.vectors.close.set(reworded, { rule: 'salary_history', score: 0.93 });
    r.vectors.close.set(near, { rule: 'salary_history', score: 0.8 });
    const a = await r.publish({}, formOf(custom('pay', reworded)));
    const b = await r.publish({}, formOf(custom('fin', near)));
    const c = await r.publish({}, formOf(custom('ok', 'Why this team?')));
    expect(await r.tick()).toMatchObject({ listed: 1, held: 2 });
    expect((await r.job(a)).hold_findings).toEqual([
      { code: 'blocked_question', rule: 'salary_history', field: 'pay' },
    ]);
    expect((await r.job(b)).hold_findings).toEqual([
      { code: 'near_blocked_question', rule: 'salary_history', field: 'fin' },
    ]);
    expect((await r.job(c)).status).toBe('listed');
    // Only the questions were sent, never the job text or a name.
    expect(new Set(r.vectors.seen)).toEqual(new Set([reworded, near, 'Why this team?']));
  });

  it('T-968 AC 2: the job text may not ask for what a form may not', async () => {
    const r = await rig();
    const id = await r.publish({
      description: 'We offer health insurance.\nPlease include your salary history.',
    });
    await r.tick();
    expect((await r.job(id)).hold_findings).toEqual([
      { code: 'description_asks_blocked', rule: 'salary_history' },
    ]);
  });

  it('T-968 AC 2: a flagged question passes with a reason, and is held when the job moves to a place that blocks it', async () => {
    const r = await rig();
    const ask = 'Do you consent to a background check?';
    const id = await r.publish({}, formOf(custom('bg', ask)));
    const version = await r.tdb.pool.query<{ v: string }>(
      'SELECT live_form_version_id AS v FROM employer_jobs WHERE id = $1',
      [id],
    );
    await r.tdb.pool.query(
      `INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
         SELECT org_id, created_by, 'job.flag_reason.role_requirement', 'job_question', $2, 't' FROM employer_jobs WHERE id = $1`,
      [id, `${version.rows[0]?.v ?? ''}:bg`],
    );
    expect(await r.tick()).toMatchObject({ listed: 1 });
    await r.edit(id, { placeIds: [r.places.fresno.id] });
    expect(await r.tick()).toMatchObject({ held: 1 });
    expect((await r.job(id)).hold_findings).toEqual([
      { code: 'blocked_question', rule: 'background_check_timing', field: 'bg' },
    ]);
  });

  it('a job edited, closed or taken by another worker while it is checked is never listed on the old answer', async () => {
    const r = await rig();
    const why = formOf(custom('why', 'Why this team?'));
    const id = await r.publish({}, why);
    let once = true;
    r.vectors.during = async () => {
      if (!once) return;
      once = false;
      await r.edit(id, { description: FEE });
      // The job changed, so a second worker may take it at once; the first still holds nothing.
      expect(await r.tick()).toMatchObject({ held: 1 });
    };
    expect(await r.tick()).toMatchObject({ stale: 1, listed: 0 });
    expect((await r.job(id)).hold_codes).toEqual(['scam_score']);
    expect(await r.publicCopy(id)).toBeUndefined();
    const other = await r.publish({}, why);
    r.vectors.during = () => r.close(other);
    expect(await r.tick()).toMatchObject({ stale: 1, listed: 0 });
    expect((await r.job(other)).status).toBe('closed');
  });

  it('two workers never check the same job at once', async () => {
    const r = await rig();
    await Promise.all([r.publish(), r.publish(), r.publish(), r.publish()]);
    const rounds = await Promise.all([r.tick(), r.tick(), r.tick()]);
    expect(rounds.reduce((n, x) => n + x.listed, 0)).toBe(4);
    expect(rounds.reduce((n, x) => n + x.stale + x.error, 0)).toBe(0);
    // One company for the domain, however many first listings arrive together.
    const c = await r.tdb.pool.query('SELECT id FROM companies WHERE domain = $1', [r.domain]);
    expect(c.rowCount).toBe(1);
  });

  it('a stored form that our compiler could not have made is held', async () => {
    const r = await rig();
    const id = await r.publish();
    await r.tdb.pool.query('ALTER TABLE employer_form_versions DISABLE TRIGGER USER');
    await r.tdb.pool.query(
      `UPDATE employer_form_versions SET schema = jsonb_set(schema, '{fields,0,label}', '"Your bank PIN"') WHERE job_id = $1`,
      [id],
    );
    await r.tdb.pool.query('ALTER TABLE employer_form_versions ENABLE TRIGGER USER');
    await r.tick();
    expect((await r.job(id)).hold_codes).toEqual(['form_mismatch']);
  });

  it('T-968 AC 5: an edit is checked again; until then the old text stays, and a bad edit takes the posting down', async () => {
    const r = await rig();
    const id = await r.publish();
    await r.tick();
    await r.edit(id, { title: 'Senior backend engineer' });
    expect((await r.job(id)).status).toBe('checking');
    expect(await r.publicCopy(id)).toMatchObject({ title: 'Backend engineer', closed_at: null });
    expect(await r.tick()).toMatchObject({ listed: 1 });
    expect((await r.publicCopy(id))?.title).toBe('Senior backend engineer');
    await r.edit(id, { description: FEE });
    expect(await r.tick()).toMatchObject({ held: 1 });
    expect((await r.publicCopy(id))?.closed_at).not.toBeNull();
  });

  it('T-968 AC 3: a new form version reaches the same posting', async () => {
    const r = await rig();
    const id = await r.publish();
    await r.tick();
    const before = await r.publicCopy(id);
    await r.republish(id, formOf(library('email'), library('phone')));
    await r.tick();
    const after = await r.publicCopy(id);
    expect(after?.id).toBe(before?.id);
    expect(after?.schema.fields.map((f) => f.key)).toEqual(['lib_email', 'lib_phone']);
  });

  it('T-968 D12: closing takes the posting down at once, and reopening runs every check again', async () => {
    const r = await rig();
    const id = await r.publish();
    await r.tick();
    expect(await r.close(id)).toBe('closed');
    expect((await r.publicCopy(id))?.closed_at).not.toBeNull();
    expect(await r.reopen(id)).toBe('checking');
    expect((await r.publicCopy(id))?.closed_at).not.toBeNull();
    expect(await r.tick()).toMatchObject({ listed: 1 });
    expect((await r.publicCopy(id))?.closed_at).toBeNull();
  });

  it('T-968 D12: a job closes when its closing date passes', async () => {
    const r = await rig();
    const id = await r.publish({ closingAt: new Date(Date.now() + 60_000) });
    expect(await r.tick()).toMatchObject({ listed: 1, closed: 0 });
    await r.tdb.pool.query(
      `UPDATE employer_jobs SET closing_at = now() - interval '1 second' WHERE id = $1`,
      [id],
    );
    expect(await r.tick()).toMatchObject({ closed: 1 });
    expect((await r.job(id)).status).toBe('closed');
    expect((await r.publicCopy(id))?.closed_at).not.toBeNull();
    expect(await r.audits(id)).toEqual(['job.listed', 'job.closed_due']);
  });

  it('a newer register checks listed jobs again, once', async () => {
    const r = await rig();
    const id = await r.publish();
    await r.tick(1);
    await r.tdb.pool.query(
      `UPDATE employer_jobs SET check_tried_at = now() - interval '3 minutes' WHERE id = $1`,
      [id],
    );
    expect(await r.tick(1)).toMatchObject({ listed: 0 });
    expect(await r.tick(2)).toMatchObject({ listed: 1 });
    expect((await r.job(id)).checked_register_version).toBe(2);
    expect(await r.audits(id)).toEqual(['job.listed', 'job.rechecked']);
  });

  it('T-968 AC 6: a job of an organisation that is no longer verified is not taken up', async () => {
    const r = await rig();
    const id = await r.publish();
    await r.tdb.pool.query(
      `UPDATE employer_orgs SET verification_status = 'lapsed' WHERE id = $1`,
      [r.org],
    );
    expect(await r.tick()).toMatchObject({ listed: 0, held: 0, not_verified: 0 });
    expect((await r.job(id)).status).toBe('checking');
  });

  it("an organisation that uses another company's name is held, and what staff cleared passes for that revision only", async () => {
    const first = await rig('Globex, Inc.');
    await first.publish();
    expect(await first.tick()).toMatchObject({ listed: 1 });
    const second = await rig('GLOBEX');
    const id = await second.publish();
    expect(await second.tick()).toMatchObject({ held: 1 });
    expect((await second.job(id)).hold_codes).toEqual(['company_name_in_use']);
    await second.tdb.pool.query(
      `UPDATE employer_jobs SET status = 'checking', hold_codes = '{}', cleared_codes = '{company_name_in_use}', cleared_revision = revision WHERE id = $1`,
      [id],
    );
    expect(await second.tick()).toMatchObject({ listed: 1 });
    expect((await second.publicCopy(id))?.domain).toBe(second.domain);
  });
});
