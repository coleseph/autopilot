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
  forwardSeen,
  inboundMessageIdOf,
  markTestSeen,
  openSetupFor,
  storeSetupCode,
  setMailCopy,
  findMailRecipient,
  insertInboundMessage,
  isEmployerDomain,
  mailCounts,
  userTimeZone,
  type DataAccess,
  type InboundPlace,
  type InboundSource,
  type MailCounts,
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
import { mayHaveCopy, readableCopyOf, type CopyMaker } from './copy.js';
import { GMAIL_CONFIRMATION_SENDER, readGmailConfirmation } from './confirmation.js';
import { testMarkHash, testMarkOf } from './setup-test.js';
import { verifyTrip } from './forward/message.js';
import { judge, namedAddresses } from './gate.js';
import type { RawMail } from './raw-mail.js';
import { screenedModel, type Screen } from './screened-model.js';

interface JobMailStore {
  /** The message, or null when it is gone. */
  read(objectKey: string): Promise<Uint8Array | null>;
  delete(objectKey: string): Promise<void>;
}

/** What the hourly clean-up needs besides. */
export interface JobMailShelf extends JobMailStore {
  /** Every object under a prefix, a page at a time. */
  list(prefix: string): AsyncIterable<readonly StoredMail[]>;
  /** Writes the object anew, so that the backstop of the bucket starts again. Nothing when it is gone. */
  renew(objectKey: string): Promise<void>;
}

export interface StoredMail {
  readonly key: string;
  readonly writtenAt: Date;
  readonly bytes: number;
}

export interface JobMailSorterDeps {
  readonly data: DataAccess;
  readonly store: JobMailStore;
  /** Reads hostile bytes in a child process of its own; null when it failed or took too long. */
  readonly parse: (bytes: Uint8Array) => Promise<RawMail | null>;
  /** The key behind the address hashes. */
  readonly key: Uint8Array;
  /**
   * The key behind the hashes of a message and of a sender (Security, T-1017). A secret of its own that only
   * the sorter reads, so that it can be replaced; the address key never can.
   */
  readonly messageKey: Uint8Array;
  /** T-1016 section 7: the key behind the mark on a forward of ours. Without it no mark is looked at. */
  readonly tripKey?: Uint8Array;
  /** T-1017: seals Gmail's confirmation code under the key of its own. Without it the code is dropped, never kept. */
  readonly setupSealer?: {
    seal(
      userId: string,
      setupId: string,
      code: string,
    ): Promise<{ readonly enc: Uint8Array; readonly wrapped: Uint8Array }>;
  };
  readonly domain: string;
  /** The classifier's model for one user; null means rules only. */
  readonly model: ((userId: string) => EmailModel) | null;
  /** The S3 screen every excerpt passes before a model may see it. */
  readonly screen: Screen;
  /** Makes the 7-day readable copy of way 1 mail (T-1015); absent while the switch is off. */
  readonly copies?: CopyMaker;
  readonly logger?: Logger;
}

/**
 * What one person's application addresses take before mail is held (T-1013 section 7): 200 messages a
 * day, 20 an hour from one sender. A sign-in code is counted apart, so that other mail never delays
 * it; from a sender we do not know only five an hour pass, because anyone can write what looks like one.
 */
const JOB_MAIL_LIMITS = { day: 200, sender: 20, unknownCodes: 5 } as const;

/** What became of the message for one address. */
export type SortResult =
  | 'sorted'
  | 'waiting'
  | 'held'
  | 'copy'
  | 'refused'
  | 'gone'
  /** Gmail's confirmation of a forwarding address: consumed, kept only sealed in an open set-up (T-1017). */
  | 'setup';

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
  return createHmac('sha256', deps.messageKey)
    .update(JSON.stringify(['job-mail:v1:message', s.to.userId, ...parts]))
    .digest('hex');
}

/**
 * For the limit of one sender: the person, the whole address, codes apart. Whether SES vouches for the
 * sender is part of it, or a stranger could use up an employer's share under their name.
 */
function senderKey(deps: JobMailSorterDeps, s: Seen, vouched: boolean, code: boolean): string {
  const sender = s.mail?.from?.address.toLowerCase() ?? '';
  return createHmac('sha256', deps.messageKey)
    .update(JSON.stringify(['job-mail:v1:sender', s.to.userId, vouched, code, sender]))
    .digest('hex');
}

/**
 * Way 1: may it go on at once? (T-1013 sections 3.5 and 7). A hiring system's mail and an employer's
 * always may; over the limit of one sender it goes an hour later.
 */
function placeOf(
  s: Seen,
  cls: EmailClassification,
  employer: boolean,
  counts: MailCounts,
): InboundPlace {
  const objectKey = s.a.receipt.action.objectKey;
  if (s.a.receipt.virusVerdict.status === 'FAIL')
    return { state: 'held', reason: 'virus', objectKey };
  if (cls.trustedAts || employer)
    return { state: 'waiting', objectKey, later: counts.sender >= JOB_MAIL_LIMITS.sender };
  if (s.a.receipt.spamVerdict.status === 'FAIL')
    return { state: 'held', reason: 'spam', objectKey };
  if (s.to.replaced) return { state: 'held', reason: 'old_address', objectKey };
  const code = cls.category === 'verification_code';
  if (counts.sender >= (code ? JOB_MAIL_LIMITS.unknownCodes : JOB_MAIL_LIMITS.sender))
    return { state: 'held', reason: 'one_sender', objectKey };
  if (counts.day >= JOB_MAIL_LIMITS.day) return { state: 'held', reason: 'too_many', objectKey };
  return { state: 'waiting', objectKey, later: false };
}

/**
 * May it move an application? In way 1 only when it was written to this address: anyone can take a
 * signed rejection of their own and send it on unchanged to somebody else, and the signature holds.
 */
function mayMove(s: Seen): boolean {
  if (s.to.way === 'forwarding') return true;
  return namedAddresses(gateMailOf(s.a))?.some((n) => n.toLowerCase() === s.address) ?? false;
}

async function classify(deps: JobMailSorterDeps, s: Seen, domain: string | null, ask: boolean) {
  if (s.mail === null) return { ...UNREAD, senderDomain: domain };
  const model = ask ? (deps.model?.(s.to.userId) ?? null) : null;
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

const overLimit = (counts: MailCounts): boolean =>
  counts.day >= JOB_MAIL_LIMITS.day || counts.sender >= JOB_MAIL_LIMITS.sender;

/** What the database knows before the message is sorted. */
function knownBefore(
  deps: JobMailSorterDeps,
  s: Seen,
  m: { source: InboundSource; key: string; domain: string | null; authenticated: boolean },
) {
  const { userId } = s.to;
  return asUser(deps, userId, 'job mail before', async (tx) => ({
    copy: await earlierCopy(tx, userId, m.source, m.key),
    zone: await userTimeZone(tx, userId),
    employer:
      m.authenticated && m.domain !== null && (await isEmployerDomain(tx, userId, m.domain)),
    counts: await mailCounts(tx, userId, senderKey(deps, s, m.authenticated, false), false),
  }));
}

/**
 * The readable copy (T-1015). It never delays or stops the sorting or the forwarding: whatever goes wrong
 * here leaves the message without a copy, and the object it wrote, if any, is removed.
 */
async function attachCopy(
  deps: JobMailSorterDeps,
  s: Seen,
  eventId: string,
  place: InboundPlace,
  category: string,
  clean: boolean,
): Promise<void> {
  const maker = deps.copies;
  if (maker === undefined) return;
  const { userId } = s.to;
  let object: string | null = null;
  try {
    const reason = place.state === 'held' ? place.reason : null;
    if (
      s.mail === null ||
      !mayHaveCopy({
        way: s.to.way,
        clean,
        state: place.state,
        heldReason: reason,
        category,
        mail: s.mail,
      })
    )
      return;
    const messageId = await asUser(deps, userId, 'job mail copy id', (tx) =>
      inboundMessageIdOf(tx, userId, eventId),
    );
    if (messageId === null) return;
    const made = await maker.make({ userId, messageId, copy: readableCopyOf(s.mail) });
    object = made.object;
    const kept = await asUser(deps, userId, 'job mail copy', (tx) =>
      setMailCopy(tx, userId, messageId, made),
    );
    if (kept) object = null;
  } catch {
    // Counted and not told: no text, no sender and no id goes into a log.
    deps.logger?.warn('job mail copy failed', { outcome: 'no_copy' });
  } finally {
    if (object !== null) await maker?.discard(object).catch(() => undefined);
  }
}

/** A copy of something we sent to this person: its mark is ours, and the row says it went out (section 7). */
async function isOurForward(deps: JobMailSorterDeps, s: Seen): Promise<boolean> {
  if (deps.tripKey === undefined) return false;
  const id = verifyTrip(deps.tripKey, s.mail?.trip);
  if (id === null) return false;
  return asUser(deps, s.to.userId, 'job mail our forward', (tx) =>
    forwardSeen(tx, id, s.to.userId),
  );
}

/**
 * Gmail's confirmation of a forwarding address (T-1013 section 8, ADR-0043): never sorted, never shown to a
 * model, never logged. Whatever happens, it is consumed here. Only when every condition holds is the code
 * sealed into the open set-up of this address, once; otherwise it is dropped.
 */
async function isGmailConfirmation(deps: JobMailSorterDeps, s: Seen): Promise<boolean> {
  if (s.mail?.from?.address.toLowerCase() !== GMAIL_CONFIRMATION_SENDER) return false;
  // On the application way too (Security, F7b): mail from this sender is consumed before anything reads it,
  // or one in another language could reach the model. Only the forwarding way may keep a code.
  if (s.to.way !== 'forwarding') return true;
  const { userId, addressId, mailboxHash } = s.to;
  const sealer = deps.setupSealer;
  // Our rule says DKIM and the reader asks DMARC; both must pass (F7a).
  const dmarcPass =
    s.a.receipt.dmarcVerdict.status === 'PASS' && s.a.receipt.dkimVerdict?.status === 'PASS';
  if (sealer === undefined || !dmarcPass || mailboxHash === null) return true;
  const read = readGmailConfirmation({
    mail: s.mail,
    dmarcPass,
    isAccount: (mailbox) => jobMailHash(deps.key, 'mailbox', mailbox) === mailboxHash,
  });
  if (read === null) return true;
  const setup = await asUser(deps, userId, 'job mail setup', (tx) =>
    openSetupFor(tx, userId, addressId),
  );
  if (setup === null) return true;
  const sealed = await sealer.seal(userId, setup.id, read.code);
  await asUser(deps, userId, 'job mail setup code', (tx) => storeSetupCode(tx, setup.id, sealed));
  return true;
}

/**
 * The test message of a set-up (T-1017 AC 3): our own notice, sent to the person's +jobs address, came back
 * through their rule. Its subject carries a one-time mark that only a hash of is kept. It proves the rule
 * works; nothing else is read or kept, and it is not sorted. Anything that does not match is ordinary mail.
 */
async function isSetupTest(deps: JobMailSorterDeps, s: Seen): Promise<boolean> {
  if (s.to.way !== 'forwarding' || s.a.receipt.dmarcVerdict.status !== 'PASS') return false;
  const mark = testMarkOf(s.mail?.subject ?? '');
  if (mark === null) return false;
  const { userId } = s.to;
  return asUser(deps, userId, 'job mail setup test', (tx) =>
    markTestSeen(tx, userId, testMarkHash(mark)),
  );
}

async function sortFor(deps: JobMailSorterDeps, s: Seen): Promise<SortResult> {
  const { userId, addressId, way } = s.to;
  if (await isGmailConfirmation(deps, s)) return 'setup';
  if (await isSetupTest(deps, s)) return 'setup';
  // Our own forward, come back: the person has it already.
  if (await isOurForward(deps, s)) return 'copy';
  const source: InboundSource = way === 'application' ? 'address' : 'forwarded';
  const objectKey = s.a.receipt.action.objectKey;
  const domain = s.mail === null ? null : senderDomainOf(fromLine(s.mail));
  const authenticated = authenticationResults(s.a, domain).length > 0;
  const key = messageKey(deps, s, authenticated ? domain : null);
  const known = await knownBefore(deps, s, { source, key, domain, authenticated });
  // The queue may bring the same message twice. A way 1 object that a row points at stays.
  if (known.copy !== null) return known.copy.objectKey === objectKey ? 'waiting' : 'copy';

  const { spamVerdict, virusVerdict } = s.a.receipt;
  const hiringSystem = authenticated && domain !== null && isAtsDomain(domain);
  const clean = virusVerdict.status !== 'FAIL' && (spamVerdict.status !== 'FAIL' || hiringSystem);
  // Mail that SES warns about, and a flood from strangers, are read by the fixed rules alone.
  const flood = !hiringSystem && !known.employer && overLimit(known.counts);
  const cls = await classify(deps, s, domain, clean && !flood);
  const receivedAt = new Date(s.a.receipt.timestamp);
  const moves = clean && s.mail !== null && mayMove(s);
  const interview =
    moves && cls.category === 'interview_scheduling'
      ? interviewFacts(s.mail.text, cls.authenticated, receivedAt, known.zone)
      : null;
  const invitation = moves ? invitationOf(deps, s, cls) : null;
  const sender = senderKey(deps, s, authenticated, cls.category === 'verification_code');
  const made: { eventId: string | null; place: InboundPlace | null } = {
    eventId: null,
    place: null,
  };
  const result = await asUser(deps, userId, 'job mail record', async (tx) => {
    const place: InboundPlace =
      way === 'forwarding'
        ? { state: 'sorted' }
        : placeOf(s, cls, known.employer, await mailCounts(tx, userId, sender, true));
    const eventId = await insertInboundMessage(tx, {
      userId,
      addressId,
      source,
      messageKey: key,
      senderDomain: domain,
      senderKey: way === 'application' ? sender : null,
      category: cls.category,
      confidence: cls.confidence,
      method: cls.method === 'none' ? null : cls.method,
      receivedAt,
      place,
      flags: {
        senderVerified: cls.authenticated && cls.trustedAts,
        markedSpam: spamVerdict.status === 'FAIL',
        form: virusVerdict.status === 'PASS' ? 'whole' : 'text',
      },
    });
    if (eventId === null) {
      // Another worker recorded it a moment ago, perhaps from this very object.
      const other = await earlierCopy(tx, userId, source, key);
      return other?.objectKey === objectKey ? 'waiting' : 'copy';
    }
    made.eventId = eventId;
    made.place = place;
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
  if (made.eventId !== null && made.place !== null)
    await attachCopy(deps, s, made.eventId, made.place, cls.category, clean);
  return result;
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
