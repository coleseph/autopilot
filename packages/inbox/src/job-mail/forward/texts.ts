/**
 * The text versions (T-1016 section 5). The forwarder asks for one with `text_wanted_at`; the sorter
 * looks every few seconds, reads the stored message in its child process, and writes one text/plain
 * message to `text/<message id>`. The person's address is not known here: the forwarder adds the `To`
 * line when it sends. Running it twice changes nothing: a message that has a `text_key` is not due.
 */
import type { DataAccess, TextDue } from '@autopilot/db';
import { setTextKey, textsDue } from '@autopilot/db';
import { currentOrigin, withSystemTrace } from '@autopilot/observability';
import type { RawMail } from '../raw-mail.js';
import { buildTextForward, type TextReason } from './message.js';

export interface TextDeps {
  readonly data: Pick<DataAccess, 'withSystemTx' | 'withUserTx'>;
  readonly store: {
    read(key: string): Promise<Uint8Array | null>;
    put(key: string, bytes: Uint8Array): Promise<void>;
  };
  readonly parse: (bytes: Uint8Array) => Promise<RawMail | null>;
  readonly from: string;
  readonly productName: string;
  readonly ourDomains: readonly string[];
  readonly tripKey: Uint8Array;
  readonly now: () => Date;
}

/** Why the message goes as text, in the words of the design's list. */
export function textReasonOf(d: Pick<TextDue, 'releasedFrom' | 'lastResult' | 'form'>): TextReason {
  if (d.lastResult === 'rejected_form') return 'form_refused';
  if (d.releasedFrom === 'virus') return 'virus';
  if (d.releasedFrom === 'unhandled' || d.form === 'text') return 'unchecked';
  return 'asked';
}

const UNREADABLE = 'We could not read the text of this message. Ask the employer to send it again.';

async function one(deps: TextDeps, d: TextDue): Promise<boolean> {
  const raw = await deps.store.read(d.objectKey);
  if (raw === null) return false;
  const parsed = await deps.parse(raw);
  const bytes = buildTextForward({
    raw,
    text: parsed === null || parsed.text === '' ? UNREADABLE : parsed.text,
    reason: textReasonOf(d),
    receivedAt: d.receivedAt,
    senderDomain: d.senderDomain,
    senderVerified: d.senderVerified,
    markedSpam: d.markedSpam,
    to: '',
    from: deps.from,
    productName: deps.productName,
    ourDomains: deps.ourDomains,
    messageId: d.messageId,
    tripKey: deps.tripKey,
    now: deps.now(),
  });
  const key = `text/${d.messageId}`;
  await deps.store.put(key, bytes);
  await deps.data.withUserTx(d.userId, (tx) => setTextKey(tx, d.userId, d.messageId, key));
  return true;
}

/** One pass: the messages that want a text version, up to `limit`. Returns how many were made. */
export const makeTexts = (deps: TextDeps, limit = 20): Promise<number> =>
  withSystemTrace('job_mail', async () => {
    const due = await deps.data.withSystemTx(
      { scope: 'job_mail_lookup', reason: 'text versions wanted', trace: currentOrigin() },
      (tx) => textsDue(tx, limit),
    );
    let made = 0;
    for (const d of due) if (await one(deps, d)) made += 1;
    return made;
  });
