/**
 * T-969 part 3b (docs/design/T-969.md sections 3 and 4) on the real workflow engine and Postgres: one
 * application gives one copy, one receipt and one audit row, however often it is run; the last check
 * decides; and the copy holds what the person approved and nothing else.
 */
import { createHash, randomUUID } from 'node:crypto';
import { SharedApplicationPayload } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { employerSetStage, setDeployEnv } from '@autopilot/db';
import { DATABASE_URL } from '@autopilot/db/testing';
import { installTestTracer, originIt } from '@autopilot/observability/testing';
import { sendInApp, type InAppSendOutcome } from '@autopilot/sending';
import { afterAll, describe, expect, it as vitestIt } from 'vitest';
import { formOf, library } from '../employer-listing/listing-rig.js';
import { placeDrafted, sendRouteOpen } from '../draft/place.js';
import { drainOutboxOnce } from '../workflows/dispatcher.js';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import { forwarded, senderOf, type Sender } from './__tests__/delivery-rig.js';
import { useInAppRig, type InAppRig } from './__tests__/in-app-rig.js';
import { runSharedCopySweep, SHARED_FILE_MIN_AGE_MS } from './copy-sweep.js';
import type { SharedFiles } from './shared-files.js';
import { employerStageHandler } from './stage.js';
import { registerInAppDelivery, type InAppDeliveryDeps } from './workflow.js';

const it = originIt(vitestIt);
installTestTracer();
const trace = testTraceOrigin();
const SELF_ID = 'PLANTED-SELF-ID';
/** The stand-in bucket, for the sweep. Everything in it was stored just now. */
const storedFiles = (objects: Map<string, Uint8Array>): SharedFiles => ({
  erase: async (unreferenced, before) => {
    if (before.getTime() < Date.now()) return 0;
    const gone = await unreferenced([...objects.keys()]);
    for (const key of gone) objects.delete(key);
    return gone.size;
  },
});
const FORM = formOf(library('email'), library('resume'));

describe.skipIf(DATABASE_URL === undefined)('T-969 sending an application inside the app', () => {
  const rig = useInAppRig();
  // The engine and the workflow are registered once; each test points them at its own person.
  let current: InAppDeliveryDeps | undefined;
  let gaveUp: string[] = [];
  let workflow: ReturnType<typeof registerInAppDelivery> | undefined;
  const engine = async (r: InAppRig) => {
    if (workflow !== undefined) return workflow;
    const deps = (): InAppDeliveryDeps => {
      if (current === undefined) throw new Error('no test is running');
      return current;
    };
    configureEngine({
      systemDatabaseUrl: new URL(`/${r.org.tdb.name}`, DATABASE_URL).href,
      logLevel: 'error',
    });
    workflow = registerInAppDelivery({
      ...forwarded(deps),
      deployment: { env: 'prod', isProd: true, reasons: [] },
      logger: { info: () => undefined, warn: () => undefined },
      onGaveUp: (id) => gaveUp.push(id),
      retry: { maxAttempts: 3, intervalSeconds: 0.01, maxIntervalSeconds: 0.01 },
    });
    await launchEngine();
    return workflow;
  };
  afterAll(async () => {
    if (workflow !== undefined) await shutdownEngine();
  });

  /** One more application of this person, with a resume to render, placed on automatic. */
  const apply = async (r: InAppRig, s: Sender, form = FORM) => {
    const { id } = await r.drafted(form);
    await s.writeResume(id);
    const selfId = await s.answerRest(id, SELF_ID);
    await placeDrafted(
      { data: r.data, routeOpen: sendRouteOpen },
      { userId: r.user, applicationId: id, trace },
    );
    expect(await r.head(id)).toEqual({ state: 'auto_ready', lane: 'auto', reasons: [] });
    return { id, selfId };
  };
  const ready = async (form = FORM) => {
    const r = await rig();
    const s = await senderOf(r);
    // The resume and the voluntary questions are groups of their own in the approval.
    await r.grant({ answerGroups: ['contact', 'history', 'self_id'] });
    current = s.deps;
    gaveUp = [];
    return { r, s, ...(await apply(r, s, form)) };
  };
  const run = async (r: InAppRig, id: string, workflowId = randomUUID()) =>
    (await (
      await engine(r)
    ).run({ userId: r.user, applicationId: id }, { workflowId })) as InAppSendOutcome;

  it('T-969 AC 1: one application gives one copy, one receipt and one audit row, also when it is run again', async () => {
    const { r, s, id } = await ready();
    const first = await run(r, id);
    expect(first.kind).toBe('sent');
    expect(await run(r, id)).toEqual({ kind: 'not_ready', state: 'submitted' });
    expect(await s.counts(id)).toEqual({ copies: 1, receipts: 1, delivered: 1, submitted: 1 });
    expect(await r.head(id)).toMatchObject({ state: 'submitted' });
  });

  it('T-969 AC 1: an attempt that dies before its commit leaves nothing, and the next one sends', async () => {
    const { r, s, id } = await ready();
    s.failCommits(2);
    expect(await run(r, id)).toMatchObject({ kind: 'sent' });
    expect(await s.counts(id)).toEqual({ copies: 1, receipts: 1, delivered: 1, submitted: 1 });
    // Every attempt wrote its own object; the copy names only the one it was committed with.
    expect(s.objects.size).toBe(3);
    expect((await s.open(id)).pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('T-969 AC 1: the daily sweep deletes what the dead attempts stored, and the copy still opens (condition 4)', async () => {
    const { r, s, id } = await ready();
    s.failCommits(2);
    await run(r, id);
    expect(s.objects.size).toBe(3);
    const sweep = (now: Date) =>
      runSharedCopySweep({ data: r.data, files: storedFiles(s.objects), now: () => now });
    // Everything is young: a sweep in the middle of a send deletes nothing.
    expect(await sweep(new Date())).toEqual({ shredded: 0, filesDeleted: 0 });
    const later = new Date(Date.now() + SHARED_FILE_MIN_AGE_MS + 60_000);
    expect(await sweep(later)).toEqual({ shredded: 0, filesDeleted: 2 });
    expect([...s.objects.keys()]).toEqual((await s.open(id)).row.files);
    const [line] = await r.q<{ target_id: string }>(
      `SELECT target_id FROM audit_events WHERE actor = 'system:shared_copies' AND action = 'data.delete' ORDER BY created_at DESC LIMIT 1`,
    );
    expect(line).toEqual({ target_id: 'shared_copies:0:files2' });
  });

  it('T-969 AC 1: two attempts at once leave one copy, and it opens (condition 9)', async () => {
    const { r, s, id } = await ready();
    const input = { userId: r.user, applicationId: id };
    const both = await Promise.all([sendInApp(s.deps, input), sendInApp(s.deps, input)]);
    expect(both.map((o) => o.kind).sort()).toEqual(['not_ready', 'sent']);
    expect(await s.counts(id)).toEqual({ copies: 1, receipts: 1, delivered: 1, submitted: 1 });
    expect((await s.open(id)).pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('goes to the review when the retries run out, and nothing was sent', async () => {
    const { r, s, id } = await ready();
    s.failCommits(3);
    expect(await run(r, id)).toEqual({
      kind: 'held',
      move: 'demote_lane',
      code: 'retries_exhausted',
    });
    expect(gaveUp).toEqual([id]);
    expect(await r.head(id)).toMatchObject({ state: 'awaiting_review', lane: 'one_tap' });
    expect(await s.counts(id)).toEqual({ copies: 0, receipts: 0, delivered: 0, submitted: 0 });
  });

  it('the copy holds the approved answers and the resume of the draft, and nothing else', async () => {
    const { r, s, id } = await ready();
    await run(r, id);
    const { json, pdf, row } = await s.open(id);
    const payload = SharedApplicationPayload.parse(JSON.parse(json));
    expect(payload.candidate).toEqual({
      displayName: 'Dana Example',
      email: `${r.user}@c.test`,
      phone: null,
    });
    expect(payload.answers).toEqual([{ key: 'lib_email', value: `${r.user}@c.test` }]);
    expect(payload.resume).toMatchObject({ fileName: 'resume.pdf', sizeBytes: pdf.length });
    expect(createHash('sha256').update(json).digest('hex')).toBe(row.digest);
    // The file does not say what made it, or when (condition 14).
    expect(pdf.toString('latin1')).not.toMatch(/Producer|Creator|CreationDate|ModDate|xmp/i);
  });

  it('T-969 AC 2: nothing of the fit, the lane, the person or another employer is in the copy or its files', async () => {
    const { r, s, id } = await ready();
    const planted = await s.plant(id);
    await run(r, id);
    const { json, pdf, stored } = await s.open(id);
    const seen = [json, pdf.toString('latin1'), stored].join('\n');
    for (const secret of [...planted, r.user, r.profile, id])
      expect(seen.replaceAll(`${r.user}@c.test`, ''), secret).not.toContain(secret);
  });

  it('T-969 AC 2: a self-ID answer is not opened, not sent and not kept in the snapshot', async () => {
    const { r, s, id, selfId } = await ready({ ...FORM, selfId: true });
    expect(selfId.length).toBeGreaterThan(1);
    expect((await run(r, id)).kind).toBe('sent');
    const { json, stored } = await s.open(id);
    expect(`${json}${stored}`).not.toContain(SELF_ID);
    const kept = JSON.stringify(await s.snapshot(id));
    for (const signature of selfId) expect(kept).not.toContain(signature);
    const opened = await r.q(
      `SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'answers.s3_fill_read'`,
      [r.user],
    );
    expect(opened).toEqual([]);
  });

  it('T-969 AC 6: an organisation that is no longer verified gets nothing', async () => {
    const { r, s, id } = await ready();
    await r.q(`UPDATE employer_orgs SET verification_status = 'lapsed' WHERE id = $1`, [r.org.org]);
    expect((await run(r, id)).kind).toBe('held');
    expect(await s.counts(id)).toMatchObject({ copies: 0, receipts: 0, submitted: 0 });
  });

  it('T-969 AC 5: outside prod only a test organisation receives', async () => {
    const { r, s, id } = await ready();
    const input = { userId: r.user, applicationId: id };
    const staging = { env: 'staging', isProd: false, reasons: ['test'] } as const;
    await setDeployEnv(r.org.tdb.pool, 'staging');
    expect(await sendInApp({ ...s.deps, deployment: staging }, input)).toMatchObject({
      kind: 'held',
      move: 'demote_lane',
    });
    expect(await s.counts(id)).toMatchObject({ copies: 0, submitted: 0 });
  });

  it.each([
    ['the switch is closed', (r: InAppRig) => r.route('nobody')],
    ['the emergency stop is on', (_: InAppRig, s: Sender) => s.killSwitch()],
    ['the approval is taken back', (r: InAppRig) => r.takeBackApproval()],
    [
      'the terms are withdrawn',
      (r: InAppRig) =>
        r.q(
          'UPDATE employer_orgs SET terms_version = NULL, terms_accepted_at = NULL, terms_accepted_by = NULL WHERE id = $1',
          [r.org.org],
        ),
    ],
  ])('sends nothing after %s, and the person can send it themselves', async (_name, change) => {
    const { r, s, id } = await ready();
    await change(r, s);
    expect(await run(r, id)).toMatchObject({ kind: 'held', move: 'demote_lane' });
    expect(await r.head(id)).toMatchObject({ state: 'awaiting_review', lane: 'one_tap' });
    expect(await s.counts(id)).toEqual({ copies: 0, receipts: 0, delivered: 0, submitted: 0 });
    expect(await s.audits(id)).toContain('application.send_refused');
  });

  it('one send too many for the day waits for tomorrow, and the wait is a delivery again (condition 6)', async () => {
    const { r, s, id: first } = await ready();
    const { id } = await apply(r, s);
    await r.q('UPDATE profiles SET daily_cap = 1 WHERE id = $1', [r.profile]);
    expect(await run(r, first)).toMatchObject({ kind: 'sent' });
    expect(await run(r, id)).toMatchObject({ kind: 'held', move: 'defer_send' });
    const topics = await r.q<{ topic: string; later: boolean }>(
      `SELECT topic, coalesce(available_at > now(), false) AS later FROM outbox
        WHERE payload ->> 'applicationId' = $1 AND topic IN ('workflow.submit', 'workflow.deliver_in_app')
        ORDER BY created_at`,
      [id],
    );
    expect(topics).toEqual([
      { topic: 'workflow.deliver_in_app', later: false },
      { topic: 'workflow.deliver_in_app', later: true },
    ]);
  });

  it('a new form version sends the application to the person (condition 7)', async () => {
    const { r, s, id } = await ready();
    const [app] = await r.q<{ job: string }>(
      'SELECT e.id AS job FROM employer_jobs e JOIN applications a ON a.job_id = e.job_id WHERE a.id = $1',
      [id],
    );
    await r.org.republish(app?.job ?? '', formOf(library('email'), library('phone')));
    expect(await run(r, id)).toMatchObject({ kind: 'held', move: 'demote_lane' });
    expect(await s.counts(id)).toMatchObject({ copies: 0 });
  });

  it('an answer changed while the files are prepared is sent as it now is, or not at all', async () => {
    const { r, s, id } = await ready();
    let changed = false;
    s.beforePut(async () => {
      if (changed) return;
      changed = true;
      await s.writeResume(id, 'Changed bullet about something else');
    });
    expect(await run(r, id)).toMatchObject({ kind: 'sent' });
    expect(s.objects.size).toBe(2);
    expect((await s.open(id)).row.draftVersion).toBe(2);
  });

  it('T-969 AC 3: an employer stage reaches the tracker once, through transition(), with its notice', async () => {
    const { r, id } = await ready();
    await run(r, id);
    const [copy] = await r.q<{ id: string }>(
      'SELECT copy_id AS id FROM application_receipts WHERE application_id = $1',
      [id],
    );
    const set = (stage: 'interview' | 'reviewing') =>
      r.org.as((tx) =>
        employerSetStage(tx, { copyId: copy?.id ?? '', stage, traceId: trace.traceId }),
      );
    const drain = () =>
      drainOutboxOnce(r.data, { 'employer_stage.changed': employerStageHandler(r.data) }, 50, {
        error: () => undefined,
      });
    expect(await set('interview')).toBe('changed');
    await drain();
    expect(await r.head(id)).toMatchObject({ state: 'interview_requested' });
    expect(await set('reviewing')).toBe('changed');
    await drain();
    await drain();
    expect(await r.head(id)).toMatchObject({ state: 'interview_requested' });
    const rows = await r.q<{ topic: string; status: string }>(
      `SELECT topic, status FROM outbox WHERE user_id = $1 AND (topic = 'employer_stage.changed'
          OR (topic = 'notify.status_change' AND payload ->> 'toState' = 'interview_requested'))
        ORDER BY created_at, id`,
      [r.user],
    );
    expect(rows).toEqual([
      { topic: 'employer_stage.changed', status: 'delivered' },
      { topic: 'notify.status_change', status: 'pending' },
      { topic: 'employer_stage.changed', status: 'delivered' },
    ]);
  });
});
