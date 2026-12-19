import type { ParsedBody } from './multipart.js';
import type { Challenge, Variant, Vendor } from './model.js';
import { CHALLENGES } from './model.js';
import { jobIdFor } from './ids.js';
import type { SubmissionStore } from './store.js';

export interface SiteRequest {
  method: 'GET' | 'POST';
  /** Path relative to the vendor mount, always starting with "/". */
  path: string;
  query: URLSearchParams;
  body?: ParsedBody;
}

export interface SiteResponse {
  status: number;
  contentType: 'text/html; charset=utf-8' | 'application/json; charset=utf-8';
  body: string;
}

export interface Site {
  vendor: Vendor;
  variants: Variant[];
  handle(req: SiteRequest): SiteResponse | undefined;
}

export interface SiteDeps {
  store: SubmissionStore;
  variants: Variant[];
  /** Absolute origin of the running fixture server, e.g. http://127.0.0.1:41234. */
  origin: () => string;
}

export const html = (status: number, body: string): SiteResponse => ({
  status,
  contentType: 'text/html; charset=utf-8',
  body,
});
export const json = (status: number, value: unknown): SiteResponse => ({
  status,
  contentType: 'application/json; charset=utf-8',
  body: JSON.stringify(value),
});

export function findVariantByJobId(
  vendor: Vendor,
  variants: Variant[],
  jobId: string,
): Variant | undefined {
  return variants.find((v) => jobIdFor(vendor, v.id) === jobId);
}

/** `?challenge=` overrides the variant default. Returns undefined for an unknown value. */
export function resolveChallenge(variant: Variant, query: URLSearchParams): Challenge | undefined {
  const flag = query.get('challenge');
  if (flag === null) return variant.challenge;
  return (CHALLENGES as readonly string[]).includes(flag) ? (flag as Challenge) : undefined;
}
