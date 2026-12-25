/**
 * T-936: the phone's crash and health route. Valid batches become metric points and one log line
 * per event with no user, pairing, address or user agent; anything outside the contract is a 400
 * that records nothing.
 */
import {
  createLogger,
  EmfMetricExporter,
  initMetrics,
  type MetricsHandle,
} from '@autopilot/observability';
import { captureLogs } from '@autopilot/observability/testing';
import { apiLogger } from '../src/compose';
import { CLIENT_EVENT_QUOTA_WINDOW_SECONDS, kvQuota } from '../src/client-events/record';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { as, R1, testApp, USER_A, USER_B } from './helpers';

type Doc = Record<string, unknown>;
const base = {
  at: 1200,
  platform: 'android',
  osMajor: 15,
  appVersion: '1.0.0',
  buildId: '0123456789ab',
};
const START = { name: 'app.start', ...base, coldStartMs: 1800, sample: 10 };
const CRASH = {
  name: 'app.crash',
  ...base,
  kind: 'js_fatal',
  errorClass: 'TypeError',
  screen: 'index',
  uptimeMs: 4000,
  frames: [
    { b: 0, l: 1042, c: 17 },
    { b: 0, l: 88, c: 3 },
  ],
  restarted: true,
};
const SLOW = { name: 'screen.slow', ...base, screen: 'index', renderMs: 900, sample: 10 };
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const FAILED = {
  name: 'call.failed',
  ...base,
  route: 'auth.me',
  status: 0,
  errorCode: 'none',
  durationMs: 30_000,
  traceId: TRACE,
};
const PHONE = as(USER_A, { 'x-test-audience': 'mobile', 'user-agent': 'Autopilot/1.0 (Pixel 9)' });

let docs: Doc[] = [];
let meters: MetricsHandle;
beforeAll(() => {
  meters = initMetrics({
    mode: 'emf',
    service: 'api',
    intervalMs: 3_600_000,
    exporter: new EmfMetricExporter({ write: (l) => docs.push(JSON.parse(l) as Doc) }),
  });
});
afterAll(async () => {
  await meters.shutdown();
});
beforeEach(() => {
  docs = [];
});

async function setup() {
  const logs: Doc[] = [];
  const app = await testApp({
    logger: { error: () => undefined, warn: () => undefined, info: (o) => void logs.push(o) },
  });
  const post = (body: unknown, headers: Record<string, string> = PHONE) =>
    app.inject({ method: 'POST', url: '/v1/client/events', headers, payload: body as object });
  return { logs, post };
}
const points = async (name: string) => {
  await meters.forceFlush();
  return docs.filter((d) => name in d);
};

/** The sum of a counter's points with these attributes, since the last flush. */
async function total(name: string, attrs: Doc): Promise<number> {
  return (await points(name))
    .filter((x) => Object.entries(attrs).every(([k, v]) => x[k] === v))
    .reduce((sum, d) => sum + (typeof d[name] === 'number' ? d[name] : 0), 0);
}

describe('per-user health quota (T-936 AC 1)', () => {
  const ANDROID = { platform: 'android', app_version: '1.0.0' };

  it('counts at most 6 app.start events per user an hour, so one account cannot fill the crash-free metric', async () => {
    const { post, logs } = await setup();
    await meters.forceFlush();
    docs = [];
    const starts = Array.from({ length: 8 }, () => START);
    expect((await post({ events: starts })).statusCode).toBe(202);
    expect((await post({ events: [START] })).statusCode).toBe(202);
    expect(await total('mobile.sessions', ANDROID)).toBe(60);
    expect(
      await total('mobile.events_over_quota', { platform: 'android', client_event: 'app.start' }),
    ).toBe(3);
    // An event over the quota writes no log line either.
    expect(logs.filter((l) => l['event'] === 'client.event')).toHaveLength(6);
    // Another user has their own quota.
    docs = [];
    expect(
      (await post({ events: [START] }, as(USER_B, { 'x-test-audience': 'mobile' }))).statusCode,
    ).toBe(202);
    expect(await total('mobile.sessions', ANDROID)).toBe(10);
  });

  it('counts at most 10 app.crash events per user an hour', async () => {
    const { post } = await setup();
    await meters.forceFlush();
    docs = [];
    expect((await post({ events: Array.from({ length: 12 }, () => CRASH) })).statusCode).toBe(202);
    expect(await total('mobile.crashes', { ...ANDROID, crash_kind: 'js_fatal' })).toBe(10);
  });

  it('keys the quota by user and window, counts nothing without a user and fails open when KV fails', async () => {
    const keys: [string, number][] = [];
    const kv = {
      incr: (key: string, ttl: number) => {
        keys.push([key, ttl]);
        return Promise.resolve(keys.length);
      },
    };
    const quota = kvQuota(kv, USER_A);
    expect([
      await quota('app.start', 2),
      await quota('app.start', 2),
      await quota('app.start', 2),
    ]).toEqual([true, true, false]);
    expect(keys[0]).toEqual([
      `client-events:app.start:${USER_A}`,
      CLIENT_EVENT_QUOTA_WINDOW_SECONDS,
    ]);
    expect(await kvQuota(kv, undefined)('app.crash', 10)).toBe(false);
    const down = { incr: () => Promise.reject(new Error('kv down')) };
    expect(await kvQuota(down, USER_A)('app.crash', 10)).toBe(true);
  });

  it('slow screens and failed calls have no quota beyond the rate class', async () => {
    const { post } = await setup();
    await meters.forceFlush();
    docs = [];
    expect((await post({ events: Array.from({ length: 12 }, () => FAILED) })).statusCode).toBe(202);
    expect(
      await total('mobile.call_failed', {
        platform: 'android',
        route: 'auth.me',
        status_class: 'network',
        error_code: 'none',
      }),
    ).toBe(12);
  });
});

describe('POST /v1/client/events (T-936)', () => {
  it('answers 202 and logs one client.event line per event, with no user, pairing, address or agent', async () => {
    const { logs, post } = await setup();
    const res = await post({ events: [START, CRASH, SLOW, FAILED] });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({});
    expect(logs.map((l) => l['clientEvent'])).toEqual([
      'app.start',
      'app.crash',
      'screen.slow',
      'call.failed',
    ]);
    expect(logs[1]).toEqual({
      event: 'client.event',
      clientEvent: 'app.crash',
      sessionMs: 1200,
      platform: 'android',
      osMajor: 15,
      appVersion: '1.0.0',
      buildId: '0123456789ab',
      crashKind: 'js_fatal',
      errorClass: 'TypeError',
      screen: 'index',
      uptimeMs: 4000,
      restarted: true,
      frames: [
        [0, 1042, 17],
        [0, 88, 3],
      ],
    });
    // T-936 AC 3: the failed call's line carries the phone's trace id, so support can find it.
    expect(logs[3]).toMatchObject({
      route: 'auth.me',
      status: 0,
      errorCode: 'none',
      callTraceId: TRACE,
    });
    const text = JSON.stringify(logs);
    for (const leaked of [USER_A, R1, 'Pixel', '127.0.0.1', 'userId', 'pairingId', 'ip'])
      expect(text).not.toContain(leaked);
  });

  it('the redacting logger keeps every field of each event: none is a dropped unknown key', async () => {
    const log = captureLogs();
    const obs = createLogger({
      service: 'api',
      env: 'test',
      version: 'v',
      destination: log.stream,
    });
    const app = await testApp({ logger: apiLogger(obs) });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/client/events',
      headers: PHONE,
      payload: { events: [START, CRASH, SLOW, FAILED] },
    });
    expect(res.statusCode).toBe(202);
    const lines = log.lines().filter((l) => l['event'] === 'client.event');
    expect(lines.map((l) => l['clientEvent'])).toEqual([
      'app.start',
      'app.crash',
      'screen.slow',
      'call.failed',
    ]);
    expect(lines[1]).toMatchObject({
      crashKind: 'js_fatal',
      screen: 'index',
      restarted: true,
      frames: [
        [0, 1042, 17],
        [0, 88, 3],
      ],
    });
    expect(lines[3]).toMatchObject({
      route: 'auth.me',
      status: 0,
      errorCode: 'none',
      callTraceId: TRACE,
      durationMs: 30_000,
    });
    expect(lines[0]).toMatchObject({
      sessionMs: 1200,
      platform: 'android',
      osMajor: 15,
      appVersion: '1.0.0',
      buildId: '0123456789ab',
      coldStartMs: 1800,
      sample: 10,
    });
    expect(lines[2]).toMatchObject({ renderMs: 900 });
    expect(log.raw()).not.toContain('[unsafe-value]');
    expect(log.raw()).not.toContain(USER_A);
  });

  it('a failed call keeps the trace id the phone minted, and its call.failed line names it (T-936 AC 3)', async () => {
    const { logs, post } = await setup();
    const app = await testApp();
    // The phone sends a fresh traceparent with every call (D9); the API adopts it as the request id.
    const failed = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { traceparent: `00-${TRACE}-00f067aa0ba902b7-01` },
    });
    expect(failed.statusCode).toBe(401);
    expect(failed.headers['x-request-id']).toBe(TRACE);
    const status = failed.statusCode;
    await post({ events: [{ ...FAILED, status, errorCode: 'unauthenticated', traceId: TRACE }] });
    expect(logs[0]).toMatchObject({ clientEvent: 'call.failed', status: 401, callTraceId: TRACE });
  });

  it('records sessions, crashes, cold start, slow screens and failed calls by closed attributes', async () => {
    const { post } = await setup();
    // The exporter sends deltas: flush what earlier tests recorded, then read only this post's points.
    const value = async (name: string, attrs: Doc) => {
      const d = (await points(name))
        .filter((x) => Object.entries(attrs).every(([k, v]) => x[k] === v))
        .at(-1);
      const v = d?.[name];
      if (v === undefined) return 0;
      return typeof v === 'number'
        ? v
        : (v as { Counts: number[] }).Counts.reduce((a, b) => a + b, 0);
    };
    const keys: [string, Doc][] = [
      ['mobile.sessions', { platform: 'android', app_version: '1.0.0' }],
      ['mobile.crashes', { platform: 'android', app_version: '1.0.0', crash_kind: 'js_fatal' }],
      ['mobile.cold_start', { platform: 'android' }],
      ['mobile.screen_slow', { platform: 'android', screen: 'index' }],
      [
        'mobile.call_failed',
        { platform: 'android', route: 'auth.me', status_class: 'network', error_code: 'none' },
      ],
    ];
    await meters.forceFlush();
    docs = [];
    expect((await post({ events: [START, CRASH, SLOW, FAILED] })).statusCode).toBe(202);
    const got = await Promise.all(keys.map(([n, a]) => value(n, a)));
    // Sessions and slow screens are scaled by the sample rate (1 in 10); cold start is one sample.
    expect(got).toEqual([10, 1, 1, 10, 1]);
  });

  it('records an unlisted app version as other', async () => {
    const { post } = await setup();
    await meters.forceFlush();
    docs = [];
    await post({ events: [{ ...START, appVersion: '9.9.9' }] });
    const sessions = await points('mobile.sessions');
    expect(sessions.map((d) => d['app_version'])).toContain('other');
    expect(JSON.stringify(sessions)).not.toContain('9.9.9');
  });

  it('refuses anything outside the contract with a 400 and records nothing (T-936 AC 1)', async () => {
    const { logs, post } = await setup();
    await meters.forceFlush();
    docs = [];
    const bad = [
      { events: [{ ...START, message: 'boom' }] },
      { events: [{ ...START, coldStartMs: '1800' }] },
      { events: [{ ...START, buildId: 'x'.repeat(300) }] },
      { events: [{ ...START, name: 'app.debug' }] },
      { events: [{ ...CRASH, errorClass: 'Network request failed for jane@example.com' }] },
      { events: [{ ...FAILED, route: 'auth.notARoute' }] },
      { events: Array.from({ length: 21 }, () => START) },
      { events: [START], userId: USER_A },
    ];
    // A different phone user for each body, so the per-user rate limit (6 a minute) is not what answers.
    for (const [i, body] of bad.entries()) {
      const phone = as(`user-${String(i)}`, { 'x-test-audience': 'mobile' });
      expect((await post(body, phone)).statusCode, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
    expect(logs).toEqual([]);
    expect(await points('mobile.sessions')).toEqual([]);
    expect(await points('mobile.crashes')).toEqual([]);
  });

  it('refuses a body over 16 KB before parsing it', async () => {
    const { logs, post } = await setup();
    const res = await post({ events: [START], pad: 'x'.repeat(17 * 1024) });
    expect(res.statusCode).toBe(413);
    expect(logs).toEqual([]);
  });

  it('is for signed-in phones only: anonymous is 401, a web session or the extension is refused', async () => {
    const { post } = await setup();
    expect((await post({ events: [START] }, {})).statusCode).toBe(401);
    expect((await post({ events: [START] }, as(USER_A))).statusCode).toBe(403);
    expect(
      (await post({ events: [START] }, as(USER_A, { 'x-test-audience': 'extension' }))).statusCode,
    ).toBe(403);
  });

  it('limits each user to 6 batches a minute (rate class client_events)', async () => {
    const { post } = await setup();
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await post({ events: [START] })).statusCode);
    expect(codes).toEqual([202, 202, 202, 202, 202, 202, 429]);
  });
});
