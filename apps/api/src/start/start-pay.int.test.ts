/**
 * T-867 AC 6 against real Postgres: a pay figure from a person with a sales title is neither saved
 * as base pay nor as total pay until they say which.
 */
import { randomUUID } from 'node:crypto';
import { DATABASE_URL } from '@autopilot/db/testing';
import { beforeAll, describe, expect, it } from 'vitest';
import { Browser, startRig, useStartDatabase } from '../../test/start-rig';

const AE = randomUUID();
const NURSE = randomUUID();
const AUSTIN = randomUUID();
const PAY = { amount: 90_000, period: 'year', currency: 'USD' } as const;

describe.skipIf(DATABASE_URL === undefined)(
  'T-867 AC 6: base pay or commission (real Postgres)',
  () => {
    const w = useStartDatabase();
    beforeAll(async () => {
      const fam = randomUUID();
      await w.q("INSERT INTO title_families (id, name) VALUES ($1, 'T-867 test family')", [fam]);
      for (const [id, title] of [
        [AE, 'Account Executive'],
        [NURSE, 'Nurse'],
      ] as const)
        await w.q(
          'INSERT INTO title_catalog (id, title, normalized, family_id, source) VALUES ($1, $2, lower($2), $3, $4)',
          [id, title, fam, 't867'],
        );
      await w.q(
        "INSERT INTO geo_places (id, name, ascii_name, region, country, lat, lon, population) VALUES ($1, 'Austin', 'Austin', 'US-TX', 'US', 30.27, -97.74, 960000)",
        [AUSTIN],
      );
    });
    const rig = async () => {
      const r = await startRig(w.data);
      return new Browser(r.app);
    };

    it('holds the figure back and asks which it is; nothing is saved as pay', async () => {
      const b = await rig();
      const res = await b.say('account executive in austin, $90k');
      expect(res.status, res.raw).toBe(200);
      expect(res.answer.state.facts.titles?.value).toEqual([AE]);
      expect(res.answer.state.facts.lowestPay).toBeUndefined();
      expect(res.answer.payCheck).toEqual(PAY);
      expect(res.answer.lines.map((l) => l.id)).toContain('ask_pay_basis');
      expect(res.answer.panel.map((p) => p.fact)).toEqual(['titles', 'where']);
    });

    it('saves the figure as the lowest pay only after "base pay"', async () => {
      const b = await rig();
      await b.say('account executive in austin, $90k');
      const res = await b.put({ payBasis: { pay: PAY, basis: 'base' } });
      expect(res.answer.state.facts.lowestPay?.value).toEqual(PAY);
      expect(res.answer.payCheck).toBeNull();
      expect(res.answer.panel.find((p) => p.fact === 'lowestPay')?.text).toBe('$90,000 a year');
    });

    it('never uses a figure with commission in it, and says so', async () => {
      const b = await rig();
      await b.say('account executive in austin, $90k');
      const res = await b.put({ payBasis: { pay: PAY, basis: 'total' } });
      expect(res.answer.state.facts.lowestPay).toBeUndefined();
      expect(res.answer.state.skipped).toContain('lowestPay');
      expect(res.answer.lines.map((l) => l.id)).toContain('pay_total_unused');
    });

    it('asks nothing for any other title', async () => {
      const b = await rig();
      const res = await b.say('nurse in austin, $90k');
      expect(res.answer.payCheck).toBeNull();
      expect(res.answer.state.facts.lowestPay?.value).toEqual(PAY);
    });
  },
);
