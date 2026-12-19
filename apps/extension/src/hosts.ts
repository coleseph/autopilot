/**
 * Which pages the extension may act on (T-408 §3, AB-09).
 *
 * Only hosts an adapter serves (from `@autopilot/ats-adapters`), over https. Non-prod builds also
 * allow the loopback fixture server (T-007) under `/<ats>/`. LinkedIn, Indeed and Glassdoor are
 * refused by name as a second layer, even if a future adapter list ever named one of them.
 */
import type { AtsKind } from '@autopilot/ats-core';
import { ADAPTER_HOSTS, adapterForHost } from '@autopilot/ats-adapters';

export const BUILD_TARGETS = ['dev', 'test', 'staging', 'prod'] as const;
export type BuildTarget = (typeof BUILD_TARGETS)[number];

/** AB-09: never automated, on any subdomain or country domain. */
const BLOCKED_SITES = ['linkedin', 'indeed', 'glassdoor'] as const;

export function isBlockedHost(hostname: string): boolean {
  const labels = hostname.toLowerCase().replace(/\.$/, '').split('.');
  return labels.some((l) => (BLOCKED_SITES as readonly string[]).includes(l));
}

export const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost'] as const;

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** The adapter for a page URL under this build's rules, or null when the extension must not act. */
export function adapterForUrl(url: string, target: BuildTarget): AtsKind | null {
  const u = parse(url);
  if (u === null || u.username !== '' || u.password !== '') return null;
  const host = u.hostname.toLowerCase();
  if (isBlockedHost(host)) return null;
  if (u.protocol === 'https:') return adapterForHost(host);
  if (target === 'prod' || u.protocol !== 'http:') return null;
  if (!(LOOPBACK_HOSTS as readonly string[]).includes(host)) return null;
  const first = u.pathname.split('/')[1] ?? '';
  return ADAPTER_HOSTS.find((a) => a.ats === first)?.ats ?? null;
}
