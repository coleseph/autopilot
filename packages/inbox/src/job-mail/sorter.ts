/**
 * Sorts one message that came to an address of ours (T-1014 part 3, docs/design/T-1013.md section 3.3).
 *
 * The text lives in the memory of this process for the length of one message. What is stored is a
 * category, the sender's domain and the time. Logs carry counts and enums only: no address, sender,
 * subject or link. Nothing is ever sent from here.
 *
 * Way 2 (a copy, the person has the original) ends with the object deleted. In way 1 ours is the only
 * copy: it is recorded as waiting or held, and only the forwarder (T-1016) may delete it.
 */
import { createHmac } from 'node:crypto';
import {
  earlierCopy,
  findMailRecipient,
  insertInboundMessage,
  isEmployerDomain,
  userTimeZone,
  type DataAccess,
  type InboundPlace,
  type InboundSource,
  type MailRecipient,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, withSystemTrace, type Logger } from '@autopilot/observability';
import {
  classifyMessage,
  type EmailClassification,
  type EmailModel,
} from '../classifier/classify.js';
import { isAtsDomain, senderDomainOf } from '../classifier/domains.js';
import { recordConsequences } from '../outcomes/record.js';
import { interviewFacts } from '../scheduling/facts.js';
import { parseInvitation } from '../scheduling/ics.js';
import { canonicalMailbox, jobMailHash, wayOfAddress } from './address.js';
import {
  Announcement,
  authenticationResults,
  gateMailOf,
  SES_AUTHSERV_ID,
} from './announcement.js';
import { judge, namedAddresses } from './gate.js';
import type { RawMail } from './raw-mail.js';
import { screenedModel, type Screen } from './screened-model.js';

export interface JobMailStore {
  /** The message, or null when it is gone. */
  read(objectKey: string): Promise<Uint8Array | null>;
  delete(objectKey: string): Promise<void>;
}

export interface JobMailSorterDeps {
  readonly data: DataAccess;
  readonly store: JobMailStore;
  /** Reads hostile bytes in a child process of its own; null when it failed or took too long. */
  readonly parse: (bytes: Uint8Array) => Promise<RawMail | null>;
  /** The key behind the address hashes. */
  readonly key: Uint8Array;
  readonly domain: string;
  /** The classifier's model for one user; null means rules only. */
  readonly model: ((userId: string) => EmailModel) | null;
  /** The S3 screen every excerpt passes before a model may see it. */
  readonly screen: Screen;
  readonly logger?: Logger;
}

/** What became of the message for one address. */
export type SortResult = 'sorted' | 'waiting' | 'held' | 'copy' | 'refused' | 'gone';

interface Seen {
  readonly a: Announcement;
  readonly address: string;
  readonly to: MailRecipient;
  readonly mail: RawMail | null;
}

const UNREAD: EmailClassification = {
  category: 'other',
  confidence: 0,
  method: 'none',
  ruleId: null,
  action: 'none',
  senderDomain: null,
  authenticated: false,
  trustedAts: false,
  signals: [],
};

/** The sender as the classifier reads it. The name can hold no bracket (mail-decode.ts). */
const fromLine = (mail: RawMail): string =>
  mail.from === null ? 'unknown' : `"${mail.from.name}" <${mail.from.address}>`;

const asUser = <T>(
  deps: JobMailSorterDeps,
  userId: string,
  reason: string,
  fn: (tx: Tx) => Promise<T>,
) => deps.data.withSystemTx({ scope: 'job_mail', userId, reason, trace: currentOrigin() }, fn);

/** Whose addresses the message came to, with the gate's checks once more. */
async function recipients(deps: JobMailSorterDeps, a: Announcement) {
  const found: { address: string; to: MailRecipient }[] = [];
  const mail = gateMailOf(a);
  for (const address of new Set(a.receipt.recipients.map((r) => r.trim().toLowerCase()))) {
    const way = wayOfAddress(address, deps.domain);
    if (way === null) continue;
    const to = await deps.data.withSystemTxIfAny(
      { scope: 'job_mail_lookup', reason: 'whose address', trace: currentOrigin() },
      (tx) => findMailRecipient(tx, jobMailHash(deps.key, 'address', address)),
      (row) => (row === null ? 0 : 1),
    );
    if (to !== null && judge(mail, way, to, deps.key).pass) found.push({ address, to });
  }
  return found;
}

/**
 * The same for every copy of one message. The authenticated sender's domain is part of it, or a
 * stranger could send an id first and the real message would count as a copy. Without one, only
 * SES's own id is a proof that we have had it.
 */
function messageKey(deps: JobMailSorterDeps, s: Seen, authenticated: string | null): string {
  const id = s.mail?.messageId ?? null;
  const parts =
    authenticated === null || id === null
      ? ['ses', s.a.mail.messageId]
      : ['mail', authenticated, id];
  return createHmac('sha256', deps.key)
    .update(JSON.stringify(['job-mail:v1:message', s.to.userId, ...parts]))
    .digest('hex');
}

/** Way 1: may it go on at once? (T-1013 section 3.5). A hiring system's mail and an employer's always may. */
function placeOf(s: Seen, cls: EmailClassification, employer: boolean): InboundPlace {
  if (s.to.way === 'forwarding') return { state: 'sorted' };
  const objectKey = s.a.receipt.action.objectKey;
  if (s.a.receipt.virusVerdict.status === 'FAIL')
    return { state: 'held', reason: 'virus', objectKey };
  if (cls.trustedAts || employer) return { state: 'waiting', objectKey };
  if (s.a.receipt.spamVerdict.status === 'FAIL')
    return { state: 'held', reason: 'spam', objectKey };
  if (s.to.replaced) return { state: 'held', reason: 'old_address', objectKey };
  return { state: 'waiting', objectKey };
}

/**
 * May it move an application? In way 1 only when it was written to this address: anyone can take a
 * signed rejection of their own and send it on unchanged to somebody else, and the signature holds.
 */
function mayMove(s: Seen): boolean {
  if (s.to.way === 'forwarding') return true;
  return namedAddresses(gateMailOf(s.a))?.some((n) => n.toLowerCase() === s.address) ?? false;
}

async function classify(deps: JobMailSorterDeps, s: Seen, domain: string | null, clean: boolean) {
  if (s.mail === null) return { ...UNREAD, senderDomain: domain };
  // Mail that SES warns about is read by the fixed rules alone, unless a hiring system sent it.
  const model = clean ? (deps.model?.(s.to.userId) ?? null) : null;
  return classifyMessage(
    {
      from: fromLine(s.mail),
      subject: s.mail.subject,
      text: s.mail.text,
      authenticationResults: authenticationResults(s.a, domain),
    },
    {
      model: model === null ? null : screenedModel(model, deps.screen),
      authservId: SES_AUTHSERV_ID,
    },
  );
}

/** An invitation says who else is invited; the person and the address it came to are not interviewers. */
function invitationOf(deps: JobMailSorterDeps, s: Seen, cls: EmailClassification) {
  if (s.mail?.calendar == null || cls.category === 'verification_code') return null;
  const own = (namedAddresses(gateMailOf(s.a)) ?? []).filter((n) =>
    s.to.jobsHashes.includes(jobMailHash(deps.key, 'mailbox', n)),
  );
  return parseInvitation(s.mail.calendar, {
    selfEmails: [s.address, ...own, ...own.map(canonicalMailbox)],
    trustLinks: cls.authenticated,
  });
}

async function sortFor(deps: JobMailSorterDeps, s: Seen): Promise<SortResult> {
  const { userId, addressId, way } = s.to;
  const source: InboundSource = way === 'application' ? 'address' : 'forwarded';
  const objectKey = s.a.receipt.action.objectKey;
  const domain = s.mail === null ? null : senderDomainOf(fromLine(s.mail));
  const authenticated = authenticationResults(s.a, domain).length > 0;
  const key = messageKey(deps, s, authenticated ? domain : null);
  const known = await asUser(deps, userId, 'job mail before', async (tx) => ({
    copy: await earlierCopy(tx, userId, source, key),
    zone: await userTimeZone(tx, userId),
    employer: authenticated && domain !== null && (await isEmployerDomain(tx, userId, domain)),
  }));
  // The queue may bring the same message twice. A way 1 object that a row points at stays.
  if (known.copy !== null) return known.copy.objectKey === objectKey ? 'waiting' : 'copy';

  const { spamVerdict, virusVerdict } = s.a.receipt;
  const hiringSystem = authenticated && domain !== null && isAtsDomain(domain);
  const clean = virusVerdict.status !== 'FAIL' && (spamVerdict.status !== 'FAIL' || hiringSystem);
  const cls = await classify(deps, s, domain, clean);
  const receivedAt = new Date(s.a.receipt.timestamp);
  const place = placeOf(s, cls, known.employer);
  const moves = clean && s.mail !== null && mayMove(s);
  const interview =
    moves && cls.category === 'interview_scheduling'
      ? interviewFacts(s.mail.text, cls.authenticated, receivedAt, known.zone)
      : null;
  const invitation = moves ? invitationOf(deps, s, cls) : null;
  return asUser(deps, userId, 'job mail record', async (tx) => {
    const eventId = await insertInboundMessage(tx, {
      userId,
      addressId,
      source,
      messageKey: key,
      senderDomain: domain,
      category: cls.category,
      confidence: cls.confidence,
      method: cls.method === 'none' ? null : cls.method,
      receivedAt,
      place,
    });
    if (eventId === null) {
      // Another worker recorded it a moment ago, perhaps from this very object.
      const other = await earlierCopy(tx, userId, source, key);
      return other?.objectKey === objectKey ? 'waiting' : 'copy';
    }
    if (moves)
      await recordConsequences(tx, {
        userId,
        eventId,
        cls,
        headers: { fromName: s.mail.from?.name ?? '', subject: s.mail.subject },
        interview,
        words: s.mail,
        invitation,
        live: true,
        trace: currentOrigin(),
      });
    return place.state;
  });
}

async function sort(deps: JobMailSorterDeps, a: Announcement): Promise<SortResult[]> {
  const objectKey = a.receipt.action.objectKey;
  const to = await recipients(deps, a);
  const results: SortResult[] = [];
  if (to.length === 0) results.push('refused');
  else {
    const bytes = await deps.store.read(objectKey);
    if (bytes === null) results.push('gone');
    else {
      // A message with a virus is not even parsed.
      const mail = a.receipt.virusVerdict.status === 'FAIL' ? null : await deps.parse(bytes);
      for (const r of to) results.push(await sortFor(deps, { a, ...r, mail }));
    }
  }
  // Only what a row still points at stays. In way 1 that is every message we did not have before.
  if (!results.some((r) => r === 'waiting' || r === 'held' || r === 'gone'))
    await deps.store.delete(objectKey);
  deps.logger?.info('job mail sorted', { outcome: results.join(','), count: results.length });
  return results;
}

export function createJobMailSorter(deps: JobMailSorterDeps) {
  return {
    /**
     * One announcement of the queue. Throws when something of ours is away, so that the queue brings it
     * again; running it twice changes nothing.
     */
    handle(announcement: unknown): Promise<SortResult[]> {
      return withSystemTrace('job_mail', () => sort(deps, Announcement.parse(announcement)));
    },
  };
}
