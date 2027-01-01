/** T-865 part 2 through the API: a typed message ends in a true count from `start_roles`, as the count role. */
import { randomUUID } from 'node:crypto';
import { DATABASE_URL } from '@autopilot/db/testing';
import { beforeAll, describe, expect, it } from 'vitest';
import { Browser, startRig, useStartDatabase } from '../../test/start-rig';

const NURSE = randomUUID();
const OTHER = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-865 the count (real Postgres)', () => {
  const w = useStartDatabase();
  const { q } = w;
  const role = (
    title: string,
    level: string | null,
    extra: { refuses?: boolean; pay?: number } = {},
  ) =>
    q(
      `INSERT INTO start_roles (role_id, title_id, level, refuses_sponsor, needs_us_person, needs_clearance,
         pay_top_usd, mode, remote_us, in_us, first_listed_at)
       VALUES ($1, $2, $3, $4, false, false, $5, 'remote', true, true, now())`,
      [randomUUID(), title, level, extra.refuses ?? false, extra.pay ?? null],
    );
  beforeAll(async () => {
    await q('ALTER TABLE start_roles DROP CONSTRAINT start_roles_role_id_job_search_role_id_fk');
    await q("INSERT INTO title_families (id, name) VALUES ($1, 'T-865 test')", [randomUUID()]);
    const [fam] = await q<{ id: string }>(
      "SELECT id FROM title_families WHERE name = 'T-865 test'",
    );
    await q(
      "INSERT INTO title_catalog (id, title, normalized, family_id, source) VALUES ($1, 'Nurse', 'nurse', $2, 't865')",
      [NURSE, fam?.id],
    );
    for (const [level, extra] of [
      ['mid', {}],
      ['mid', {}],
      ['senior', { refuses: true }],
      ['director', {}],
    ] as const)
      await role(NURSE, level, extra);
    await role(OTHER, 'mid');
  });

  it('T-865 AC 1: counts what fits and what depends, by title and mode, as the count role', async () => {
    const { app } = await startRig(w.data, { realSearch: true });
    const b = new Browser(app);
    const res = await b.say('nurse, remote');
    expect(res.status, res.raw).toBe(200);
    expect(res.answer.state.facts.titles?.value).toEqual([NURSE]);
    // Level, work type and eligibility are all unknown: the mid roles fit; the director and the
    // sponsorship-refusing senior role depend on what the visitor has not said.
    expect(res.answer.count).toEqual({ is: 'ok', fits: 2, depends: 2 });
    const known = await b.set({ level: 'mid', needsSponsorship: true });
    expect(known.answer.count).toEqual({ is: 'ok', fits: 2, depends: 0 });
  });
});
