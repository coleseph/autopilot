/**
 * The words of the `mail_held` notice (T-1016 section 6). It is the first notice with words that
 * strangers chose (a sender's domain), so one function builds it, and only from what it lists below:
 * a domain in `xn--` form written `acme[.]com`, a reason from a closed list, a day. A domain with
 * 9 or more digits in a row, or anything that is not a plain host name, is shown as "a sender".
 */
export type HeldReason =
  | 'spam'
  | 'virus'
  | 'old_address'
  | 'too_many'
  | 'one_sender'
  | 'unhandled'
  | 'rejection'
  | 'refused';

export interface HeldItem {
  readonly domain: string | null;
  readonly verified: boolean;
  readonly reason: HeldReason;
  /** The day the message goes if nobody asks for it. */
  readonly goesOn: Date;
}

const REASON_WORDS: Readonly<Record<HeldReason, string>> = {
  spam: 'marked as spam',
  virus: 'a virus was found',
  old_address: 'sent to an address you replaced',
  too_many: 'too many messages in a day',
  one_sender: 'too many from one sender',
  unhandled: 'we could not read it',
  rejection: 'kept for your summary',
  refused: 'your mailbox refused it',
};

export const MAX_LISTED = 20;

/** `acme[.]com` in `xn--` form, or "a sender" when it is not a plain host name. */
export function senderWords(domain: string | null): string {
  if (domain === null) return 'a sender';
  let host: string;
  try {
    host = new URL(`http://${domain}`).hostname;
  } catch {
    return 'a sender';
  }
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/u.test(host))
    return 'a sender';
  if (/\d{9,}/u.test(host) || host.length > 120) return 'a sender';
  return host.replaceAll('.', '[.]');
}

const day = (d: Date): string => d.toISOString().slice(0, 10);

export interface HeldNotice {
  readonly title: string;
  readonly body: string;
}

/** Up to 20 lines, then the number of the rest. The count is of the list, so it is never a secret. */
export function buildHeldNotice(items: readonly HeldItem[]): HeldNotice {
  const n = items.length;
  const lines = items.slice(0, MAX_LISTED).map((i) => {
    const who = `${senderWords(i.domain)}${i.verified ? '' : ' (not verified)'}`;
    return `- ${who}: ${REASON_WORDS[i.reason]}. It goes on ${day(i.goesOn)} unless you ask for it.`;
  });
  const rest = n > MAX_LISTED ? [`And ${String(n - MAX_LISTED)} more.`] : [];
  return {
    title: n === 1 ? 'A reply is waiting in the app' : 'Replies are waiting in the app',
    body: [
      n === 1
        ? 'We kept one reply to your application address back.'
        : `We kept ${String(n)} replies to your application address back.`,
      ...lines,
      ...rest,
      'Open the list in the app to send them to your own mailbox.',
    ].join('\n'),
  };
}
