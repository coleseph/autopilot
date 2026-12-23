/**
 * The ready list's posting check (T-732 §3, review condition 3). `applyUrl` is read only from the
 * posting row, and is returned only when it is an https URL that one of the API's own ATS adapters
 * recognises; the adapter's canonical apply URL is what goes out. Anything else is returned as null
 * and the client says to open the job from the web app. The extension's `adapterForUrl` check
 * stays as a second gate.
 */
import { isFixtureHost, type AtsAdapter } from '@autopilot/ats-core';
import type { ReadyItem } from '@autopilot/contracts';

export type ReadyAdapter = Pick<AtsAdapter, 'detect'>;

export interface ReadyUrlOptions {
  readonly adapters: readonly ReadyAdapter[];
  /** Local and test only: the ATS fixture hosts count as supported. */
  readonly allowFixtureHosts: boolean;
}

export function checkApplyUrl(
  raw: string | null,
  opts: ReadyUrlOptions,
): Pick<ReadyItem, 'applyUrl' | 'ats'> {
  const none = { applyUrl: null, ats: null };
  if (raw === null || raw.length > 2048) return none;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return none;
  }
  const fixture = isFixtureHost(url);
  if (fixture && !opts.allowFixtureHosts) return none;
  if (url.protocol !== 'https:' && !fixture) return none;
  if (url.username !== '' || url.password !== '') return none;
  url.hash = '';
  for (const a of opts.adapters) {
    const m = a.detect(url);
    if (m === null) continue;
    let out: URL;
    try {
      out = new URL(m.applyUrl);
    } catch {
      return none;
    }
    if (out.protocol !== 'https:' && !(fixture && out.protocol === 'http:')) return none;
    return { applyUrl: out.toString(), ats: m.ats };
  }
  return none;
}
