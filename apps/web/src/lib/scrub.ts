/**
 * Browser error-report scrubbing (T-005 TM-WEB-05). Wire this as the error SDK's `beforeSend`.
 * It keeps the error type, a scrubbed message and the stack frames, and drops request bodies,
 * cookies, headers, query strings, user data and breadcrumb payloads. Remaining strings go
 * through the register-driven scrubber from @autopilot/observability.
 */
import { sanitizeValue, scrubString } from '@autopilot/observability/redact';

export interface ReportEvent {
  [key: string]: unknown;
}

const DROP = ['request', 'user', 'breadcrumbs', 'contexts', 'extra', 'server_name'] as const;

function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return scrubString(cut === -1 ? url : url.slice(0, cut));
}

export function scrubReport(event: ReportEvent): ReportEvent {
  const out: ReportEvent = Object.fromEntries(
    Object.entries(event).filter(([key]) => !(DROP as readonly string[]).includes(key)),
  );
  const sanitized = sanitizeValue(out);
  const result = (
    typeof sanitized === 'object' && sanitized !== null ? sanitized : {}
  ) as ReportEvent;
  const original = event.request as { url?: unknown } | undefined;
  if (typeof original?.url === 'string') result.url = stripQuery(original.url);
  return result;
}
