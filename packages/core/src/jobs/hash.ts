/**
 * What goes into a job's content hash (T-306 section 3.5). Pure: the digest itself is computed by
 * the caller (packages/db) so core needs no Node crypto.
 */
import { normalizeDescription } from './description.js';

/** Bump when any normalizer changes behaviour: every job is then re-enriched as it is next seen. */
export const NORMALIZE_VERSION = 1;
/** Bump when the enrichment prompts or validation rules change. */
export const ENRICHMENT_VERSION = 1;

export interface HashInput {
  readonly normalizedTitle: string;
  readonly locations: readonly string[];
  readonly description: string | null;
  readonly comp: { min: number | null; max: number | null; currency: string | null } | null;
}

/** Stable JSON: object keys sorted, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** The text to hash for description_hash. */
export function descriptionHashInput(description: string | null): string {
  return normalizeDescription(description ?? '');
}

/** The text to hash for content_hash, given the already computed description hash. */
export function contentHashInput(input: HashInput, descriptionHash: string): string {
  return canonicalJson({
    v: NORMALIZE_VERSION,
    title: input.normalizedTitle,
    locations: [...input.locations].map((l) => l.trim().toLowerCase()).sort(),
    description_hash: descriptionHash,
    comp: input.comp === null ? null : [input.comp.min, input.comp.max, input.comp.currency],
  });
}
