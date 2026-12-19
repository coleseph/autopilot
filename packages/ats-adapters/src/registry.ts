/**
 * The adapters that exist, with the real hostnames each one serves (T-408). The browser extension
 * derives its host permissions and content-script matches from this list and nothing else, so a
 * host gets extension access only when an adapter for it has been built and tested.
 */
import type { AtsKind } from '@autopilot/ats-core';
import { ASHBY_HOSTS } from './ashby/detect.js';
import { GREENHOUSE_HOSTS } from './greenhouse/detect.js';
import { LEVER_HOSTS } from './lever/detect.js';

export interface AdapterHosts {
  readonly ats: AtsKind;
  readonly hosts: readonly string[];
}

export const ADAPTER_HOSTS: readonly AdapterHosts[] = Object.freeze([
  Object.freeze({ ats: 'greenhouse' as const, hosts: GREENHOUSE_HOSTS }),
  Object.freeze({ ats: 'ashby' as const, hosts: ASHBY_HOSTS }),
  Object.freeze({ ats: 'lever' as const, hosts: LEVER_HOSTS }),
]);

/** The adapter whose real hosts include `hostname`, or null. Fixture (loopback) hosts are not here. */
export function adapterForHost(hostname: string): AtsKind | null {
  const h = hostname.toLowerCase();
  return ADAPTER_HOSTS.find((a) => a.hosts.includes(h))?.ats ?? null;
}
