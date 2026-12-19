/**
 * Ashby URL detection. Real hosted job pages on jobs.ashbyhq.com (`/{org}/{uuid}` and
 * `/{org}/{uuid}/application`) and the loopback fixture (T-007) at `/ashby/{org}/{uuid}[/application]`.
 * Nothing else matches; plain http real hosts are rejected.
 */
import { isFixtureHost, type AtsMatch } from '@autopilot/ats-core';

const HOST = 'jobs.ashbyhq.com';
/** Hostnames an Ashby application page is served from (the extension's host permissions). */
export const ASHBY_HOSTS: readonly string[] = Object.freeze([HOST]);
const API = 'https://api.ashbyhq.com/posting-api/job-board';
const ORG = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parts(segs: readonly string[]): { org: string; jobId: string } | null {
  if (segs.length !== 2 && !(segs.length === 3 && segs[2] === 'application')) return null;
  const [org, jobId] = segs;
  if (org === undefined || jobId === undefined || !ORG.test(org) || !JOB_ID.test(jobId))
    return null;
  return { org, jobId: jobId.toLowerCase() };
}

export function detectAshby(url: URL): AtsMatch | null {
  const segs = url.pathname.split('/').filter(Boolean);
  if (isFixtureHost(url)) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (segs[0] !== 'ashby') return null;
    const p = parts(segs.slice(1));
    if (p === null) return null;
    return {
      ats: 'ashby',
      board: p.org,
      jobId: p.jobId,
      apiBase: `${url.origin}/ashby/api/posting-api/job-board`,
      applyUrl: `${url.origin}/ashby/${p.org}/${p.jobId}/application`,
    };
  }
  if (url.hostname.toLowerCase() !== HOST || url.protocol !== 'https:') return null;
  const p = parts(segs);
  if (p === null) return null;
  return {
    ats: 'ashby',
    board: p.org,
    jobId: p.jobId,
    apiBase: API,
    applyUrl: `https://${HOST}/${p.org}/${p.jobId}/application`,
  };
}
