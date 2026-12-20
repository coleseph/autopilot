/**
 * Greenhouse URL detection. Real hosted boards (boards / job-boards, US and EU) and the loopback
 * fixture (T-007) at /greenhouse/{token}/jobs/{id}. Nothing else matches.
 */
import { isFixtureHost, type AtsMatch } from '@autopilot/ats-core';

const HOSTS: Readonly<Record<string, string>> = {
  'boards.greenhouse.io': 'https://boards-api.greenhouse.io',
  'job-boards.greenhouse.io': 'https://boards-api.greenhouse.io',
  'boards.eu.greenhouse.io': 'https://boards-api.eu.greenhouse.io',
  'job-boards.eu.greenhouse.io': 'https://boards-api.eu.greenhouse.io',
};
/** Hostnames a Greenhouse application page can be served from (the extension's host permissions). */
export const GREENHOUSE_HOSTS: readonly string[] = Object.freeze(Object.keys(HOSTS));
const TOKEN = /^[a-z0-9][a-z0-9_-]{0,99}$/i;
const JOB_ID = /^[0-9]{1,20}$/;

export function detectGreenhouse(url: URL): AtsMatch | null {
  const segs = url.pathname.split('/').filter(Boolean);
  const host = url.hostname.toLowerCase();
  let board: string | undefined;
  let jobId: string | undefined;
  let apiBase: string;
  let applyBase: string;
  if (isFixtureHost(url)) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (segs.length !== 4 || segs[0] !== 'greenhouse' || segs[2] !== 'jobs') return null;
    [, board, , jobId] = segs;
    apiBase = `${url.origin}/greenhouse/boards-api`;
    applyBase = `${url.origin}/greenhouse`;
  } else {
    const api = Object.hasOwn(HOSTS, host) ? HOSTS[host] : undefined;
    if (api === undefined || url.protocol !== 'https:') return null;
    if (segs.length === 2 && segs[0] === 'embed' && segs[1] === 'job_app') {
      // The embeddable form (T-726): /embed/job_app?for=<board>&token=<jobId>, each given once.
      const f = url.searchParams.getAll('for');
      const t = url.searchParams.getAll('token');
      if (f.length !== 1 || t.length !== 1) return null;
      board = f[0];
      jobId = t[0];
    } else if (segs.length === 3 && segs[1] === 'jobs') {
      [board, , jobId] = segs;
    } else {
      return null;
    }
    apiBase = api;
    applyBase = `https://${host}`;
  }
  if (board === undefined || jobId === undefined || !TOKEN.test(board) || !JOB_ID.test(jobId))
    return null;
  return {
    ats: 'greenhouse',
    board,
    jobId,
    apiBase,
    applyUrl: `${applyBase}/${board}/jobs/${jobId}`,
  };
}
