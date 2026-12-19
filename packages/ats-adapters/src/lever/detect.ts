/**
 * Lever URL detection. Real hosted boards (`jobs.lever.co`, EU `jobs.eu.lever.co`) and the loopback
 * fixture (T-007) at /lever/{site}/{id}[/apply]. Nothing else matches.
 */
import { isFixtureHost, type AtsMatch } from '@autopilot/ats-core';

const HOSTS: Readonly<Record<string, string>> = {
  'jobs.lever.co': 'https://api.lever.co/v0/postings',
  'jobs.eu.lever.co': 'https://api.eu.lever.co/v0/postings',
};
export const LEVER_HOSTS: readonly string[] = Object.freeze(Object.keys(HOSTS));
const SITE = /^[a-z0-9][a-z0-9_-]{0,99}$/i;
const POSTING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function detectLever(url: URL): AtsMatch | null {
  const segs = url.pathname.split('/').filter(Boolean);
  const host = url.hostname.toLowerCase();
  let rest: string[];
  let apiBase: string;
  let applyBase: string;
  if (isFixtureHost(url)) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (segs[0] !== 'lever') return null;
    rest = segs.slice(1);
    apiBase = `${url.origin}/lever/api/v0/postings`;
    applyBase = `${url.origin}/lever`;
  } else {
    const api = Object.hasOwn(HOSTS, host) ? HOSTS[host] : undefined;
    if (api === undefined || url.protocol !== 'https:') return null;
    rest = segs;
    apiBase = api;
    applyBase = `https://${host}`;
  }
  const [site, id, tail, ...extra] = rest;
  if (site === undefined || id === undefined || extra.length > 0) return null;
  if (tail !== undefined && tail !== 'apply') return null;
  if (!SITE.test(site) || !POSTING_ID.test(id)) return null;
  return {
    ats: 'lever',
    board: site,
    jobId: id,
    apiBase,
    applyUrl: `${applyBase}/${site}/${id}/apply`,
  };
}
