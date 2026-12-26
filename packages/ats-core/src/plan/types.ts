/**
 * FillContext and FillPlan (T-405, doc 04 section 6).
 *
 * The FillContext is everything the pure planner may read: the prepared answers from T-404
 * (by field signature), the values behind their references, and the files. The FillPlan is the
 * reviewed list of what will be typed where, by signature. Executors fill only what the plan
 * names (TM-EXT-02). The plan holds values, so it is S3 when any op is S3: traces and logs use
 * `redactPlan`, never the plan itself.
 */
import type { PreparedAnswer, Sensitivity } from '@autopilot/core';
import type { FormHost } from '../form/schema.js';

export type PlanValue = string | readonly string[] | number | boolean;

export type MappingTrust = 'exact' | 'trusted' | 'suggested';

/** The answer T-404 prepared for one field. */
export type FieldAnswerPrep =
  | PreparedAnswer
  | { readonly kind: 'needs_you'; readonly reason: string }
  | { readonly kind: 'skip_optional' };

export interface FieldAnswer {
  /** The intent the field was mapped to, or null. */
  readonly intent: string | null;
  /**
   * True only when the mapping is exact: the vendor's fixed field name, or a reviewed
   * `field_mappings` row (AB-16). Fuzzy and model matches are never exact. S3 fields need it.
   */
  readonly exact: boolean;
  /**
   * How far the mapping may be trusted (T-409 section 4). `exact` is `trust === 'exact'`.
   * Absent means `suggested`: the Auto lane fails closed on anything it cannot vouch for.
   */
  readonly trust?: MappingTrust;
  readonly prepared: FieldAnswerPrep;
}

export interface RefValue {
  readonly value: PlanValue;
  readonly sensitivity: Sensitivity;
  /** The intent this stored value answers. */
  readonly intent: string;
}

/** A file the executor uploads; bytes are loaded by the runtime, never held in the plan. */
export interface FileHandle {
  readonly fileId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  /**
   * `inline`: a rendered file sealed under the user's key, so the runtime asks the API for the
   * bytes (T-704 §8). Absent: an uploaded file served by a short presigned URL.
   */
  readonly delivery?: 'inline' | undefined;
}

export interface FillContext {
  /** Prepared answers by field signature. */
  readonly answers: ReadonlyMap<string, FieldAnswer>;
  /** Decrypted values behind `ref` answers. Built just before planning, dropped right after. */
  readonly refs: ReadonlyMap<string, RefValue>;
  /** Files behind `ref` answers to file fields. */
  readonly files: ReadonlyMap<string, FileHandle>;
}

export type OpSensitivity = 'S1' | 'S2' | 'S3';
export type OpSource =
  'account' | 'profile_override' | 'user_answer' | 'pack' | 'derived' | 'composed';

interface OpBase {
  readonly signature: string;
  readonly label: string;
  readonly sensitivity: OpSensitivity;
  readonly source: OpSource;
  readonly factIds: readonly string[];
}

export type FillOp =
  | (OpBase & { readonly kind: 'type'; readonly value: string })
  | (OpBase & { readonly kind: 'choose'; readonly option: string })
  | (OpBase & { readonly kind: 'choose_many'; readonly options: readonly string[] })
  | (OpBase & { readonly kind: 'check'; readonly checked: boolean })
  | (OpBase & { readonly kind: 'attach'; readonly file: FileHandle });

export type PlanNeedsYouReason =
  | 'no_answer'
  | 'unsupported_field'
  | 'ref_missing'
  | 'file_missing'
  | 's3_not_exact'
  | 'type_mismatch'
  | 'option_unmapped'
  | 'too_long'
  | 'consent_not_given'
  | (string & {});

export interface PlanNeedsYou {
  readonly signature: string;
  readonly label: string;
  readonly required: boolean;
  readonly reason: PlanNeedsYouReason;
}

export interface FillPlan {
  readonly version: 1;
  /** `autopilot` only for a native form (T-968). The wire schema accepts the outside systems only. */
  readonly ats: FormHost;
  readonly ops: readonly FillOp[];
  /** Fields the user must answer before this application can be submitted. */
  readonly needsYou: readonly PlanNeedsYou[];
  /** Optional fields left empty on purpose. */
  readonly skipped: readonly { readonly signature: string; readonly reason: string }[];
  /** True when no required field is left for the user. */
  readonly complete: boolean;
}
