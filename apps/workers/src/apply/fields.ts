/**
 * Field intents for one form (T-405 part 2, doc 04 section 6). For each field of a FormSchema:
 *
 * 1. the vendor's fixed field name (exact),
 * 2. else the shared `field_mappings` cache (exact only if a person reviewed the row),
 * 3. else the question matcher (lexicon, embeddings, then the model), whose answer is cached
 *    so the model is consulted once per new field shape, not once per application.
 *
 * Cache reads and writes are short system transactions; the matcher runs outside them
 * (no third-party I/O inside a database transaction).
 */
import type { TraceOrigin } from '@autopilot/contracts';
import {
  mappingTrust,
  normalizeLabel,
  type CachedMapping,
  type FormSchema,
} from '@autopilot/ats-core';
import {
  lookupFieldMappings,
  recordFieldMapping,
  type DataAccess,
  type NewFieldMapping,
} from '@autopilot/db';

/** `confirmed`: the person said which intent this question asks (T-956 ask once, confirmedMappings). */
export type FieldIntentMethod =
  'vendor' | 'cache' | 'lexicon' | 'embedding' | 'model' | 'confirmed' | 'none';

export interface FieldIntent {
  readonly signature: string;
  readonly intentKey: string | null;
  readonly method: FieldIntentMethod;
  readonly confidence: number;
  /** Exact mappings may carry S3 answers (ats-core S3 rule). */
  readonly exact: boolean;
  /** Cache trust for lane policy: Auto uses only `exact` or `trusted` mappings. */
  readonly trust: 'exact' | 'trusted' | 'suggested' | 'none';
}

/** Structural view of packages/intents `Matcher`. */
export interface QuestionMatcher {
  match(question: string): Promise<
    | {
        readonly kind: 'matched';
        readonly intent: string;
        readonly confidence: number;
        readonly method: 'lexicon' | 'embedding' | 'model';
      }
    | { readonly kind: 'unknown' }
  >;
}

export interface FieldIntentStore {
  lookup(signatures: readonly string[]): Promise<CachedMapping[]>;
  record(mapping: NewFieldMapping): Promise<boolean>;
}

export function createFieldIntentStore(
  data: DataAccess,
  request: { readonly userId: string; readonly trace: TraceOrigin },
): FieldIntentStore {
  const req = {
    scope: 'application_runner' as const,
    userId: request.userId,
    trace: request.trace,
  };
  return {
    lookup: (signatures) =>
      data.withSystemTx({ ...req, reason: 'field_mappings.lookup' }, (tx) =>
        lookupFieldMappings(tx, signatures),
      ),
    record: (mapping) =>
      data.withSystemTx({ ...req, reason: 'field_mappings.record' }, (tx) =>
        recordFieldMapping(tx, mapping),
      ),
  };
}

const NONE = {
  intentKey: null,
  method: 'none',
  confidence: 0,
  exact: false,
  trust: 'none',
} as const;

async function resolveOne(
  deps: { readonly store: FieldIntentStore; readonly matcher: QuestionMatcher },
  field: FormSchema['fields'][number],
  hit: CachedMapping | undefined,
): Promise<FieldIntent> {
  const { signature } = field;
  if (field.knownIntent !== undefined)
    return {
      signature,
      intentKey: field.knownIntent,
      method: 'vendor',
      confidence: 1,
      exact: true,
      trust: 'exact',
    };
  if (hit !== undefined) {
    const trust = mappingTrust(hit);
    return {
      signature,
      intentKey: hit.intentKey,
      method: 'cache',
      confidence: hit.confidence ?? 0,
      exact: trust === 'exact',
      trust,
    };
  }
  const question = field.description ? `${field.label} ${field.description}` : field.label;
  if (normalizeLabel(question) === '' || field.family === 'unsupported')
    return { signature, ...NONE };
  const m = await deps.matcher.match(question);
  if (m.kind !== 'matched') return { signature, ...NONE };
  await deps.store.record({
    signature,
    intentKey: m.intent,
    method: m.method,
    confidence: m.confidence,
  });
  return {
    signature,
    intentKey: m.intent,
    method: m.method,
    confidence: m.confidence,
    exact: false,
    trust: 'suggested',
  };
}

export async function resolveFieldIntents(
  deps: { readonly store: FieldIntentStore; readonly matcher: QuestionMatcher },
  schema: FormSchema,
): Promise<FieldIntent[]> {
  const cached = new Map<string, CachedMapping>();
  for (const m of await deps.store.lookup(schema.fields.map((f) => f.signature))) {
    if (!cached.has(m.signature) && m.intentKey !== null) cached.set(m.signature, m);
  }
  const out: FieldIntent[] = [];
  // Sequential on purpose: one model call at a time keeps per-application cost bounded.
  for (const field of schema.fields)
    out.push(await resolveOne(deps, field, cached.get(field.signature)));
  return out;
}
