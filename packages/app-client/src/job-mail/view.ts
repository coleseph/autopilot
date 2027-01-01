/**
 * What the list of employers' replies says (T-1015, docs/design/T-1013.md 3.5). Pure text, shared by
 * web and phone. A sender's domain is shown as text and is never turned into a link.
 */
import type { JobMailItem } from '@autopilot/contracts';

export type JobMailGroupKey = JobMailItem['group'];

export const GROUP_ORDER: readonly JobMailGroupKey[] = [
  'needs_you',
  'other',
  'sign_in',
  'rejections',
];

export const GROUP_TITLE: Readonly<Record<JobMailGroupKey, string>> = {
  needs_you: 'Needs you',
  other: 'Everything else',
  sign_in: 'Sign-in mail',
  rejections: 'Rejections',
};

const CATEGORY_TEXT: Readonly<Record<string, string>> = {
  interview_scheduling: 'Interview request',
  assessment_action: 'Assessment',
  recruiter_outreach: 'Message from a recruiter',
  rejection: 'Rejection',
  auto_ack: 'Application received',
  verification_code: 'Sign-in mail',
  other: 'Other message',
};

const HELD_TEXT: Readonly<Record<NonNullable<JobMailItem['heldReason']>, string>> = {
  spam: 'Held: marked as spam',
  virus: 'Held: a virus was found',
  old_address: 'Held: sent to an address you replaced',
  too_many: 'Held: too many messages in a day',
  one_sender: 'Held: too many from one sender',
  unhandled: 'Held: we could not read it',
  rejection: 'Kept for your summary',
  refused: 'Held: your mailbox refused it',
};

export const categoryText = (category: string | null): string =>
  category === null ? 'Message we could not sort' : (CATEGORY_TEXT[category] ?? 'Other message');

/** ASCII (`xn--`) form of a domain, so that look-alike letters show; the text as given if it cannot be read. */
function asciiHost(domain: string): string {
  try {
    return new URL(`http://${domain}`).hostname;
  } catch {
    return domain;
  }
}

/** The sender's domain in `xn--` form, written `acme[.]com` so that nothing makes it a link. */
export const domainText = (domain: string | null): string =>
  domain === null ? 'an unknown sender' : asciiHost(domain).replaceAll('.', '[.]');

/** One line for a row: what it was, from whom, and where it stands. */
export function itemSentence(m: JobMailItem): string {
  const what = `${categoryText(m.category)} from ${domainText(m.senderDomain)}`;
  if (m.state === 'held')
    return `${what}. ${m.heldReason === null ? 'Held' : HELD_TEXT[m.heldReason]}.`;
  if (m.state === 'deleted')
    return `${what}. The text is gone after 7 days; the row keeps what it was.`;
  if (m.state === 'waiting') return `${what}. On its way to your inbox.`;
  if (m.state === 'forwarded') return `${what}. Sent on to your inbox.`;
  return m.group === 'sign_in' ? `${what}. Sent on to your inbox.` : `${what}.`;
}

/** Rows by group, each group newest first as the API sent them; empty groups are left out. */
export function groupItems(
  items: readonly JobMailItem[],
): readonly { key: JobMailGroupKey; title: string; items: readonly JobMailItem[] }[] {
  return GROUP_ORDER.map((key) => ({
    key,
    title: GROUP_TITLE[key],
    items: items.filter((i) => i.group === key),
  })).filter((g) => g.items.length > 0);
}

/** Held mail the person may ask for: all but the one sent to an address they replaced. */
export const canRelease = (m: { state: string; heldReason: string | null }): boolean =>
  m.state === 'held' && m.heldReason !== null && m.heldReason !== 'old_address';
