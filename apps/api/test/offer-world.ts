/** One database with a small catalogue, and what the T-869 tests ask of it. */
import type { ClaimInput, GuestOffer, Preferences } from '@autopilot/contracts';
import type { DataAccessHandle } from '@autopilot/db';
import { createTestDatabase, loginDataAccess } from '@autopilot/db/testing';
import { installTestTracer } from '@autopilot/observability/testing';
import { expect } from 'vitest';
import { type offerRig, Person } from './offer-rig';

const INTENTS = ['sponsorship_required', 'export_control', 'security_clearance'];
/** Every table a claim may write for a person. */
const OWN = [
  'profiles',
  'profile_titles',
  'profile_preferences',
  'answers',
  'onboarding_steps',
  'outbox',
];

export type OfferWorld = Awaited<ReturnType<typeof offerWorld>>;
type Database = Awaited<ReturnType<typeof createTestDatabase>>;
type Asks = ReturnType<typeof asksOf>;

/** What the database and the API answer about a person. */
function asksOf(tdb: Database) {
  const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await tdb.pool.query<T>(text, params)).rows;
  const id = async (text: string, params: unknown[] = []) =>
    (await q<{ id: string }>(text, params))[0]?.id ?? '';
  const userOf = (p: Person) =>
    id('SELECT id FROM users WHERE workos_user_id = $1', [p.providerUser]);
  /** What the account holds, row for row. */
  const account = async (p: Person) => {
    const user = await userOf(p);
    const out: Record<string, unknown> = {};
    for (const t of OWN)
      out[t] = await q(`SELECT to_jsonb(x) AS r FROM ${t} x WHERE user_id = $1 ORDER BY 1`, [user]);
    return out;
  };
  const written = async (p: Person) =>
    Object.values(await account(p)).reduce<number>((n, r) => n + (r as unknown[]).length, 0);
  const guests = async () => (await q('SELECT id FROM guest_starts')).length;
  const answers = async (p: Person) =>
    Object.fromEntries(
      (
        await q<{ key: string; value: string }>(
          `SELECT i.key, a.value FROM answers a JOIN question_intents i ON i.id = a.intent_id
            WHERE a.user_id = $1`,
          [await userOf(p)],
        )
      ).map((r) => [r.key, r.value]),
    );
  const prefsOf = async (p: Person, profileId: string) =>
    (await p.send<Preferences>('GET', `/v1/profiles/${profileId}/preferences`)).body;
  const seen = async (p: Person): Promise<GuestOffer> => {
    const offer = await p.offer();
    if (offer === null) throw new Error('no offer');
    return offer;
  };
  const save = async (p: Person, yes: ClaimInput['eligibility'] = {}) =>
    p.claim((await seen(p)).seen, yes);
  return { q, id, userOf, account, written, guests, answers, prefsOf, seen, save };
}

/** Two titles, a place, the questions and the open switch. */
async function seed({ q, id }: Asks) {
  const family = await id("INSERT INTO title_families (name) VALUES ('T-869 care') RETURNING id");
  const title = (name: string) =>
    id(
      `INSERT INTO title_catalog (title, normalized, source, family_id)
       VALUES ($1, lower($1), 'test', $2) RETURNING id`,
      [name, family],
    );
  const nurse = await title('Registered Nurse');
  const midwife = await title('Midwife');
  const place = await id(
    `INSERT INTO geo_places (name, ascii_name, region, country, lat, lon)
     VALUES ('Round Rock', 'Round Rock', 'US-TX', 'US', 30.5083, -97.6789) RETURNING id`,
  );
  await q(
    `INSERT INTO seniority_levels (key, label) VALUES ('senior', 'Senior') ON CONFLICT DO NOTHING`,
  );
  for (const key of INTENTS)
    await q(
      `INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type)
       VALUES ($1, 1, $1, 'risky', 'S2', $2)`,
      [key, key === 'security_clearance' ? 'single_select' : 'yes_no'],
    );
  await q(
    `INSERT INTO feature_flags (key, description, default_value) VALUES ('start_chat', 'x', 'true')
     ON CONFLICT (key) DO UPDATE SET default_value = 'true'`,
  );
  const facts: Record<string, unknown> = {
    titles: [nurse, midwife],
    where: {
      modes: ['onsite', 'hybrid'],
      places: [{ placeId: place, radiusKm: 50 }],
      states: ['US-VT'],
    },
    level: 'senior',
    lowestPay: { amount: 45, period: 'hour', currency: 'USD' },
    workType: ['permanent', 'contract'],
    needsSponsorship: false,
    usPerson: true,
    clearance: 'held',
  };
  return { nurse, midwife, place, facts };
}

export async function offerWorld() {
  installTestTracer();
  const tdb = await createTestDatabase();
  const data: DataAccessHandle = await loginDataAccess(tdb, 'app', { max: 6 });
  const asks = asksOf(tdb);
  const seeded = await seed(asks);
  const newcomer = async (
    rig: Awaited<ReturnType<typeof offerRig>>,
    said: object = seeded.facts,
  ) => {
    const p = new Person(rig);
    expect((await p.say(said)).status).toBe(200);
    return p;
  };

  const close = async () => {
    await data.close();
    await tdb.drop();
  };
  return { data, close, newcomer, ...asks, ...seeded };
}
