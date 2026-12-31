/**
 * The register again, over a form version as it was stored (T-968 D9). The listing worker sees only
 * the compiled schema, so everything is derived from the fields: the hash, the certifying flag and
 * each question's verdict. A field that says it is a library or self-ID question must be exactly the
 * one we compile; anything else would let an employer's wording carry our meaning.
 */
import { FormSchemaSchema, type FormField } from '@autopilot/ats-core';
import { canonical, libraryField, nativeFormHash, selfIdField } from './form.js';
import { certifying, customText, judgeQuestion, lexiconIntent } from './judge.js';
import { libraryEntry } from './library.js';
import type { QuestionVerdict } from './question-rules.js';
import { SELF_ID_BLOCKS } from './self-id.js';

const CUSTOM = 'custom_';

export interface CompiledQuestion {
  /** The question id the employer's draft gave it. */
  readonly id: string;
  readonly text: string;
  readonly result: QuestionVerdict;
}

export interface CompiledCheck {
  /** False when the stored form is not one our compiler could have made. */
  readonly sound: boolean;
  readonly custom: readonly CompiledQuestion[];
}

export interface StoredFormVersion {
  readonly schema: unknown;
  readonly contentHash: string;
  readonly certifies: boolean;
  readonly selfIdBlock: string | null;
}

function customQuestion(f: FormField, places: readonly string[]): CompiledQuestion | null {
  if (!f.key.startsWith(CUSTOM) || f.section !== 'custom' || f.knownIntent !== undefined)
    return null;
  const options = f.options.map((o) => o.label);
  const text = customText(f.label, f.description, options);
  return { id: f.key.slice(CUSTOM.length), text, result: judgeQuestion(text, places).result };
}

export function checkCompiledForm(
  version: StoredFormVersion,
  places: readonly string[],
): CompiledCheck {
  const parsed = FormSchemaSchema.safeParse(version.schema);
  if (!parsed.success) return { sound: false, custom: [] };
  const block = version.selfIdBlock === null ? undefined : SELF_ID_BLOCKS[version.selfIdBlock];
  const selfId = new Map((block?.questions ?? []).map(selfIdField).map((f) => [f.key, f]));
  const custom: CompiledQuestion[] = [];
  let certifies = false;
  let sound =
    nativeFormHash(parsed.data) === version.contentHash &&
    (version.selfIdBlock === null) === (block === undefined);
  for (const f of parsed.data.fields) {
    const blockField = selfId.get(f.key);
    const entry = f.knownIntent === undefined ? undefined : libraryEntry(f.knownIntent);
    const ours = blockField ?? (entry === undefined ? undefined : libraryField(entry, f.required));
    if (ours !== undefined) {
      sound &&= canonical(f) === canonical(ours);
      if (blockField === undefined) certifies ||= certifying(f.knownIntent ?? null);
      selfId.delete(f.key);
      continue;
    }
    const q = customQuestion(f, places);
    if (q === null) sound = false;
    else {
      certifies ||= certifying(lexiconIntent(q.text));
      custom.push(q);
    }
  }
  // A block that was turned on carries every one of its questions, or it is not our block.
  return { sound: sound && selfId.size === 0 && certifies === version.certifies, custom };
}
