/**
 * T-828 D1: the one function that turns anything a refresh threw into a reason from the closed
 * list. It reads only `name` and `code` of the error, never `message`, and an unknown code is
 * `unexpected`, so no posting text, address or secret can reach a table whatever an error carries.
 */
import type { CrawlFailReason } from '@autopilot/contracts';

const POLICY: Readonly<Record<string, CrawlFailReason>> = {
  scheme_not_allowed: 'address_refused',
  port_not_allowed: 'address_refused',
  credentials_in_url: 'address_refused',
  ip_literal_host: 'address_refused',
  host_not_allowed: 'address_refused',
  address_not_public: 'address_refused',
  dns_no_answer: 'dns',
  too_many_redirects: 'bad_redirect',
  redirect_without_location: 'bad_redirect',
  response_too_large: 'too_large',
  timeout: 'timeout',
  unsupported_encoding: 'not_json',
};

const CONNECTOR: Readonly<Record<string, CrawlFailReason>> = {
  unknown_company: 'board_not_found',
  not_json: 'not_json',
  bad_json: 'not_json',
  bad_slug: 'address_refused',
  shape_changed: 'shape_changed',
  // T-973: a Teamtailor feed that is not readable RSS is a page whose shape we no longer know.
  bad_feed: 'shape_changed',
};

const SYSTEM: Readonly<Record<string, CrawlFailReason>> = {
  ENOTFOUND: 'dns',
  EAI_AGAIN: 'dns',
  ECONNREFUSED: 'connection',
  ECONNRESET: 'connection',
  EPIPE: 'connection',
  ETIMEDOUT: 'connection',
  CERT_HAS_EXPIRED: 'tls',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'tls',
  SELF_SIGNED_CERT_IN_CHAIN: 'tls',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'tls',
  ERR_TLS_CERT_ALTNAME_INVALID: 'tls',
  ERR_SSL_PROTOCOL_ERROR: 'tls',
};

/** The reason for an HTTP status that a connector refused to read. */
function statusReason(status: number): CrawlFailReason {
  if (status === 404 || status === 410) return 'board_not_found';
  if (status === 401 || status === 403) return 'refused';
  if (status === 429) return 'rate_limited';
  if (status >= 400 && status < 500) return 'http_4xx';
  if (status >= 500 && status < 600) return 'http_5xx';
  return 'http_other';
}

function byCode(name: string, code: string): CrawlFailReason | undefined {
  if (name === 'FetchPolicyError') return POLICY[code];
  if (name === 'ConnectorError') {
    const status = /^http_(\d{3})$/.exec(code)?.[1];
    return status === undefined ? CONNECTOR[code] : statusReason(Number(status));
  }
  if (code.startsWith('UND_ERR_')) return 'connection';
  return SYSTEM[code];
}

export function crawlFailReason(err: unknown): CrawlFailReason {
  if (!(err instanceof Error)) return 'unexpected';
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string') {
    const found = byCode(err.name, code);
    if (found !== undefined) return found;
  }
  if (err.name === 'ZodError') return 'shape_unreadable';
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return 'timeout';
  return 'unexpected';
}
