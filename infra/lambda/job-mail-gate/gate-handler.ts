/**
 * The gate as SES calls it (T-1013 section 3.1): one event in, one disposition out. SES waits for the
 * answer before it runs the next action of the rule, which stores the message.
 *
 * It holds the rules together and nothing else: judging is `@autopilot/inbox/job-mail`, the database
 * and the clock come in from outside. It never throws, because what SES does with a failed function
 * is not documented, and it writes counts and enums to its log, never a header or an address.
 */
import {
  bounceLimitKey,
  bounceWanted,
  jobMailHash,
  judge,
  judgeWithoutRecord,
  wayOfAddress,
  type AddressRecord,
  type BounceRequest,
  type GateMail,
  type Verdict,
  type Way,
} from '@autopilot/inbox/job-mail';
import { z } from 'zod';

/** What SES sends (Record version 1.0); everything else in the event is ignored. */
const SesEvent = z.object({
  Records: z
    .array(
      z.object({
        ses: z.object({
          mail: z.object({
            messageId: z.string().max(200).optional(),
            source: z.string().max(1000).default(''),
            headersTruncated: z.boolean(),
            headers: z.array(z.object({ name: z.string(), value: z.string() })).max(2000),
          }),
          receipt: z.object({
            recipients: z.array(z.string().max(1000)).min(1).max(500),
            spfVerdict: z.object({ status: z.string() }),
            dmarcVerdict: z.object({ status: z.string() }).optional(),
          }),
        }),
      }),
    )
    .length(1),
});

type Disposition = { readonly disposition: 'CONTINUE' | 'STOP_RULE' };

interface GateStore {
  /** `app_mail_gate`: what we know of an address, or null. */
  find(addressHash: string): Promise<AddressRecord | null>;
  /** `app_mail_gate_drop`: adds one to the count of a forwarding address. */
  countDrop(addressHash: string, ownMailbox: boolean): Promise<void>;
}

export interface GateDeps {
  readonly domain: string;
  readonly key: () => Promise<Uint8Array>;
  readonly store: GateStore;
  /** Mailbox providers whose drops may pause an address: `PROVEN_FORWARDERS`. */
  readonly proven: ReadonlySet<string>;
  readonly log: (line: Record<string, unknown>) => void;
  /** For the whole event, all recipients together. SES waits for it. */
  readonly budgetMs: number;
  /**
   * The same for the first message of an instance, which may still be reading the key and logging in:
   * a forwarded copy that runs out of time is dropped (Security, on #995). Only the first, or a
   * database that is away would hold every instance for this long.
   */
  readonly firstBudgetMs: number;
  /**
   * T-1016 section 8: asks for one bounce to a closed address (a small message on a queue). Without it, none is
   * asked. A slow or failed call never changes the verdict; it gets `bounceMs` at most.
   */
  readonly bounce?: (request: BounceRequest) => Promise<void>;
  readonly bounceMs?: number;
}

/** Addresses judged for one message; mail with more of ours than this is not a reply to anyone. */
const MAX_RECIPIENTS = 20;

class OutOfTime extends Error {}

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new OutOfTime());
    }, ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
    // The loser may still fail later; that must not become an unhandled rejection with its text.
    work.catch(() => undefined);
  }
}

/** Finds an address of the application way in an event that did not parse. */
const namesApplicationAddress = (event: unknown, domain: string): boolean => {
  const found = z
    .object({
      Records: z.array(
        z.object({ ses: z.object({ receipt: z.object({ recipients: z.array(z.string()) }) }) }),
      ),
    })
    .safeParse(event);
  // An event we cannot read at all is let through: ours may be the only copy.
  if (!found.success) return true;
  return found.data.Records.flatMap((r) => r.ses.receipt.recipients).some(
    (a) => wayOfAddress(a, domain) === 'application',
  );
};

const hostOf = (address: string): string => address.trim().toLowerCase().split('@').at(-1) ?? '';

export function createGate(deps: GateDeps): (event: unknown) => Promise<Disposition> {
  const { domain, store } = deps;
  let first = true;

  const judgeOne = async (mail: GateMail, address: string, way: Way): Promise<Verdict> => {
    const key = await deps.key();
    const hash = jobMailHash(key, 'address', address);
    const verdict = judge(mail, way, await store.find(hash), key);
    // The count decides nothing about this message, so a failure to count is not a failure.
    if (verdict.drop !== undefined)
      await store
        .countDrop(hash, verdict.drop.ownMailbox && deps.proven.has(hostOf(mail.envelopeFrom)))
        .catch(() => undefined);
    return verdict;
  };

  const report = (way: Way | 'none', verdict: Verdict | 'event_unreadable'): void => {
    const reason = verdict === 'event_unreadable' ? verdict : verdict.reason;
    deps.log({ gate: 'job_mail', way, reason });
  };

  /** One bounce at most for a message, and only for plain mail; whatever goes wrong changes nothing. */
  const askForBounce = async (
    mail: GateMail,
    ses: {
      mail: { messageId?: string | undefined };
      receipt: { dmarcVerdict?: { status: string } | undefined };
    },
    address: string,
  ): Promise<void> => {
    const sesId = ses.mail.messageId;
    if (deps.bounce === undefined || sesId === undefined) return;
    if (!bounceWanted(mail, ses.receipt.dmarcVerdict?.status === 'PASS')) return;
    try {
      const key = await deps.key();
      await within(
        deps.bounceMs ?? 300,
        deps.bounce({
          sesId,
          to: address.trim().toLowerCase(),
          senderHash: jobMailHash(key, 'bounce_sender', bounceLimitKey(address, mail.envelopeFrom)),
        }),
      );
      deps.log({ gate: 'job_mail', reason: 'bounce_asked' });
    } catch {
      deps.log({ gate: 'job_mail', reason: 'bounce_failed' });
    }
  };

  return async (event) => {
    const parsed = SesEvent.safeParse(event);
    if (!parsed.success) {
      report('none', 'event_unreadable');
      return namesApplicationAddress(event, domain)
        ? { disposition: 'CONTINUE' }
        : { disposition: 'STOP_RULE' };
    }
    const [record] = parsed.data.Records;
    if (record === undefined) return { disposition: 'CONTINUE' };
    const { mail: m, receipt } = record.ses;
    const mail: GateMail = {
      envelopeFrom: m.source,
      headers: m.headers,
      headersTruncated: m.headersTruncated,
      spfPass: receipt.spfVerdict.status === 'PASS',
    };
    const until = Date.now() + (first ? deps.firstBudgetMs : deps.budgetMs);
    first = false;
    let pass = false;
    let asked = false;
    for (const address of receipt.recipients.slice(0, MAX_RECIPIENTS)) {
      const way = wayOfAddress(address, domain);
      if (way === null) continue;
      let verdict: Verdict;
      try {
        verdict = await within(Math.max(until - Date.now(), 1), judgeOne(mail, address, way));
      } catch {
        verdict = judgeWithoutRecord(way);
      }
      report(way, verdict);
      pass ||= verdict.pass;
      if (verdict.reason === 'closed' && !asked) {
        asked = true;
        await askForBounce(mail, record.ses, address);
      }
    }
    return { disposition: pass ? 'CONTINUE' : 'STOP_RULE' };
  };
}
