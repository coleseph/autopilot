/**
 * T-869 on real Postgres with the fake identity provider: what a visitor said becomes a profile once the person
 * who signed in has seen it and saved it.
 */
import { randomUUID } from 'node:crypto';
import { AI_CONSENT_VERSION, type OnboardingView } from '@autopilot/contracts';
import { DATABASE_URL } from '@autopilot/db/testing';
import { createLogger } from '@autopilot/observability';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { offerRig } from '../../test/offer-rig';
import { offerWorld, type OfferWorld } from '../../test/offer-world';
import { apiLogger } from '../compose';

describe.skipIf(DATABASE_URL === undefined)('T-869 sign-up keeps what was said', () => {
  let w: OfferWorld;

  beforeAll(async () => {
    w = await offerWorld();
  });
  beforeEach(() => w.q('TRUNCATE guest_starts'));
  afterAll(() => w.close());

  it('T-869 AC 1: every fact that was kept is in the profile, and no step asks for it again', async () => {
    const {
      data,
      nurse,
      midwife,
      place,
      q,
      id,
      userOf,
      written,
      guests,
      answers,
      prefsOf,
      seen,
      newcomer,
    } = w;
    const p = await newcomer(await offerRig(data));
    expect((await p.signIn()).body).toEqual({ status: 'signed_in', keep: true });
    expect(await written(p)).toBe(0);
    const offer = await seen(p);
    expect(offer).toMatchObject({
      account: p.email,
      hasProfile: false,
      atProfileLimit: false,
      titles: [
        { id: nurse, name: 'Registered Nurse' },
        { id: midwife, name: 'Midwife' },
      ],
      level: 'senior',
      where: {
        modes: ['onsite', 'hybrid'],
        places: [{ id: place, name: 'Round Rock, TX', radiusKm: 50 }],
        states: ['Vermont'],
      },
      lowestPay: { amount: 45, period: 'hour', currency: 'USD' },
      workType: ['permanent', 'contract'],
      needsSponsorship: { value: false, saved: false },
      usPerson: { value: true, saved: false },
      clearance: { value: 'held', saved: false },
    });
    const res = await p.claim(offer.seen, {
      needsSponsorship: false,
      usPerson: true,
      clearance: 'Secret',
    });
    expect(res.body, res.raw).toMatchObject({ is: 'claimed' });
    const profileId = res.body.profileId ?? '';

    const profile = await p.send('GET', `/v1/profiles/${profileId}`);
    const level = await id(`SELECT id FROM seniority_levels WHERE key = 'senior'`);
    expect(profile.body).toMatchObject({
      name: 'Registered Nurse',
      isDefault: true,
      titles: [
        { titleId: nurse, seniorityLevelId: level },
        { titleId: midwife, seniorityLevelId: level },
      ],
    });
    expect(await prefsOf(p, profileId)).toMatchObject({
      compFloor: 93_600,
      compCurrency: 'USD',
      compBasis: 'base',
      workModes: ['onsite', 'hybrid'],
      workTypes: ['permanent', 'contract'],
      locations: [
        { text: 'Round Rock, TX', kind: 'city', resolved: true, radiusMiles: 31 },
        { text: 'Vermont', kind: 'state', resolved: true, radiusMiles: 25 },
      ],
      visaSponsorshipNeeded: null,
    });
    expect(await answers(p)).toEqual({
      sponsorship_required: 'no',
      export_control: 'yes',
      security_clearance: 'Secret',
    });

    const steps = (await p.send<OnboardingView>('GET', '/v1/onboarding')).body;
    expect(steps.currentStep).toBe('ai_consent');
    expect(steps.steps.filter((s) => s.status === 'done').map((s) => s.id)).toEqual([
      'titles',
      'profile',
      'targets',
    ]);
    const matches = await q(`SELECT 1 FROM outbox WHERE user_id = $1`, [await userOf(p)]);
    expect(matches.length).toBeGreaterThan(0);

    expect(await guests()).toBe(0);
    expect(p.token).toBeUndefined();
    expect(await p.offer()).toBeNull();
  });

  it('T-869 AC 1: the preferences form keeps a place it does not know and work types it is not sent', async () => {
    const { data, q, prefsOf, save, newcomer } = w;
    const p = await newcomer(await offerRig(data));
    await p.signIn();
    const { profileId = '' } = (await save(p)).body;
    const url = `/v1/profiles/${profileId}/preferences`;
    const geo = async () =>
      (
        await q<{ l: { geo: unknown; radiusMiles: number }[] }>(
          'SELECT locations AS l FROM profile_preferences WHERE profile_id = $1',
          [profileId],
        )
      )[0]?.l;
    const older = { compFloor: 90_000, locations: [{ text: 'Round Rock, TX', radiusMiles: 40 }] };
    for (let i = 0; i < 2; i++) expect((await p.send('PUT', url, older)).status).toBe(200);
    expect(await geo()).toMatchObject([{ geo: { lat: 30.5083, lng: -97.6789 }, radiusMiles: 40 }]);
    expect((await prefsOf(p, profileId)).workTypes).toEqual(['permanent', 'contract']);
    await p.send('PUT', url, { ...older, workTypes: [] });
    expect((await prefsOf(p, profileId)).workTypes).toEqual([]);
  });

  it('T-869 AC 1: without a place the targets step is still asked, and without a title nothing is saved', async () => {
    const { data, nurse, midwife, written, seen, save, newcomer } = w;
    const rig = await offerRig(data);
    const p = await newcomer(rig, { titles: [nurse] });
    await p.signIn();
    expect((await save(p)).body.is).toBe('claimed');
    const steps = (await p.send<OnboardingView>('GET', '/v1/onboarding')).body;
    expect(steps.steps.find((s) => s.id === 'targets')?.status).toBe('upcoming');

    const bare = await newcomer(rig, { level: 'senior', titles: [randomUUID()] });
    await bare.signIn();
    expect((await seen(bare)).titles).toEqual([]);
    const no = await save(bare);
    expect(no.status).toBe(409);
    expect(no.raw).toContain('"code":"needs_title"');
    expect(await written(bare)).toBe(0);
    // The start page's own route is the editor, also for somebody who is signed in.
    expect((await bare.say({ titles: [midwife] })).status).toBe(200);
    expect((await save(bare)).body.is).toBe('claimed');
  });

  it('T-869 AC 5: an eligibility answer that got no yes of its own is saved nowhere', async () => {
    const { data, q, answers, prefsOf, save, newcomer } = w;
    const p = await newcomer(await offerRig(data));
    await p.signIn();
    const { profileId = '' } = (await save(p, { usPerson: true })).body;
    expect(await answers(p)).toEqual({ export_control: 'yes' });
    expect((await prefsOf(p, profileId)).visaSponsorshipNeeded).toBeNull();
    const listed = await p.send('GET', '/v1/answers');
    expect(listed.raw).not.toMatch(/sponsorship|clearance/);
    const rows = await q(
      `SELECT to_jsonb(x) AS r FROM profile_answer_overrides x WHERE profile_id = $1`,
      [profileId],
    );
    expect(rows).toEqual([]);
  });

  it('audits by the names of what was saved, and logs and rows never carry a value', async () => {
    const { data, midwife, q, id, userOf, save, newcomer } = w;
    const lines: string[] = [];
    const logger = apiLogger(
      createLogger({
        service: 'api',
        env: 'test',
        version: 'x',
        destination: { write: (l: string) => void lines.push(l) },
      }),
    );
    const rig = await offerRig(data, { logger });
    const p = await newcomer(rig);
    await p.signIn();
    const guest = await id('SELECT id FROM guest_starts');
    const { profileId } = (await save(p, { usPerson: true })).body;
    const user = await userOf(p);
    const events = () =>
      q<Record<string, unknown>>(
        `SELECT action, target_type, target_id, reason, session_id IS NOT NULL AS has_session
           FROM audit_events WHERE user_id = $1 AND action LIKE 'guest.%' ORDER BY created_at`,
        [user],
      );
    expect(await events()).toEqual([
      {
        action: 'guest.claimed',
        target_type: 'profile',
        target_id: profileId,
        reason: 'titles,level,where,lowestPay,workType,usPerson',
        has_session: true,
      },
    ]);
    await p.say({ titles: [midwife] });
    await p.signIn();
    await p.discard();
    expect((await events()).map((e) => e.action)).toEqual(['guest.claimed', 'guest.discarded']);
    const all = lines.join('\n') + JSON.stringify(await q('SELECT * FROM audit_events'));
    for (const secret of [guest, 'Round Rock', 'Registered Nurse', p.email])
      expect(all).not.toContain(secret);
  });

  it('T-869 AC 1: the AI question is still asked after the claimed steps', async () => {
    const { data, save, newcomer } = w;
    const p = await newcomer(await offerRig(data));
    await p.signIn();
    await save(p);
    const put = await p.send('PUT', '/v1/ai-consent', {
      answer: 'declined',
      version: AI_CONSENT_VERSION,
      client: 'web',
    });
    expect(put.status, put.raw).toBe(200);
    expect((await p.send<OnboardingView>('GET', '/v1/onboarding')).body.currentStep).toBe('resume');
  });
});
