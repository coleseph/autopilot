/**
 * The count of open roles for the start page (T-865 D4). One query sorts the roles of some titles into
 * classes and counts each class; the rule that decides which classes fit is `judge` in packages/core.
 * It is given titles, place ids, states and two pay figures. What the visitor said about level, work
 * type, sponsorship, citizenship or clearance is not an argument here, so it cannot reach a statement
 * log or a cache key.
 */
import type { StartClass } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { idArray } from './processing-stages.js';
import type { Tx } from './tx.js';

export interface StartCountQuery {
  /** Canonical title ids: the visitor's, and the similar ones for the widening. */
  readonly titles: readonly string[];
  /** Gazetteer places, each with whether it lies in the circles as asked. */
  readonly places: readonly { readonly id: string; readonly inside: boolean }[];
  readonly states: readonly string[];
  /** The wish and the lowered floor, yearly in dollars; null when there is none. */
  readonly wish: number | null;
  readonly lowered: number | null;
}

type Row = {
  title_id: string;
  level: StartClass['level'];
  work_type: StartClass['workType'];
  refuses_sponsor: boolean;
  needs_us_person: boolean;
  needs_clearance: boolean;
  mode: StartClass['mode'];
  remote_us: boolean;
  in_us: boolean;
  in_state: boolean;
  ring: StartClass['ring'];
  pay: StartClass['pay'];
  n: number;
};

/** One bound parameter each, so a list of any length is one value to parse. States are `US-TX` and the like: no comma or brace. */
const textArray = (xs: readonly string[]) => sql`${`{${xs.join(',')}}`}::text[]`;
const boolArray = (xs: readonly boolean[]) => sql`${`{${xs.join(',')}}`}::boolean[]`;

/**
 * The narrow table, joined to the place ring (a join; `&&` against hundreds of ids measured three
 * times slower). Hidden roles and roles without a catalogue title are never counted.
 */
export async function countStartClasses(tx: Tx, q: StartCountQuery): Promise<StartClass[]> {
  if (q.titles.length === 0) return [];
  const ids = q.places.map((p) => p.id);
  const inside = q.places.map((p) => p.inside);
  const res = await tx.execute<Row>(sql`
    WITH ring AS MATERIALIZED (
      SELECT id, bool_or(inside) AS inside
        FROM unnest(${idArray(ids)}, ${boolArray(inside)}) p(id, inside)
       GROUP BY id),
    base AS MATERIALIZED (
      SELECT * FROM start_roles WHERE title_id = ANY(${idArray(q.titles)}) AND NOT hidden),
    hit AS MATERIALIZED (
      SELECT b.role_id, bool_or(ring.inside) AS inside
        FROM (SELECT role_id, unnest(place_ids) AS place FROM base) b
        JOIN ring ON ring.id = b.place
       GROUP BY 1)
    SELECT title_id::text, level, work_type, refuses_sponsor, needs_us_person, needs_clearance, mode,
           remote_us, in_us,
           (states && ${textArray(q.states)}) AS in_state,
           CASE WHEN hit.role_id IS NULL THEN 'out' WHEN hit.inside THEN 'inner' ELSE 'outer' END AS ring,
           CASE WHEN pay_top_usd IS NULL THEN 'none'
                WHEN ${q.wish}::bigint IS NULL OR pay_top_usd >= ${q.wish}::bigint THEN 'wish'
                WHEN ${q.lowered}::bigint IS NOT NULL AND pay_top_usd >= ${q.lowered}::bigint THEN 'lowered'
                ELSE 'below' END AS pay,
           count(*)::int AS n
      FROM base LEFT JOIN hit USING (role_id)
     GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12`);
  return res.rows.map((r) => ({
    titleId: r.title_id,
    level: r.level,
    workType: r.work_type,
    refusesSponsor: r.refuses_sponsor,
    needsUsPerson: r.needs_us_person,
    needsClearance: r.needs_clearance,
    mode: r.mode,
    remoteUs: r.remote_us,
    inUs: r.in_us,
    inState: r.in_state,
    ring: r.ring,
    pay: r.pay,
    n: r.n,
  }));
}
