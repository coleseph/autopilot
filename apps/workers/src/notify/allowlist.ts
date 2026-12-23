/**
 * Outside prod, only test recipients (T-717, review condition). Staging and dev share the real
 * SES account and the real push services, so a copy of production data or a stray subscription
 * must not reach a real person. Email goes only to an allow-listed address or `@domain`; push only
 * to subscriptions owned by an allow-listed user id. An empty list refuses everything. Prod does
 * not wrap the senders, and the lists are ignored there.
 */
import {
  PermanentSendError,
  type EmailMessage,
  type EmailSender,
  type PushTarget,
} from './senders.js';

export interface RecipientAllowList {
  /** Lower-case full addresses and `@domain` entries. */
  readonly emails: readonly string[];
  readonly userIds: readonly string[];
}

const EMAIL_ENTRY = /^(@[a-z0-9.-]+\.[a-z]{2,}|[^\s@,]+@[a-z0-9.-]+\.[a-z]{2,})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const split = (raw: string | undefined): string[] =>
  (raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s !== '');

/** Throws on a malformed entry: a typo must stop the boot, not silently widen or narrow the list. */
export function parseAllowList(emails: string | undefined, userIds: string | undefined) {
  const e = split(emails);
  const u = split(userIds);
  for (const entry of e) {
    if (!EMAIL_ENTRY.test(entry))
      throw new Error('NOTIFY_ALLOW_EMAILS entries are addresses or @domain');
  }
  for (const id of u) {
    if (!UUID.test(id)) throw new Error('NOTIFY_ALLOW_USER_IDS entries are user ids (UUIDs)');
  }
  return { emails: e, userIds: u } satisfies RecipientAllowList;
}

export function emailAllowed(list: RecipientAllowList, address: string): boolean {
  const a = address.trim().toLowerCase();
  const at = a.lastIndexOf('@');
  if (at <= 0) return false;
  return list.emails.includes(a) || list.emails.includes(a.slice(at));
}

/** Refuses with a permanent error, so the claim is kept and the outbox does not retry. */
export function restrictEmailSender(
  inner: EmailSender,
  list: RecipientAllowList,
  onMetric?: (name: string) => void,
): EmailSender {
  return {
    send: async (m: EmailMessage) => {
      if (!emailAllowed(list, m.to)) {
        onMetric?.('notify.email.not_allow_listed');
        throw new PermanentSendError('recipient is not on the allow-list', 'NotAllowListed');
      }
      await inner.send(m);
    },
  };
}

/** A user who is not allow-listed has no push targets, so nothing is decrypted or sent for them. */
export function restrictPushTargets(
  inner: (userId: string) => Promise<readonly PushTarget[]>,
  list: RecipientAllowList,
  onMetric?: (name: string) => void,
): (userId: string) => Promise<readonly PushTarget[]> {
  return (userId) => {
    if (!list.userIds.includes(userId.toLowerCase())) {
      onMetric?.('notify.push.not_allow_listed');
      return Promise.resolve([]);
    }
    return inner(userId);
  };
}
