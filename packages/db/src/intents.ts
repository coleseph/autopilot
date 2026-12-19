/**
 * Repository for the question intent catalog and observations (T-205). The catalog is global and
 * versioned: a change writes a new (key, version) row with its lexicon, never an UPDATE. The
 * caller opens the transaction: catalog writes and the review queue run in the intent_catalog
 * system scope; observations are written in the user's own transaction.
 */
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { intentLexicon, questionIntents, questionObservations } from './schema/index.js';
import type { Tx } from './tx.js';

export interface IntentVersionRow {
  readonly key: string;
  readonly version: number;
  readonly label: string;
  readonly riskClass: 'standard' | 'risky';
  readonly sensitivity: 'S0' | 'S1' | 'S2' | 'S3';
  readonly answerType: string;
  readonly inheritanceRule: 'account_only' | 'profile_overridable' | 'user_only';
  readonly exemplars: readonly string[];
  readonly lexicon: readonly { pattern: string; kind: 'phrase' | 'unless' | 'overrides' }[];
}

/** Inserts the version if (key, version) is new. Returns true when it was inserted. */
export async function insertIntentVersion(tx: Tx, row: IntentVersionRow): Promise<boolean> {
  const inserted = await tx
    .insert(questionIntents)
    .values({
      key: row.key,
      version: row.version,
      label: row.label,
      riskClass: row.riskClass,
      sensitivity: row.sensitivity,
      answerType: row.answerType,
      inheritanceRule: row.inheritanceRule,
      exemplars: [...row.exemplars],
    })
    .onConflictDoNothing({ target: [questionIntents.key, questionIntents.version] })
    .returning({ id: questionIntents.id });
  const id = inserted[0]?.id;
  if (id === undefined) return false;
  if (row.lexicon.length > 0) {
    await tx.insert(intentLexicon).values(
      row.lexicon.map((l) => ({
        intentId: id,
        pattern: l.pattern,
        kind: l.kind,
        version: row.version,
      })),
    );
  }
  return true;
}

export interface CatalogIntent {
  readonly id: string;
  readonly key: string;
  readonly version: number;
  readonly exemplars: readonly string[];
}

/** The latest version of every intent (ids are what answers and observations reference). */
export async function latestIntents(tx: Tx): Promise<CatalogIntent[]> {
  const rows = await tx
    .selectDistinctOn([questionIntents.key], {
      id: questionIntents.id,
      key: questionIntents.key,
      version: questionIntents.version,
      exemplars: questionIntents.exemplars,
    })
    .from(questionIntents)
    .orderBy(questionIntents.key, desc(questionIntents.version));
  return rows.map((r) => ({
    id: r.id,
    key: r.key,
    version: r.version ?? 0,
    exemplars: Array.isArray(r.exemplars) ? (r.exemplars as string[]) : [],
  }));
}

export interface ObservationInsert {
  readonly userId: string;
  readonly applicationId: string | null;
  readonly ats: string;
  readonly rawText: string;
  readonly normalizedText: string;
  readonly intentId: string | null;
  readonly confidence: number | null;
  readonly method: 'lexicon' | 'embedding' | 'model' | 'user' | null;
}

export async function insertQuestionObservation(tx: Tx, row: ObservationInsert): Promise<void> {
  await tx.insert(questionObservations).values({ ...row });
}

export interface ExemplarCandidateRow {
  readonly intentId: string;
  readonly normalizedText: string;
  /** Distinct accounts that answered this text for this intent and count as established. */
  readonly establishedAccounts: number;
}

export interface CandidateQuery {
  /** An account is established once its first observation is older than this. */
  readonly establishedBefore: Date;
  /** ...and it has at least this many observations (a throwaway account cannot vote). */
  readonly minObservations: number;
  readonly limit: number;
}

/**
 * The review queue: texts users assigned to an intent themselves (method 'user'), grouped by
 * intent and normalized text, with the count of distinct established accounts behind each.
 * Needs the intent_catalog scope (policy question_observations_intent_review).
 */
export async function listExemplarCandidates(
  tx: Tx,
  q: CandidateQuery,
): Promise<ExemplarCandidateRow[]> {
  const o = questionObservations;
  const established = tx.$with('established').as(
    tx
      .select({ userId: o.userId })
      .from(o)
      .groupBy(o.userId)
      .having(
        and(
          sql`min(${o.createdAt}) < ${q.establishedBefore.toISOString()}::timestamptz`,
          sql`count(*) >= ${q.minObservations}`,
        ),
      ),
  );
  const rows = await tx
    .with(established)
    .select({
      intentId: sql<string>`${o.intentId}`,
      normalizedText: sql<string>`${o.normalizedText}`,
      establishedAccounts: sql<number>`count(distinct ${o.userId})::int`,
    })
    .from(o)
    .innerJoin(established, eq(established.userId, o.userId))
    .where(and(eq(o.method, 'user'), isNotNull(o.intentId), isNotNull(o.normalizedText)))
    .groupBy(o.intentId, o.normalizedText)
    .orderBy(desc(sql`count(distinct ${o.userId})`))
    .limit(q.limit);
  return rows;
}

/**
 * Writes version n+1 of an intent with `text` added to its exemplars and the lexicon copied.
 * Returns the new version, or null when the intent is unknown or already has the exemplar.
 * The caller decides whether promotion is allowed (packages/intents review policy, AB-16).
 */
export async function appendIntentExemplar(
  tx: Tx,
  key: string,
  text: string,
): Promise<number | null> {
  const latest = (
    await tx
      .select()
      .from(questionIntents)
      .where(eq(questionIntents.key, key))
      .orderBy(desc(questionIntents.version))
      .limit(1)
  )[0];
  if (latest === undefined) return null;
  const exemplars = Array.isArray(latest.exemplars) ? (latest.exemplars as string[]) : [];
  if (exemplars.includes(text)) return null;
  const lexicon = await tx
    .select({ pattern: intentLexicon.pattern, kind: intentLexicon.kind })
    .from(intentLexicon)
    .where(eq(intentLexicon.intentId, latest.id));
  const version = (latest.version ?? 0) + 1;
  const inserted = await insertIntentVersion(tx, {
    key,
    version,
    label: latest.label,
    riskClass: latest.riskClass as IntentVersionRow['riskClass'],
    sensitivity: latest.sensitivity as IntentVersionRow['sensitivity'],
    answerType: latest.answerType ?? 'text',
    inheritanceRule: latest.inheritanceRule as IntentVersionRow['inheritanceRule'],
    exemplars: [...exemplars, text],
    lexicon: lexicon.map((l) => ({
      pattern: l.pattern ?? '',
      kind: l.kind as IntentVersionRow['lexicon'][number]['kind'],
    })),
  });
  return inserted ? version : null;
}
