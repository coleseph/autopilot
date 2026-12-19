/** Loader for fixtures/evals/email/labelled.jsonl (test and script use only). */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EMAIL_CATEGORIES, type EmailCategory } from '@autopilot/llm-gateway';
import * as z from 'zod/v4';
import type { EmailMessage } from './classify.js';

export const LABELLED_PATH = fileURLToPath(
  new URL('../../../../fixtures/evals/email/labelled.jsonl', import.meta.url),
);

const Row = z.strictObject({
  id: z.string(),
  split: z.enum(['dev', 'heldout']),
  from: z.string(),
  subject: z.string(),
  text: z.string(),
  auth: z.enum(['pass', 'fail', 'none', 'forged']),
  label: z.enum(EMAIL_CATEGORIES),
  also_ok: z.array(z.enum(EMAIL_CATEGORIES)),
  tags: z.array(z.string()),
});
export type LabelledRow = z.infer<typeof Row>;

export function loadLabelled(path: string = LABELLED_PATH): LabelledRow[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => Row.parse(JSON.parse(l)));
}

/** Builds the Authentication-Results headers a row's `auth` value stands for. */
export function toMessage(row: LabelledRow): EmailMessage {
  const domain = row.from.slice(row.from.lastIndexOf('@') + 1).replace(/>$/, '');
  const real = (r: string) =>
    `mx.google.com; dkim=${r} header.i=@${domain} header.s=s1; spf=${r} smtp.mailfrom=${domain}; dmarc=${r} (p=REJECT) header.from=${domain}`;
  const headers: Record<LabelledRow['auth'], string[]> = {
    pass: [real('pass')],
    fail: [real('fail')],
    none: [],
    forged: [`attacker.example; dmarc=pass header.from=${domain}`, real('fail')],
  };
  return {
    from: row.from,
    subject: row.subject,
    text: row.text,
    authenticationResults: headers[row.auth],
  };
}

export const PROTECTED_LABELS: ReadonlySet<EmailCategory> = new Set([
  'interview_scheduling',
  'assessment_action',
]);
