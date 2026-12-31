/**
 * T-866 part 2 against real Postgres: a typed message is read by rules, a model sees only listed words,
 * and every way that the model can be missing leaves the rules' reading standing.
 */
import { randomUUID } from 'node:crypto';
import { createLogger } from '@autopilot/observability';
import { START_NOTICE } from '@autopilot/contracts';
import { DATABASE_URL } from '@autopilot/db/testing';
import type { ModelTitle } from '@autopilot/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { Browser, startRig, useStartDatabase } from '../../test/start-rig';
import { apiLogger } from '../compose';
import type { StartModel } from './read';

const NURSE = randomUUID();
const WELDER = randomUUID();
const AUSTIN = randomUUID();

/** A model that records what it was given and answers from a script. */
function scripted(answer: readonly ModelTitle[] | Error) {
  const seen: string[][] = [];
  const model: StartModel = {
    titles: (_who, words) => {
      seen.push([...words]);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
  return { model, seen };
}

describe.skipIf(DATABASE_URL === undefined)('T-866 the typed message (real Postgres)', () => {
  const w = useStartDatabase();
  const { q, rows } = w;
  const seed = async () => {
    await q("INSERT INTO title_families (id, name) VALUES ($1, 'T-866 test family')", [
      randomUUID(),
    ]);
    const [fam] = await q<{ id: string }>(
      "SELECT id FROM title_families WHERE name = 'T-866 test family'",
    );
    for (const [id, title] of [
      [NURSE, 'Nurse'],
      [WELDER, 'Welder'],
    ] as const)
      await q(
        'INSERT INTO title_catalog (id, title, normalized, family_id, source) VALUES ($1, $2, lower($2), $3, $4)',
        [id, title, fam?.id, 't866'],
      );
    await q(
      "INSERT INTO geo_places (id, name, ascii_name, region, country, lat, lon, population) VALUES ($1, 'Austin', 'Austin', 'US-TX', 'US', 30.27, -97.74, 960000)",
      [AUSTIN],
    );
  };
  beforeAll(seed);
  const rig = async (model?: StartModel) => {
    const r = await startRig(w.data, model ? { model } : {});
    return { ...r, b: new Browser(r.app) };
  };

  it('T-866 AC 4: a message with a title is read by rules alone; no model is asked', async () => {
    const { model, seen } = scripted([]);
    const { b } = await rig(model);
    const res = await b.say('nurse in austin');
    expect(res.status, res.raw).toBe(200);
    expect(res.answer.state.facts.titles).toEqual({
      value: [NURSE],
      origin: 'said',
      confirmed: false,
    });
    expect(res.answer.state.facts.where?.value.places[0]?.placeId).toBe(AUSTIN);
    expect(seen).toEqual([]);
    expect(res.answer.rulesOnly).toBe(false);
    expect(await rows()).toHaveLength(1);
  });

  it('T-866 AC 4: a model gets only listed words, and its title becomes a fact only when the words spell it', async () => {
    const { model, seen } = scripted([{ name: 'Welder', from: [0], wanted: true }]);
    const { b } = await rig(model);
    const res = await b.say('I am a disabled veteran, I weld pipes in Texas, 150k');
    expect(res.status, res.raw).toBe(200);
    expect(seen).toEqual([['weld', 'pipes', 'in']]);
    expect(res.answer.state.facts.titles?.value).toEqual([WELDER]);
    expect(res.answer.rulesOnly).toBe(false);
    expect(JSON.stringify(seen)).not.toMatch(/veteran|disabled|texas|150k/iu);
    expect(await rows()).toHaveLength(1);
  });

  it('T-866 AC 2: a guess that the words do not spell is a choice, and no fact', async () => {
    const { model } = scripted([{ name: 'Nurse', from: [0], wanted: true }]);
    const { b } = await rig(model);
    const res = await b.say('I weld pipes');
    expect(res.answer.state.facts.titles).toBeUndefined();
    expect(res.answer.choice).toEqual({
      fact: 'titles',
      name: 'Nurse',
      options: [{ id: NURSE, name: 'Nurse' }],
    });
  });

  it('T-866 AC 4: a failing model leaves the rules reading and says so', async () => {
    const { model } = scripted(new Error('boom'));
    const { b } = await rig(model);
    const res = await b.say('I weld pipes, remote');
    expect(res.status).toBe(200);
    expect(res.answer.rulesOnly).toBe(true);
    expect(res.answer.state.facts.where).toBeDefined();
    expect(res.raw).not.toContain('boom');
  });

  it("T-866 AC 4: past the visitor's messages the model is not asked", async () => {
    const { model, seen } = scripted([{ name: 'Welder', from: [0], wanted: true }]);
    const r = await startRig(w.data, { model, limits: { messages: 1 } });
    const b = new Browser(r.app);
    await b.say('I weld pipes');
    const second = await b.say('actually, I weld pipes instead');
    expect(seen).toHaveLength(1);
    expect(second.answer.rulesOnly).toBe(true);
  });

  it('T-866 AC 4: a message the screen is unsure of is read by rules and never sent', async () => {
    const { model, seen } = scripted([{ name: 'Welder', from: [0], wanted: true }]);
    const { b } = await rig(model);
    const res = await b.say('legally blind, I weld pipes');
    expect(res.status).toBe(200);
    expect(seen).toEqual([]);
    expect(res.answer.state.facts.titles).toBeUndefined();
  });

  it('is 409 and reads nothing for a page that showed another notice', async () => {
    const { model, seen } = scripted([]);
    const { b } = await rig(model);
    const res = await b.say('I weld pipes', { noticeVersion: START_NOTICE.version + 1 });
    expect(res.status).toBe(409);
    expect(res.raw).toContain('"code":"notice_outdated"');
    expect(seen).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it('T-863 AC 9: a marker typed in a message reaches no log, span, audit row, ledger or table', async () => {
    let log = '';
    const logger = apiLogger(
      createLogger({
        service: 'api',
        env: 'test',
        version: 'x',
        destination: { write: (s: string) => void (log += s) },
      }),
    );
    const MARK = 'zqmarkerveteran';
    w.tracer.reset();
    const { model } = scripted(new Error(`the model failed on ${MARK}`));
    const { app } = await startRig(w.data, { model, deps: { logger } });
    const b = new Browser(app);
    for (const text of [
      `I weld pipes ${MARK}`,
      `${MARK} ${MARK}`,
      `USD ${MARK}k ${MARK}${MARK}`,
      `nurse ${MARK} in austin`,
      `actually, no ${MARK}`,
    ])
      expect((await b.say(text)).status).toBe(200);
    expect(log).toContain('start.model_failed');
    const spans = JSON.stringify(
      w.tracer.getFinishedSpans().map((s) => [s.name, s.attributes, s.events, s.status]),
    );
    const tables = JSON.stringify([
      await q('SELECT * FROM audit_events'),
      await q('SELECT * FROM llm_calls'),
      await q("SELECT id, encode(enc_state, 'escape') AS e FROM guest_starts"),
    ]);
    for (const out of [log, spans, tables]) expect(out.toLowerCase()).not.toContain(MARK);
  });

  it('is 503 without word lists while the form still works', async () => {
    let reads = 0;
    // The first read is the `start_chat` switch; the lists come second and fail.
    const data = {
      ...w.data,
      withGlobalReadTx: ((fn: Parameters<typeof w.data.withGlobalReadTx>[0]) =>
        (reads += 1) === 1
          ? w.data.withGlobalReadTx(fn)
          : Promise.reject(new Error('down'))) as typeof w.data.withGlobalReadTx,
    };
    const b = new Browser((await startRig(data)).app);
    const res = await b.say('I weld pipes');
    expect(res.status).toBe(503);
    expect(res.raw).not.toContain('down');
    expect((await b.set({ level: 'mid' })).status).toBe(200);
    expect(await rows()).toHaveLength(1);
  });
});
