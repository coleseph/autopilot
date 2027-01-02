/**
 * Which address a form gets (T-1014, docs/design/T-1013.md section 4.2). The one place that decides;
 * pure, and it returns a kind, never an address.
 */
import { MANUAL_ONLY_ATS } from '../policy/lane.js';

/** What the person chose for employers' replies; null is their plain address. */
export type ReplyAddressChoice = 'application' | 'forwarding' | null;

export type ApplicationEmail =
  /** The account's own address. We see no reply to it. */
  | 'plain'
  /** Our address for this person (way 1). */
  | 'application'
  /** The account's address with a tag, which the person's own mail rule sends on (way 2). */
  | 'jobs';

export function applicationEmail(input: {
  readonly ats: string;
  readonly choice: ReplyAddressChoice;
  /** The person has a current application address that accepts mail. */
  readonly hasApplicationAddress: boolean;
  /** This employer's form refused such an address before and took the plain one. */
  readonly refusedHere: Readonly<Record<'application' | 'forwarding', boolean>>;
}): ApplicationEmail {
  // These systems make an account with the address, and its sign-in mail must reach the person at
  // once. They are the systems that always ask for an account; no other form with a sign-in is filled.
  if (MANUAL_ONLY_ATS.has(input.ats)) return 'plain';
  if (input.choice !== null && input.refusedHere[input.choice]) return 'plain';
  if (input.choice === 'application') return input.hasApplicationAddress ? 'application' : 'plain';
  return input.choice === 'forwarding' ? 'jobs' : 'plain';
}
