/**
 * Ashby URL detection. The real hosted board (`jobs.ashbyhq.com/{org}/{jobId}[/application]`) and
 * the loopback fixture (T-007) at /ashby/{org}/{jobId}[/application]. Nothing else matches.
 */
import { isFixtureHost, type AtsMatch } from '@autopilot/ats-core';

const REAL_HOST = 'jobs.ashbyhq.com';
const API_BASE = 'https://api.ashbyhq.com/posting-api/job-board';
const ORG = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function detectAshby(url: URL): AtsMatch | null {
  const segs = url.pathname.split('/').filter(Boolean);
  let rest: string[];
  let apiBase: string;
  let applyBase: string;
  if (isFixtureHost(url)) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (segs[0] !== 'ashby') return null;
    rest = segs.slice(1);
    apiBase = `${url.origin}/ashby/api/posting-api/job-board`;
    applyBase = `${url.origin}/ashby`;
  } else {
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== REAL_HOST) return null;
    rest = segs;
    apiBase = API_BASE;
    applyBase = `https://${REAL_HOST}`;
  }
  const [org, jobId, tail, ...more] = rest;
  if (more.length > 0 || (tail !== undefined && tail !== 'application')) return null;
  if (org === undefined || jobId === undefined || !ORG.test(org) || !JOB_ID.test(jobId))
    return null;
  return {
    ats: 'ashby',
    board: org,
    jobId: jobId.toLowerCase(),
    apiBase,
    applyUrl: `${applyBase}/${org}/${jobId.toLowerCase()}/application`,
  };
}
