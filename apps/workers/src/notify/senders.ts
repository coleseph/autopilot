/**
 * Delivery transports (T-509). The worker depends only on these interfaces; the SES and
 * web-push adapters are wired at deploy time (T-006), so tests and dev never reach a provider.
 */
import { assertAddress, assertAppLink, assertBodyClean, assertHeaderSafe } from './safety.js';

/**
 * A transport refused the message for good (an unverified sender, a rejected message). Retrying
 * cannot help, so delivery keeps the claim and the outbox is not asked to retry.
 */
export class PermanentSendError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'PermanentSendError';
  }
}

/**
 * The transport cannot send right now for a reason about us, not the message (SES paused or
 * suspended, an unverified sender). Delivery releases the claim so the outbox retries, and the
 * worker logs `notify.sender_unavailable`, which alarms.
 */
export class SenderUnavailableError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'SenderUnavailableError';
  }
}

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  /** Body only. The tripwire scans this, so it must not carry ids. */
  readonly text: string;
  /** App-relative link; the provider adapter appends it. Checked by shape, not by the tripwire. */
  readonly link: string;
  /** Stable per logical notification; a transport that supports idempotency should pass it on. */
  readonly idempotencyKey: string;
  /** For the SES configuration-set tag only (an enum value); never in a header or the body. */
  readonly kind?: string;
  /** The opaque unsubscribe token for List-Unsubscribe (43 base64url characters). */
  readonly unsubscribeToken?: string;
}

export interface PushTarget {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly authSecret: string;
}

export interface PushMessage {
  readonly title: string;
  readonly body: string;
  readonly link: string;
  readonly idempotencyKey: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}
export interface PushSender {
  send(target: PushTarget, message: PushMessage): Promise<void>;
}

/** Validates every message before it reaches a provider adapter. */
export function guardedEmail(inner: EmailSender): EmailSender {
  return {
    send: async (m) => {
      assertAddress(m.to);
      assertHeaderSafe('subject', m.subject);
      assertBodyClean(m.text);
      assertAppLink(m.link);
      await inner.send(m);
    },
  };
}

export function guardedPush(inner: PushSender): PushSender {
  return {
    send: async (t, m) => {
      assertHeaderSafe('title', m.title);
      assertBodyClean(m.body);
      assertAppLink(m.link);
      await inner.send(t, m);
    },
  };
}

/** Records messages instead of sending them (tests, local dev). */
export class MemoryEmailSender implements EmailSender {
  readonly sent: EmailMessage[] = [];
  failNext = 0;
  send(message: EmailMessage): Promise<void> {
    if (this.failNext > 0) {
      this.failNext -= 1;
      return Promise.reject(new Error('transport unavailable'));
    }
    this.sent.push(message);
    return Promise.resolve();
  }
}

export class MemoryPushSender implements PushSender {
  readonly sent: { target: PushTarget; message: PushMessage }[] = [];
  send(target: PushTarget, message: PushMessage): Promise<void> {
    this.sent.push({ target, message });
    return Promise.resolve();
  }
}
