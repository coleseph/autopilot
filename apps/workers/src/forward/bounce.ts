/**
 * One bounce for a closed address (T-1016 section 8). The gate asked for it; this takes the asks one at a time
 * and answers with SES's `SendBounce` from `mailer-daemon@fwd.<mail domain>`. The words name no person and no
 * application. SES takes the call only for 24 hours after the message came, and an ask is due for 12; a refusal
 * for an old or unknown message ends the ask, and throttling leaves it for the next try. No sender address is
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
  readonly now?: () => Date;
  readonly log: { warn(msg: string, f?: Record<string, unknown>): void };
}

const nameOf = (e: unknown): string =>
  typeof e === 'object' && e !== null && 'name' in e ? String(e.name) : '';

/** What SES says for a message it will never take a bounce for. */
const NEVER = new Set([
  'MessageRejected',
  'InvalidParameter',
  'InvalidParameterValue',
  'BadRequest',
]);

/** Takes at most `max` asks. Returns how many were taken (answered or ended). */
export async function sendBounces(deps: BounceDeps, max = 5): Promise<number> {
  let taken = 0;
  for (let i = 0; i < max; i += 1) {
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
      ended = NEVER.has(nameOf(error));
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
