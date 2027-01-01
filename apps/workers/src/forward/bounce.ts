/**
 * One bounce for a closed address (T-1016 section 8). The gate asked for it; this takes the asks one at a time
 * and answers with SES's `SendBounce` from `mailer-daemon@fwd.<mail domain>`. The words name no person and no
 * application. SES takes the call only for 24 hours after the message came, and an ask is due for 12; only throttling
 * leaves an ask for the next try (anything else, a timeout too, may have sent one, so it ends). No sender address is
 * known here: SES has it, and SendBounce needs only its own id of the message.
 */
import { SendBounceCommand } from '@aws-sdk/client-ses';
import type { TraceOrigin } from '@autopilot/contracts';
import { bounceDone, nextBounce, type DataAccess } from '@autopilot/db';

export const BOUNCE_WORDS =
  'This address is no longer in use. Please use another way to reach the applicant.';

export interface BounceDeps {
  readonly data: Pick<DataAccess, 'withSystemTx'>;
  readonly client: { send(command: SendBounceCommand): Promise<unknown> };
  /** `mailer-daemon@fwd.<mail domain>`. */
  readonly from: string;
  /** The host that reports: `fwd.<mail domain>`. */
  readonly reportingMta: string;
  readonly trace: () => TraceOrigin;
  /** False when the kill switch is on or unreadable, and outside prod without the trial flag: nothing is sent. */
  readonly enabled: () => Promise<boolean>;
  readonly now?: () => Date;
  readonly log: { warn(msg: string, f?: Record<string, unknown>): void };
}

const nameOf = (e: unknown): string =>
  typeof e === 'object' && e !== null && 'name' in e ? String(e.name) : '';

/** The only failure that is tried again: SES took nothing. A timeout may have sent it, so it ends the ask. */
const THROTTLED = new Set(['Throttling', 'ThrottlingException', 'TooManyRequestsException']);

/** Takes at most `max` asks. Returns how many were taken (answered or ended). */
export async function sendBounces(deps: BounceDeps, max = 5): Promise<number> {
  let taken = 0;
  for (let i = 0; i < max; i += 1) {
    // Read before each one: a switch turned on mid-way stops the next.
    if (!(await deps.enabled().catch(() => false))) break;
    const ask = await deps.data.withSystemTx(
      { scope: 'mail_forward', reason: 'next bounce for a closed address', trace: deps.trace() },
      (tx) => nextBounce(tx),
    );
    if (ask === null) break;
    taken += 1;
    let ended = true;
    try {
      await deps.client.send(
        new SendBounceCommand({
          OriginalMessageId: ask.sesId,
          BounceSender: deps.from,
          Explanation: BOUNCE_WORDS,
          MessageDsn: {
            ReportingMta: deps.reportingMta,
            ArrivalDate: (deps.now ?? (() => new Date()))(),
          },
          BouncedRecipientInfoList: [{ Recipient: ask.to, BounceType: 'DoesNotExist' }],
        }),
      );
    } catch (error) {
      // Class only: an error may hold the address. Only a refusal that will not change ends the ask.
      ended = !THROTTLED.has(nameOf(error));
      deps.log.warn('bounce not sent', { outcome: ended ? 'refused' : 'retry' });
    }
    if (ended)
      await deps.data.withSystemTx(
        { scope: 'mail_forward', reason: 'bounce ended', trace: deps.trace() },
        (tx) => bounceDone(tx, ask.id),
      );
  }
  return taken;
}
