/**
 * Amazon SES v2 email sender (T-717 section 3). Text part only, so the body tripwire scans
 * everything that is sent. Headers carry only opaque values: the unsubscribe URL (a 43-character
 * token), the one-click marker and a hash of the idempotency key. The recipient address appears
 * only in `Destination.ToAddresses`, and no user id appears anywhere.
 */
import { createHash } from 'node:crypto';
import { SendEmailCommand } from '@aws-sdk/client-sesv2';
import { KINDS } from './kinds.js';
import { assertAppLink, assertHeaderSafe, UnsafeMessageError } from './safety.js';
import {
  PermanentSendError,
  SenderUnavailableError,
  type EmailMessage,
  type EmailSender,
} from './senders.js';
import { TOKEN_PATTERN } from './hash.js';

/** The slice of the SES v2 client this sender needs, so tests pass a fake. */
export interface SesClientLike {
  send(command: SendEmailCommand): Promise<unknown>;
}

export interface SesSenderOptions {
  readonly client: SesClientLike;
  /** A verified sender address (the IAM policy pins `ses:FromAddress` to it). */
  readonly from: string;
  readonly configurationSet: string;
  /** `https://app.example` with no trailing slash and no path. */
  readonly appOrigin: string;
  /** Metric hook: `notify.email.rejected` and friends. Never receives an address. */
  readonly onMetric?: (name: string) => void;
}

/** Refused for this message or recipient: retrying cannot help. */
const PERMANENT_CODES = new Set(['MessageRejected']);
/**
 * Refused because of our account or setup. Every message sent during the incident would be lost if
 * these kept their claim, so they release it and retry; the alarm tells a person.
 */
const SENDER_UNAVAILABLE_CODES = new Set([
  'SendingPausedException',
  'AccountSuspendedException',
  'MailFromDomainNotVerifiedException',
  'NotFoundException',
]);

const errorName = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';

/** The List-Unsubscribe target: the one-click POST route, which never acts on a GET. */
export function unsubscribeUrl(appOrigin: string, token: string, kind: string): string {
  return `${appOrigin}/u/${token}/one-click?k=${kind}`;
}

/** The opaque value of the message-id header: a hash of the outbox key, with no ids in it. */
export function messageHeaderValue(idempotencyKey: string): string {
  return createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 32);
}

/** An https origin (http only for localhost), nothing else: no path, query, fragment or login. */
function parseOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('appOrigin must be an https origin');
  }
  const local = url.protocol === 'http:' && url.hostname === 'localhost';
  if (
    (url.protocol !== 'https:' && !local) ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.username !== '' ||
    url.password !== ''
  )
    throw new Error('appOrigin must be an https origin');
  return url.origin;
}

export function createSesEmailSender(options: SesSenderOptions): EmailSender {
  const origin = parseOrigin(options.appOrigin);
  return {
    send: async (m: EmailMessage) => {
      if (m.unsubscribeToken === undefined || !TOKEN_PATTERN.test(m.unsubscribeToken))
        throw new UnsafeMessageError('an email needs an unsubscribe token');
      if (m.kind === undefined || !(KINDS as readonly string[]).includes(m.kind))
        throw new UnsafeMessageError('an email needs a known kind');
      assertAppLink(m.link);
      const headers = [
        {
          Name: 'List-Unsubscribe',
          Value: `<${unsubscribeUrl(origin, m.unsubscribeToken, m.kind)}>`,
        },
        { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
        { Name: 'X-Autopilot-Msg', Value: messageHeaderValue(m.idempotencyKey) },
      ];
      for (const h of headers) assertHeaderSafe(h.Name, h.Value);
      const command = new SendEmailCommand({
        FromEmailAddress: options.from,
        Destination: { ToAddresses: [m.to] },
        ConfigurationSetName: options.configurationSet,
        EmailTags: [{ Name: 'kind', Value: m.kind }],
        Content: {
          Simple: {
            Subject: { Data: m.subject, Charset: 'UTF-8' },
            Body: {
              Text: { Data: `${m.text}\n\nOpen Autopilot: ${origin}${m.link}`, Charset: 'UTF-8' },
            },
            Headers: headers,
          },
        },
      });
      try {
        await options.client.send(command);
      } catch (error) {
        const name = errorName(error);
        if (PERMANENT_CODES.has(name)) {
          options.onMetric?.('notify.email.rejected');
          throw new PermanentSendError(`SES refused the message: ${name}`, name);
        }
        if (SENDER_UNAVAILABLE_CODES.has(name)) {
          options.onMetric?.('notify.email.sender_unavailable');
          throw new SenderUnavailableError(`SES cannot send: ${name}`, name);
        }
        throw error instanceof Error ? error : new Error('SES send failed');
      }
    },
  };
}
