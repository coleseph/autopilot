/**
 * T-904 part 2: the web shims for Insights and Jobs keep their signatures and send the same calls
 * through web's cookie transport (checked against the shared fake API).
 */
import { createFakeApi } from '@autopilot/app-client/testing';
import { describe, expect, it } from 'vitest';
import { decideInsight, loadInsights } from './insights-api.js';
import {
  acceptMatch,
  loadFeed,
  loadProfiles,
  loadShelf,
  reportJob,
  saveMatch,
  skipMatch,
  unskipMatch,
} from './jobs-api.js';

const ID = '018f0000-0000-7000-8000-0000000000a1';

function deps() {
  const api = createFakeApi();
  return {
    api,
    deps: {
      apiOrigin: 'https://api.test',
      cookieHeader: '__Host-ap_session=s; __Host-ap_csrf=c',
      fetch: api.fetch,
    },
  };
}

describe('web shims for the moved sections', () => {
  it('Insights', async () => {
    const { api, deps: d } = deps();
    expect((await loadInsights(d)).ok).toBe(true);
    expect(await decideInsight(d, ID, 'dismiss')).toEqual({ ok: true, value: true });
    expect(api.seen).toEqual(['GET /v1/insights', `POST /v1/insights/${ID}/dismiss`]);
  });

  it('Jobs', async () => {
    const { api, deps: d } = deps();
    expect((await loadProfiles(d)).ok).toBe(true);
    expect(await loadFeed(d, ID)).toMatchObject({ ok: true, value: { heldCount: 1 } });
    expect((await acceptMatch(d, ID)).ok).toBe(true);
    expect((await skipMatch(d, ID, 'not_interested')).ok).toBe(true);
    expect((await reportJob(d, ID, 'scam', 'x')).ok).toBe(true);
    expect(api.seen).toEqual([
      'GET /v1/profiles',
      `GET /v1/profiles/${ID}/queue`,
      `POST /v1/queue/${ID}/accept`,
      `POST /v1/queue/${ID}/skip`,
      `POST /v1/jobs/${ID}/report`,
    ]);
  });

  it('T-852: the saved and skipped lists, keeping and bringing back', async () => {
    const { api, deps: d } = deps();
    expect(await loadShelf(d, ID, 'skipped')).toEqual({ ok: true, value: [] });
    expect((await saveMatch(d, ID, true)).ok).toBe(true);
    expect((await unskipMatch(d, ID)).ok).toBe(true);
    expect(api.seen).toEqual([
      `GET /v1/profiles/${ID}/queue/shelf`,
      `POST /v1/queue/${ID}/save`,
      `POST /v1/queue/${ID}/unskip`,
    ]);
  });
});
