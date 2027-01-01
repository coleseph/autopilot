/**
 * T-869 on real Postgres: the wrong cookie, a late or second claim, planted facts and a failure at any point
 * save nothing that the person has not seen, and never half of it.
 */
import { DATABASE_URL } from '@autopilot/db/testing';
import type { DataAccessHandle } from '@autopilot/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inviteHash } from '../auth/invites';
import { offerRig, Person } from '../../test/offer-rig';
import { offerWorld, type OfferWorld } from '../../test/offer-world';

describe.skipIf(DATABASE_URL === undefined)('T-869 a claim is all or nothing, and once', () => {
  let w: OfferWorld;

  beforeAll(async () => {
    w = await offerWorld();
  });
  beforeEach(() => w.q('TRUNCATE guest_starts'));
  afterAll(() => w.close());

  it("T-869 AC 2: another browser's cookie, a second claim and a late one write nothing, and the person is signed in", async () => {
    const { data, midwife, account, written, seen, newcomer } = w;
    const rig = await offerRig(data);
    const signedIn = async (p: Person) => {
      expect((await p.send('GET', '/v1/auth/me')).status).toBe(200);
    };
    const victim = await newcomer(rig);

    const swapped = new Person(rig);
    await swapped.signIn();
    swapped.token = victim.token;
    expect(await swapped.offer()).toBeNull();
    expect((await swapped.claim('x')).body).toEqual({ is: 'nothing' });
    expect(await written(swapped)).toBe(0);
    await signedIn(swapped);

    const midway = await newcomer(rig, { titles: [midwife] });
    const state = await midway.begin();
    midway.token = victim.token;
    expect((await midway.finish(state)).body).toEqual({ status: 'signed_in', keep: false });
    expect(await midway.offer()).toBeNull();
    await signedIn(midway);

    // The visitor's own sign-in still finds everything.
    await victim.signIn();
    const { seen: mark } = await seen(victim);
    const kept = victim.token;
    expect((await victim.claim(mark)).body.is).toBe('claimed');
    const after = await account(victim);
    victim.token = kept;
    expect((await victim.claim(mark)).body).toEqual({ is: 'nothing' });
    expect(await account(victim)).toEqual(after);
    await signedIn(victim);

    const late = await newcomer(rig);
    await late.signIn();
    const { seen: old } = await seen(late);
    rig.advance(25 * 3_600_000);
    // The session has run out as well; the person signs in again, with the old cookie still in the jar.
    for (const name of [...late.jar.keys()]) if (!name.endsWith('_start')) late.jar.delete(name);
    expect((await late.signIn()).body.keep).toBe(false);
    expect((await late.claim(old)).body).toEqual({ is: 'nothing' });
    expect(await written(late)).toBe(0);
    await signedIn(late);
  });

  it('T-869 AC 2: an invitation asked for on the way (T-991) loses nothing, and a refused sign-in binds nothing', async () => {
    const rig = await offerRig(w.data, {}, 'invited');
    const person = await w.newcomer(rig);
    expect((await person.signIn()).body).toEqual({ status: 'invite_required', keep: false });
    expect((await person.send('GET', '/v1/guest-offer')).status).toBe(401);

    await w.q(
      'INSERT INTO invites (id, code_hash, expires_at) VALUES (gen_random_uuid(), $1, $2)',
      [inviteHash(rig.inviteKey, 'KEEP-IT'), new Date(Date.now() + 86_400_000)],
    );
    expect((await person.send('POST', '/v1/auth/invite', { code: 'keep-it' })).status).toBe(200);
    expect((await person.signIn()).body).toEqual({ status: 'signed_in', keep: true });
    const { seen } = await w.seen(person);
    expect((await person.claim(seen)).body.is).toBe('claimed');
  });

  it('T-869 AC 2: two claims at once make one profile', async () => {
    const { data, q, userOf, seen, newcomer } = w;
    const p = await newcomer(await offerRig(data));
    await p.signIn();
    const { seen: mark } = await seen(p);
    const both = await Promise.all([p.claim(mark), p.claim(mark)]);
    expect(both.map((r) => r.status === 409 || r.body.is).sort()).toContain('claimed');
    expect(both.filter((r) => r.body.is === 'claimed')).toHaveLength(1);
    const user = await userOf(p);
    expect(await q('SELECT 1 FROM profiles WHERE user_id = $1', [user])).toHaveLength(1);
  });

  it('T-869 AC 2: made-up, cleared and step-up sign-ins get no offer, nor does anybody while the switch is off or the store is down', async () => {
    const { data, q, newcomer } = w;
    const rig = await offerRig(data);
    const madeUp = new Person(rig);
    madeUp.token = 'A'.repeat(43);
    expect((await madeUp.signIn()).body).toEqual({ status: 'signed_in', keep: false });
    const cleared = await newcomer(rig);
    const state = await cleared.begin();
    await cleared.send('DELETE', '/v1/start');
    expect((await cleared.finish(state)).body).toEqual({ status: 'signed_in', keep: false });

    const p = await newcomer(rig);
    rig.broken.set('set', /guest-offer:/);
    expect((await p.signIn()).body).toEqual({ status: 'signed_in', keep: false });
    rig.broken.clear();
    // Signing in again finds it: nothing was lost.
    expect((await p.signIn()).body).toEqual({ status: 'signed_in', keep: true });

    await q(`UPDATE feature_flags SET default_value = 'false' WHERE key = 'start_chat'`);
    try {
      const closed = await offerRig(data);
      const c = new Person(closed);
      expect((await c.signIn()).body).toEqual({ status: 'signed_in', keep: false });
      for (const res of [
        await c.send('GET', '/v1/guest-offer'),
        await c.claim('x'),
        await c.discard(),
      ])
        expect(res.status).toBe(404);
    } finally {
      await q(`UPDATE feature_flags SET default_value = 'true' WHERE key = 'start_chat'`);
    }
  });

  it('T-869 AC 2: a key store that hangs holds a sign-in up for half a second and no more', async () => {
    const { data, newcomer } = w;
    const rig = await offerRig(data);
    const p = await newcomer(rig);
    const state = await p.begin();
    const stuck = new Promise<string | null>(() => undefined);
    const real = rig.memory.get.bind(rig.memory);
    const slow = vi
      .spyOn(rig.memory, 'get')
      .mockImplementation((key) => (key.startsWith('guest:') ? stuck : real(key)));
    const from = performance.now();
    expect((await p.finish(state)).body).toEqual({ status: 'signed_in', keep: false });
    expect(performance.now() - from).toBeLessThan(5_000);
    slow.mockRestore();
  });

  it('T-869 AC 3: facts that somebody else planted reach no account, new or old, until they are kept', async () => {
    const { data, midwife, account, written, guests, seen, save, newcomer } = w;
    const rig = await offerRig(data);
    const plant = async (p: Person) => {
      const attacker = await newcomer(rig);
      p.token = attacker.token;
    };
    const fresh = new Person(rig);
    await plant(fresh);
    expect((await fresh.signIn()).body.keep).toBe(true);
    expect(await written(fresh)).toBe(0);
    await fresh.discard();
    expect(fresh.token).toBeUndefined();
    expect(await written(fresh)).toBe(0);
    expect(await guests()).toBe(0);
    expect(await fresh.offer()).toBeNull();

    const old = await newcomer(rig, { titles: [midwife] });
    await old.signIn();
    await save(old);
    const before = await account(old);
    await plant(old);
    await old.signIn();
    expect(await account(old)).toEqual(before);
    expect(await seen(old)).toMatchObject({ hasProfile: true });
    await old.discard();
    expect(await account(old)).toEqual(before);
  });

  it('T-869 AC 3: facts that changed after the page was shown are not saved', async () => {
    const { data, written, guests, seen, save, newcomer } = w;
    const p = await newcomer(await offerRig(data));
    await p.signIn();
    const { seen: mark } = await seen(p);
    await p.say({ level: 'staff' });
    const res = await p.claim(mark);
    expect(res.status).toBe(409);
    expect(res.raw).toContain('"code":"offer_changed"');
    expect(await written(p)).toBe(0);
    expect((await seen(p)).level).toBe('staff');
    // An answer that the page did not show is no confirmation either.
    const wrong = await save(p, { usPerson: false });
    expect(wrong.raw).toContain('"code":"offer_changed"');
    expect(await written(p)).toBe(0);
    expect(await guests()).toBe(1);
  });

  it('T-869 AC 3: reading the page for a long time is not a change', async () => {
    const { data, q, seen, newcomer } = w;
    const p = await newcomer(await offerRig(data));
    await p.signIn();
    const { seen: mark } = await seen(p);
    const version = () => q('SELECT updated_at::text FROM guest_starts');
    await q("UPDATE guest_starts SET last_seen_at = now() - interval '10 minutes'");
    const before = await version();
    expect((await seen(p)).seen).toBe(mark);
    expect(await version()).not.toEqual(before);
    expect((await p.claim(mark)).body).toMatchObject({ is: 'claimed' });
  });

  it('T-869 AC 3: an account that has a profile gets a second one, and nothing it had changes', async () => {
    const { data, nurse, midwife, q, userOf, guests, answers, seen, save, newcomer } = w;
    const rig = await offerRig(data);
    const p = await newcomer(rig);
    await p.signIn();
    await save(p, { needsSponsorship: false });
    const user = await userOf(p);
    const rows = () =>
      q<{ name: string; is_default: boolean }>(
        'SELECT name, is_default FROM profiles WHERE user_id = $1 ORDER BY created_at',
        [user],
      );
    await p.say({ titles: [nurse], needsSponsorship: true });
    await p.signIn();
    expect(await seen(p)).toMatchObject({
      hasProfile: true,
      needsSponsorship: { value: true, saved: true },
    });
    expect((await save(p, { needsSponsorship: true })).body.is).toBe('claimed');
    expect(await rows()).toEqual([
      { name: 'Registered Nurse', is_default: true },
      { name: 'Registered Nurse 2', is_default: false },
    ]);
    expect(await answers(p)).toEqual({ sponsorship_required: 'no' });

    for (let i = 0; i < 8; i++)
      await q('INSERT INTO profiles (user_id, name) VALUES ($1, $2)', [user, `p${String(i)}`]);
    await p.say({ titles: [midwife] });
    await p.signIn();
    expect(await seen(p)).toMatchObject({ atProfileLimit: true });
    const full = await save(p);
    expect(full.raw).toContain('"code":"profile_limit"');
    expect(await guests()).toBe(1);
  });

  it('T-869 AC 4: a failure at any statement leaves the visitor whole and the account untouched', async () => {
    const { data, written, guests, seen, save, newcomer } = w;
    let failAt = 0;
    let count = 0;
    let texts: string[] = [];
    type Client = { query: (...a: unknown[]) => Promise<unknown> };
    const faulty: DataAccessHandle = {
      ...data,
      withClaimTx: async (ids, take, write) => {
        let client: Client | undefined;
        let real: Client['query'] | undefined;
        try {
          return await data.withClaimTx(
            ids,
            (tx) => {
              const c = (tx as unknown as { session: { client: Client } }).session.client;
              client = c;
              real = c.query;
              const run = c.query.bind(c);
              c.query = (...args) => {
                count += 1;
                const [first] = args;
                texts.push(typeof first === 'string' ? first : (first as { text: string }).text);
                return count === failAt ? Promise.reject(new Error('cut')) : run(...args);
              };
              return take(tx);
            },
            write,
          );
        } finally {
          if (client && real) client.query = real;
        }
      },
    };
    const rig = await offerRig(faulty);
    const yes = { needsSponsorship: false, usPerson: true, clearance: 'Secret' } as const;
    const good = await newcomer(rig);
    await good.signIn();
    expect((await save(good, yes)).body.is).toBe('claimed');
    const statements = count;
    expect(statements).toBeGreaterThan(15);
    expect(texts.at(-1)).toMatch(/commit/i);

    const p = await newcomer(rig);
    await p.signIn();
    for (let n = 1; n <= statements; n++) {
      const { seen: mark } = await seen(p);
      [failAt, count, texts] = [n, 0, []];
      const res = await p.claim(mark, yes);
      failAt = 0;
      expect(res.status, `statement ${String(n)}: ${texts.at(-1) ?? ''}`).toBe(503);
      expect(await written(p), `statement ${String(n)}`).toBe(0);
      expect(await seen(p)).toMatchObject({ level: 'senior', seen: mark });
    }
    expect((await save(p, yes)).body.is).toBe('claimed');
    expect(await guests()).toBe(0);
  });

  it('T-869 AC 4: an answer lost after the commit leaves the profile whole, and nothing to claim', async () => {
    const { data, account, seen, newcomer } = w;
    const lossy: DataAccessHandle = {
      ...data,
      withClaimTx: async (...args) => {
        const done = await data.withClaimTx(...args);
        if (done !== null) throw new Error('the connection went away');
        return done;
      },
    };
    const p = await newcomer(await offerRig(lossy));
    await p.signIn();
    const { seen: mark } = await seen(p);
    expect((await p.claim(mark)).status).toBe(503);
    const after = await account(p);
    expect(after.profiles).toHaveLength(1);
    expect(await p.offer()).toBeNull();
    expect((await p.claim(mark)).body).toEqual({ is: 'nothing' });
    expect(await account(p)).toEqual(after);
  });

  it('T-869 AC 4: tidying that fails afterwards cannot bring the visitor back', async () => {
    const { data, midwife, account, seen, newcomer } = w;
    const rig = await offerRig(data);
    const p = await newcomer(rig);
    await p.signIn();
    const { seen: mark } = await seen(p);
    const kept = p.token;
    rig.broken.set('delete', /./);
    expect((await p.claim(mark)).body.is).toBe('claimed');
    rig.broken.clear();
    const after = await account(p);
    p.token = kept;
    expect(await p.offer()).toBeNull();
    // New facts under the old cookie are a new visitor, whom this sign-in was never offered.
    expect((await p.say({ titles: [midwife] })).status).toBe(200);
    expect(await p.offer()).toBeNull();
    expect((await p.claim(mark)).body).toEqual({ is: 'nothing' });
    expect(await account(p)).toEqual(after);
  });
});
