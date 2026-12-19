import { randomBytes } from 'node:crypto';

const TRACEPARENT = /^[\da-f]{2}-([\da-f]{32})-[\da-f]{16}-[\da-f]{2}$/;

/** Trace id from a valid W3C `traceparent`, else a fresh one. A client-sent `x-request-id` is ignored. */
export function genRequestId(headers: Record<string, string | string[] | undefined>): string {
  const tp = headers['traceparent'];
  const match = typeof tp === 'string' ? TRACEPARENT.exec(tp) : null;
  const id = match?.[1];
  return id && id !== '0'.repeat(32) ? id : randomBytes(16).toString('hex');
}
