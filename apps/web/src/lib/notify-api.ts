/**
 * The public unsubscribe call (T-717 section 5). The token in the link is the only credential, so
 * the call carries no cookies and the answer is always "ok" for a well-formed token: the page
 * cannot be used to learn which tokens exist.
 */
import { ApiError, callRoute, notifyUnsubscribe, UNSUBSCRIBE_KINDS } from '@autopilot/contracts';

export type UnsubscribeKind = (typeof UNSUBSCRIBE_KINDS)[number];
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** A kind from the link, or 'all' for anything else: an odd link never unsubscribes less. */
export function kindFromQuery(raw: string | null | undefined): UnsubscribeKind {
  return UNSUBSCRIBE_KINDS.find((k) => k === raw) ?? 'all';
}

export const KIND_LABEL: Readonly<Record<UnsubscribeKind, string>> = {
  needs_you: 'needs-you',
  interview: 'interview',
  status_change: 'status-change',
  digest: 'daily digest',
  all: 'all',
};

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
/** Loose on purpose (hex groups and colons, at most 45 characters): the API's own parser decides. */
const IPV6 = /^(?=[^:]*:)[0-9A-Fa-f:.]{2,45}$/;

/**
 * The caller's address as the load balancer saw it: the last X-Forwarded-For entry (the hop the
 * ALB appended), never an earlier one the client typed. Anything that is not an IP is dropped.
 */
export function clientIpOf(headers: Headers): string | null {
  const last = headers.get('x-forwarded-for')?.split(',').pop()?.trim();
  return (last !== undefined && IPV4.test(last)) || (last !== undefined && IPV6.test(last))
    ? last
    : null;
}

/**
 * The API limits per IP and sees only this server, so the client address is forwarded as
 * X-Forwarded-For. The API takes it from this task alone (its trusted hop count); a request that
 * reaches the API through the load balancer has its own value appended on the right.
 */
export async function sendUnsubscribe(
  apiOrigin: string | undefined,
  token: string,
  kind: UnsubscribeKind,
  fetchImpl?: typeof fetch,
  clientIp?: string | null,
): Promise<'ok' | 'invalid' | 'unavailable'> {
  if (apiOrigin === undefined) return 'unavailable';
  if (!TOKEN_PATTERN.test(token)) return 'invalid';
  try {
    await callRoute(
      notifyUnsubscribe,
      { body: { token, kind } },
      {
        baseUrl: apiOrigin,
        getAuth: () => (clientIp ? { 'x-forwarded-for': clientIp } : {}),
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      },
    );
    return 'ok';
  } catch (err) {
    return err instanceof ApiError && err.body.error.code === 'invalid_request'
      ? 'invalid'
      : 'unavailable';
  }
}
