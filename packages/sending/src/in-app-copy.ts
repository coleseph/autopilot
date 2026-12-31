/**
 * From the reviewed plan of answers to the copy an employer receives (T-969 D6, D12). Pure. The plan
 * was built from the live form only and holds no S3 answer; this file names each field it passes on, and
 * refuses whatever the copy has no place for, so nothing is left out without the person knowing.
 */
import type { FillOp, FillPlan, FormField, FormSchema } from '@autopilot/ats-core';
import type { SharedAnswerValue, SharedApplicationPayload, SharedFile } from '@autopilot/contracts';
import { buildSharedPayload } from '@autopilot/core';

/** The one question whose answer is the cover text; it is not repeated among the answers. */
const COVER = 'cover_letter_template';

export interface CopySender {
  readonly name: string;
  /** Used when the form does not ask for them; what the person answered on the form comes first. */
  readonly email: string | null;
  readonly phone: string | null;
}

export type CopyRefusal =
  | 'self_id_answer'
  | 'unknown_field'
  | 'duplicate_answer'
  | 'invalid'
  | 'file_question'
  | 'no_contact_email';

export type CopyResult =
  | {
      readonly ok: true;
      readonly payload: SharedApplicationPayload;
      /** For the receipt: field labels and the file's name, never a value. */
      readonly sharedFields: readonly string[];
      /** The signatures of the fields that go out. */
      readonly sent: ReadonlySet<string>;
    }
  | { readonly ok: false; readonly reason: CopyRefusal };

export const asksForResume = (schema: FormSchema): boolean =>
  schema.fields.some((f) => f.knownIntent === 'resume');

/** Self-ID questions sit in their own sections, whatever their key says. */
const isSelfId = (f: FormField): boolean => f.section === 'eeoc' || f.section === 'demographic';

function valueOf(op: Exclude<FillOp, { kind: 'attach' }>): SharedAnswerValue {
  switch (op.kind) {
    case 'type':
      return op.value;
    case 'choose':
      return op.option;
    case 'choose_many':
      return [...op.options];
    case 'check':
      return op.checked;
  }
}

/** A phone number the closed shape refuses is left out of the contact line; its answer still goes. */
const PHONE = /^\+?[0-9 ().-]{7,30}$/;

export function copyFromPlan(input: {
  readonly schema: FormSchema;
  readonly formVersionId: string;
  readonly plan: FillPlan;
  readonly sender: CopySender;
  readonly resume: SharedFile | null;
}): CopyResult {
  const { schema, plan, sender } = input;
  const fields = new Map(schema.fields.map((f) => [f.signature, f]));
  const answers: { key: string; value: SharedAnswerValue }[] = [];
  const byIntent = new Map<string, string>();
  const labels: string[] = [];
  const sent = new Set<string>();
  for (const op of plan.ops) {
    const field = fields.get(op.signature);
    if (field === undefined) return { ok: false, reason: 'unknown_field' };
    if (isSelfId(field) || op.sensitivity === 'S3') return { ok: false, reason: 'self_id_answer' };
    if (op.kind === 'attach') {
      // The copy carries one file, the resume this application was approved with.
      if (field.knownIntent !== 'resume' || input.resume === null)
        return { ok: false, reason: 'file_question' };
    } else {
      const value = valueOf(op);
      if (field.knownIntent !== undefined && typeof value === 'string')
        byIntent.set(field.knownIntent, value);
      if (field.knownIntent !== COVER) answers.push({ key: field.key, value });
    }
    labels.push(field.label);
    sent.add(op.signature);
  }
  const email = byIntent.get('email') ?? sender.email;
  if (email === null) return { ok: false, reason: 'no_contact_email' };
  const phone = byIntent.get('phone') ?? sender.phone;
  const resume = plan.ops.some((op) => op.kind === 'attach') ? input.resume : null;
  const built = buildSharedPayload(
    {
      displayName: sender.name,
      email,
      phone: phone !== null && PHONE.test(phone) ? phone : null,
      resume,
      coverText: byIntent.get(COVER) ?? null,
    },
    answers,
    {
      id: input.formVersionId,
      fieldKeys: schema.fields.map((f) => f.key),
      selfIdKeys: schema.fields.filter(isSelfId).map((f) => f.key),
    },
  );
  if (!built.ok) return built;
  return {
    ok: true,
    payload: built.payload,
    sharedFields: resume === null ? labels : [...labels, resume.fileName],
    sent,
  };
}
