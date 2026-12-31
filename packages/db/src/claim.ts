/** Reads and one insert for the claim of a visitor's facts (T-869 D5), in the user's transaction. */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { questionIntents, titleCatalog } from './schema/catalog.js';
import { geoPlaces } from './schema/discovery.js';
import { answers } from './schema/answers.js';
import type { Tx } from './tx.js';

export interface ClaimPlaceRow {
  readonly name: string;
  readonly region: string | null;
  readonly lat: number;
  readonly lon: number;
}

/** Names for the ids. One that is not in the answer has left the catalogue. */
export async function loadClaimNames(
  tx: Tx,
  titleIds: readonly string[],
  placeIds: readonly string[],
): Promise<{ titles: Map<string, string>; places: Map<string, ClaimPlaceRow> }> {
  const titles = titleIds.length
    ? await tx
        .select({ id: titleCatalog.id, title: titleCatalog.title })
        .from(titleCatalog)
        .where(inArray(titleCatalog.id, [...titleIds]))
    : [];
  const places = placeIds.length
    ? await tx
        .select({
          id: geoPlaces.id,
          name: geoPlaces.name,
          region: geoPlaces.region,
          lat: geoPlaces.lat,
          lon: geoPlaces.lon,
        })
        .from(geoPlaces)
        .where(and(inArray(geoPlaces.id, [...placeIds]), eq(geoPlaces.country, 'US')))
    : [];
  return {
    titles: new Map(titles.map((t) => [t.id, t.title])),
    places: new Map(places.map(({ id, ...p }) => [id, p])),
  };
}

/** Which of these questions the person has an answer to, in any version of the question. */
export async function answeredIntents(
  tx: Tx,
  userId: string,
  keys: readonly string[],
): Promise<Set<string>> {
  const rows = await tx
    .select({ key: questionIntents.key })
    .from(answers)
    .innerJoin(questionIntents, eq(answers.intentId, questionIntents.id))
    .where(and(eq(answers.userId, userId), inArray(questionIntents.key, [...keys])));
  return new Set(rows.map((r) => r.key));
}

/** False when the person has one already: that one stays. */
export async function insertAnswerIfNone(
  tx: Tx,
  userId: string,
  intentKey: string,
  value: string,
): Promise<boolean> {
  if ((await answeredIntents(tx, userId, [intentKey])).size > 0) return false;
  const [intent] = await tx
    .select({ id: questionIntents.id })
    .from(questionIntents)
    .where(eq(questionIntents.key, intentKey))
    .orderBy(sql`${questionIntents.version} desc nulls last`)
    .limit(1);
  if (!intent) throw new Error('no such question');
  const res = await tx
    .insert(answers)
    .values({ userId, intentId: intent.id, value, source: 'user', confirmedAt: new Date() })
    .onConflictDoNothing({ target: [answers.userId, answers.intentId] });
  return res.rowCount === 1;
}
