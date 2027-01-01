/**
 * T-982: does a saved form have a place for a cover letter?
 *
 * One pure function, no model call. The draft step writes a letter only when this says yes. Cole's rule
 * (2026-12-30): a letter is written when the form has a cover letter field (a file or a text field) or a
 * field for additional attachments. A field is found by what the vendor names it (`cover_letter`) or by
 * its label, never by a guess from the job text. A form that cannot be read is the caller's case, not
 * this function's: `coverSlotOf(unknown)` returns `unreadable` so the caller keeps today's behaviour.
 */
import { FormSchemaSchema, type FormField } from './schema.js';

export type CoverSlot =
  /** A field made for a cover letter; the letter goes in as a file or as pasted text. */
  | { readonly kind: 'cover_letter'; readonly signature: string; readonly as: 'file' | 'text' }
  /** No cover letter field, but a file field for more attachments: the letter is attached there. */
  | { readonly kind: 'attachment'; readonly signature: string; readonly as: 'file' }
  /** The form was read and has no place for a letter. */
  | { readonly kind: 'none' }
  /** No form is saved or it does not parse. */
  | { readonly kind: 'unreadable' };

const COVER_LABEL = /\bcover[\s_-]*(letter|note)\b/i;
const ATTACHMENT_LABEL =
  /\b(additional|other|more|supporting|extra)\s+(attachments?|documents?|files?)\b|^attachments?\b/i;
const RESUME_KEYS = /^(resume|cv|_systemfield_resume)$/i;

function isCoverField(f: FormField): boolean {
  if (f.section !== 'standard' && f.section !== 'custom') return false;
  if (!['file', 'text', 'long_text'].includes(f.family)) return false;
  return /^cover[_-]?letter$/i.test(f.key) || COVER_LABEL.test(f.label);
}

function isAttachmentField(f: FormField): boolean {
  if (f.family !== 'file' || RESUME_KEYS.test(f.key) || f.knownIntent === 'resume') return false;
  if (f.section !== 'standard' && f.section !== 'custom') return false;
  return ATTACHMENT_LABEL.test(f.label);
}

export function coverSlotOf(schema: unknown): CoverSlot {
  const parsed = FormSchemaSchema.safeParse(schema);
  if (!parsed.success) return { kind: 'unreadable' };
  const fields = parsed.data.fields;
  const cover = fields.find(isCoverField);
  if (cover !== undefined)
    return {
      kind: 'cover_letter',
      signature: cover.signature,
      as: cover.family === 'file' ? 'file' : 'text',
    };
  const attach = fields.find(isAttachmentField);
  if (attach !== undefined) return { kind: 'attachment', signature: attach.signature, as: 'file' };
  return { kind: 'none' };
}

/** True when the letter should be written: a place for it, or nothing known about the form. */
export function formTakesCoverLetter(schema: unknown): boolean {
  return coverSlotOf(schema).kind !== 'none';
}
