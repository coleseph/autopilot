/**
 * `buildSharedPayload` (T-969 D6, docs/design/T-969.md): the one function that makes what an employer
 * receives. It reads only the three inputs below and copies named fields one by one, never by spreading
 * an object, so nothing it is not given and nothing it does not name can reach the copy (AC 2).
 *
 * - Answers must belong to the exact live form version (review condition 7). An answer to a field key
 *   that version doesn't have refuses the whole copy, so a stale draft can't carry an answer to a
 *   question the candidate never saw.
 * - Self-ID answers are never copied (D12): they go to the T-968 store on their own path. An answer to
 *   any of the form's self-ID keys (the set the compiler gives, never a key prefix) refuses the copy.
 * - The result is parsed with the strict `SharedApplicationPayload`, so an out-of-range value refuses.
 *
 * Pure and deterministic: answers come out in the form version's field order.
 */
import {
  SHARED_PAYLOAD_VERSION,
  SharedApplicationPayload,
  type SharedAnswerValue,
  type SharedFile,
} from '@autopilot/contracts';

/** The parts of the approved draft (at the version the provenance pass recorded) that are shared. */
export interface SharedPayloadDraft {
  readonly displayName: string;
  readonly email: string;
  readonly phone: string | null;
  readonly resume: SharedFile | null;
  readonly coverText: string | null;
}

export interface SharedPayloadAnswer {
  readonly key: string;
  readonly value: SharedAnswerValue;
}

/** The job's live form version: its id, its field keys in form order, and its self-ID field keys. */
export interface LiveFormVersion {
  readonly id: string;
  readonly fieldKeys: readonly string[];
  /** From the compiled form (`compileNativeForm().selfIdKeys`), never derived from a key's name. */
  readonly selfIdKeys: readonly string[];
}

export type SharedPayloadResult =
  | { readonly ok: true; readonly payload: SharedApplicationPayload }
  | {
      readonly ok: false;
      readonly reason: 'self_id_answer' | 'unknown_field' | 'duplicate_answer' | 'invalid';
    };

export function buildSharedPayload(
  draft: SharedPayloadDraft,
  answers: readonly SharedPayloadAnswer[],
  formVersion: LiveFormVersion,
): SharedPayloadResult {
  const known = new Set(formVersion.fieldKeys);
  const selfId = new Set(formVersion.selfIdKeys);
  const byKey = new Map<string, SharedAnswerValue>();
  for (const a of answers) {
    if (selfId.has(a.key)) return { ok: false, reason: 'self_id_answer' };
    if (!known.has(a.key)) return { ok: false, reason: 'unknown_field' };
    if (byKey.has(a.key)) return { ok: false, reason: 'duplicate_answer' };
    byKey.set(a.key, a.value);
  }
  const shared: { key: string; value: SharedAnswerValue }[] = [];
  for (const key of formVersion.fieldKeys) {
    const value = byKey.get(key);
    if (value === undefined) continue;
    shared.push({ key, value: Array.isArray(value) ? [...value] : value });
  }
  const resume = draft.resume;
  const parsed = SharedApplicationPayload.safeParse({
    version: SHARED_PAYLOAD_VERSION,
    formVersionId: formVersion.id,
    candidate: { displayName: draft.displayName, email: draft.email, phone: draft.phone },
    resume:
      resume === null
        ? null
        : { fileName: resume.fileName, mimeType: resume.mimeType, sizeBytes: resume.sizeBytes },
    coverText: draft.coverText,
    answers: shared,
  });
  return parsed.success ? { ok: true, payload: parsed.data } : { ok: false, reason: 'invalid' };
}
