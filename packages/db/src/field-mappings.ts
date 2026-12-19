/**
 * field_mappings repository (T-405, doc 04 section 6): the global cache of field signature ->
 * intent, so a model is consulted once per new field shape, not once per application.
 *
 * The cache is shared by every user, so it is a poisoning target (TM-LLM-06). Writes come only
 * from workers (autopilot_worker; the app role can only read) and a new row never overwrites an
 * existing one. Whether a row may be trusted is decided by `mappingTrust` in ats-core: only a
 * human-reviewed row counts as an exact mapping (the S3 rule, TM-TLR-03).
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type FieldMappingMethod = 'lexicon' | 'embedding' | 'model' | 'review';

export interface FieldMappingRow {
  readonly signature: string;
  readonly intentKey: string | null;
  readonly confidence: number | null;
  readonly method: string | null;
  readonly evidenceCount: number;
  readonly reviewed: boolean;
}

const MAX_LOOKUP = 500;

/** Cached mappings for the given signatures (oldest row first when a signature has several). */
export async function lookupFieldMappings(
  tx: Tx,
  signatures: readonly string[],
): Promise<FieldMappingRow[]> {
  const unique = [...new Set(signatures)].slice(0, MAX_LOOKUP);
  if (unique.length === 0) return [];
  const res = await tx.execute<{
    signature: string;
    intent_key: string | null;
    confidence: number | null;
    method: string | null;
    evidence_count: number;
    reviewed: boolean;
  }>(sql`
    SELECT fm.signature, qi.key AS intent_key, fm.confidence, fm.method, fm.evidence_count,
           fm.reviewed_at IS NOT NULL AS reviewed
      FROM field_mappings fm
      LEFT JOIN question_intents qi ON qi.id = fm.intent_id
     WHERE fm.signature = ANY(${sql.raw('ARRAY[')}${sql.join(
       unique.map((s) => sql`${s}::text`),
       sql`, `,
     )}${sql.raw(']')})
     ORDER BY fm.signature, fm.created_at, fm.id`);
  return res.rows.map((r) => ({
    signature: r.signature,
    intentKey: r.intent_key,
    confidence: r.confidence,
    method: r.method,
    evidenceCount: r.evidence_count,
    reviewed: r.reviewed,
  }));
}

export interface NewFieldMapping {
  readonly signature: string;
  readonly intentKey: string;
  readonly method: Exclude<FieldMappingMethod, 'review'>;
  readonly confidence: number;
}

/**
 * Records a machine mapping for a signature that has none yet. Never updates or replaces an
 * existing row, and never marks a row reviewed. Returns true when a row was inserted.
 */
export async function recordFieldMapping(tx: Tx, m: NewFieldMapping): Promise<boolean> {
  if (!(m.confidence >= 0 && m.confidence <= 1)) throw new RangeError('confidence out of range');
  if (m.signature.length === 0 || m.signature.length > 400) throw new RangeError('bad signature');
  // Serialize writers per signature so two workers cannot both insert.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`field_mappings:${m.signature}`}, 0))`,
  );
  const res = await tx.execute<{ id: string }>(sql`
    INSERT INTO field_mappings (signature, intent_id, value_rule, confidence, method, evidence_count)
    SELECT ${m.signature}, qi.id, '{}'::jsonb, ${m.confidence}, ${m.method}, 0
      FROM question_intents qi
     WHERE qi.key = ${m.intentKey}
       AND NOT EXISTS (SELECT 1 FROM field_mappings WHERE signature = ${m.signature})
     ORDER BY qi.version DESC NULLS LAST
     LIMIT 1
    RETURNING id`);
  return res.rows.length > 0;
}
