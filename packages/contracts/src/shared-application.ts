/**
 * What an employer receives for one in-app application (T-969 D6, docs/design/T-969.md). The copy is a
 * closed shape: `.strict()` at every level, built only by `buildSharedPayload` in packages/core, and it
 * has no field for anything the candidate side knows about the send (AC 2). Self-ID answers are never
 * in it: they go to the separate T-968 store, unlinkable from the copy (D12).
 */
import { z } from 'zod';

/**
 * Keys an employer-facing shape may never carry, at any depth (AC 2, section 8). The schema test walks
 * `SharedApplicationPayload` and every employer response schema against this list. A key is refused when
 * it equals an entry or contains one as a `_`-separated part (so `fit_score` and `lane` both match).
 */
export const EMPLOYER_FORBIDDEN_KEYS = [
  'fit',
  'score',
  'lane',
  'reason',
  'reasons',
  'approval',
  'channel',
  'route',
  'self_id',
  'selfid',
  'other_application',
  'inbox',
  'policy',
  'fact',
  'facts',
  'fact_ids',
  'provenance',
  'trace',
  'placement',
] as const;

/** A native form field key (T-968): a library, custom or self-ID question. */
export const NativeFieldKey = z.string().regex(/^(lib|custom|selfid)_[a-z0-9_.-]{1,100}$/);

/** One answer value as the candidate gave it. Strings are capped; nothing is free-form JSON. */
export const SharedAnswerValue = z.union([
  z.string().max(10_000),
  z.array(z.string().max(500)).max(100),
  z.number().refine(Number.isFinite, 'must be finite'),
  z.boolean(),
]);
export type SharedAnswerValue = z.infer<typeof SharedAnswerValue>;

/** The resume as the employer sees it: metadata only. The object key stays in the copy's file keys. */
export const SharedFile = z.strictObject({
  fileName: z.string().min(1).max(255),
  mimeType: z.enum([
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ]),
  sizeBytes: z
    .number()
    .int()
    .min(1)
    .max(10 * 1024 * 1024),
});
export type SharedFile = z.infer<typeof SharedFile>;

export const SHARED_PAYLOAD_VERSION = 1;

export const SharedApplicationPayload = z.strictObject({
  version: z.literal(SHARED_PAYLOAD_VERSION),
  /** The live form version the answers belong to (T-969 condition 7). */
  formVersionId: z.uuid(),
  candidate: z.strictObject({
    displayName: z.string().trim().min(1).max(200),
    /** The contact address the candidate set for applications (the `+jobs` address by default). */
    email: z.email().max(320),
    phone: z
      .string()
      .regex(/^\+?[0-9 ().-]{7,30}$/)
      .nullable(),
  }),
  resume: SharedFile.nullable(),
  coverText: z.string().max(20_000).nullable(),
  /** Answers keyed by the form version's field keys. Never a self-ID key. */
  answers: z
    .array(z.strictObject({ key: NativeFieldKey, value: SharedAnswerValue }))
    .max(90)
    .refine((a) => a.every((x) => !x.key.startsWith('selfid_')), 'self-ID answers are never shared')
    .refine((a) => new Set(a.map((x) => x.key)).size === a.length, 'answer keys are unique'),
});
export type SharedApplicationPayload = z.infer<typeof SharedApplicationPayload>;

/** True when `key` is a forbidden key or holds one as a `_`-separated part. */
export function isForbiddenEmployerKey(key: string): boolean {
  const k = key
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/-/g, '_');
  return EMPLOYER_FORBIDDEN_KEYS.some(
    (f) => k === f || k.startsWith(`${f}_`) || k.endsWith(`_${f}`) || k.includes(`_${f}_`),
  );
}
