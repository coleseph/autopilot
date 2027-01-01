/**
 * The one call that sends (T-1016 section 4, step 3): SES v2 raw, with the configuration set of
 * `fwd.`, its tenant, and the two tags that come back in every event. The recipient stands only in
 * `Destination` and in the `To` header of the message. What SES says is mapped to four words; the
 * text of an error is never kept, because it may hold the address.
 */
import { SendEmailCommand } from '@aws-sdk/client-sesv2';
import { SesError, type SendFailure } from '@autopilot/inbox';

export interface SesLike {
  send(command: SendEmailCommand, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

export interface SesSendOptions {
  readonly client: SesLike;
  /** `replies@fwd.<mail domain>`. */
  readonly from: string;
  readonly configurationSet: string;
  readonly tenant?: string;
}

const THROTTLED = new Set([
  'TooManyRequestsException',
  'LimitExceededException',
  'ThrottlingException',
]);
const PAUSED = new Set([
  'SendingPausedException',
  'AccountSuspendedException',
  'MailFromDomainNotVerifiedException',
  'NotFoundException',
]);
const REFUSED = new Set(['MessageRejected', 'BadRequestException']);

const nameOf = (e: unknown): string =>
  typeof e === 'object' && e !== null && 'name' in e ? String(e.name) : '';

/** Throttling, a paused account and a timeout of ours are not failed tries of the message. */
export function mapSesError(error: unknown): SesError {
  const name = nameOf(error);
  const failure: SendFailure = REFUSED.has(name)
    ? 'refused'
    : THROTTLED.has(name)
      ? 'throttled'
      : PAUSED.has(name)
        ? 'paused'
        : 'timeout';
  return new SesError(failure, REFUSED.has(name) ? name : undefined);
}

/** SES says `MessageRejected` for a refused form as well as for a refused address: the text tells which. */
const FORM_WORDS = /content|attachment|too large|size|virus/iu;

export function createSesSend(o: SesSendOptions) {
  return async (
    bytes: Uint8Array,
    to: string,
    tags: { forward: string; try: number },
    signal?: AbortSignal,
  ): Promise<void> => {
    try {
      await o.client.send(
        new SendEmailCommand({
          FromEmailAddress: o.from,
          Destination: { ToAddresses: [to] },
          Content: { Raw: { Data: bytes } },
          ConfigurationSetName: o.configurationSet,
          ...(o.tenant === undefined ? {} : { TenantName: o.tenant }),
          EmailTags: [
            { Name: 'forward', Value: tags.forward },
            { Name: 'try', Value: String(tags.try) },
          ],
        }),
        signal === undefined ? {} : { abortSignal: signal },
      );
    } catch (error) {
      const mapped = mapSesError(error);
      const text = error instanceof Error ? error.message : '';
      if (mapped.failure === 'refused' && FORM_WORDS.test(text))
        throw new SesError('refused', 'MessageTooLarge');
      throw mapped;
    }
  };
}
