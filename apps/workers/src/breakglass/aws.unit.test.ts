import { describe, expect, it } from 'vitest';
import {
  REVIEW_PAGE_EVENT,
  REVIEW_RUN_EVENT,
  createCloudWatchDbLogs,
  createLambdaInvoke,
  createReviewWiring,
} from './aws.js';

const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
type Cmd = { input: Record<string, unknown> };

describe('Lambda invoke port', () => {
  it('sends the payload as JSON to the named function and parses the answer', async () => {
    const sent: Cmd[] = [];
    const invoke = createLambdaInvoke(
      {
        send: (c: Cmd) => {
          sent.push(c);
          return Promise.resolve({ Payload: enc({ ok: true, value: [] }) });
        },
      } as never,
      'reviewer-fn',
    );
    expect(await invoke({ op: 'due_reviews' })).toEqual({ ok: true, value: [] });
    expect(sent[0]?.input['FunctionName']).toBe('reviewer-fn');
    expect(new TextDecoder().decode(sent[0]?.input['Payload'] as Uint8Array)).toBe(
      '{"op":"due_reviews"}',
    );
  });
  it('fails on a function error or an empty answer', async () => {
    const make = (out: object) =>
      createLambdaInvoke({ send: () => Promise.resolve(out) } as never, 'f');
    await expect(make({ FunctionError: 'Unhandled' })({})).rejects.toThrow();
    await expect(make({})({})).rejects.toThrow();
  });
});

describe('CloudWatch Logs port', () => {
  it('follows every page of events and reads the newest stream time', async () => {
    const calls: Cmd[] = [];
    const logs = createCloudWatchDbLogs(
      {
        send: (c: Cmd) => {
          calls.push(c);
          if ('filterPattern' in c.input)
            return Promise.resolve(
              c.input['nextToken'] === undefined
                ? { events: [{ message: 'a', timestamp: 1 }], nextToken: 't1' }
                : { events: [{ message: 'b', timestamp: 2 }, { message: 'no time' }] },
            );
          return Promise.resolve({ logStreams: [{ lastEventTimestamp: 77 }] });
        },
      } as never,
      '/aws/rds/instance/db/postgresql',
    );
    const events = await logs.filterEvents({ startTime: 1, endTime: 9, filterPattern: '"x"' });
    expect(events.map((e) => e.message)).toEqual(['a', 'b']);
    expect(await logs.newestEventTime()).toBe(77);
    expect(calls.every((c) => c.input['logGroupName'] === '/aws/rds/instance/db/postgresql')).toBe(
      true,
    );
  });
  it('reports no time for an empty group', async () => {
    const logs = createCloudWatchDbLogs({ send: () => Promise.resolve({}) } as never, 'g');
    expect(await logs.newestEventTime()).toBeNull();
  });
});

describe('review wiring', () => {
  const clients = {
    lambda: { send: () => Promise.resolve({}) } as never,
    logs: { send: () => Promise.resolve({}) } as never,
  };
  it('refuses to boot without its function and log group', () => {
    const log = { info: () => undefined, error: () => undefined };
    expect(() => createReviewWiring({ env: {}, ...clients, log })).toThrow('required');
    expect(() =>
      createReviewWiring({ env: { BREAKGLASS_REVIEW_FUNCTION: 'f' }, ...clients, log }),
    ).toThrow('required');
  });
  it('logs a run line per run and a page line per page, with no request or incident ids', () => {
    const lines: unknown[] = [];
    const w = createReviewWiring({
      env: { BREAKGLASS_REVIEW_FUNCTION: 'f', BREAKGLASS_DB_LOG_GROUP: 'g' },
      ...clients,
      log: {
        info: (m, f) => lines.push([m, f]),
        error: (m, f) => lines.push([m, f]),
      },
    });
    w.onRun({ due: 2, reviewed: 1, failed: 1 });
    w.page('request 6a1a6f0e is overdue (incident INC-1042)');
    expect(lines).toEqual([
      ['break-glass review ran', { event: REVIEW_RUN_EVENT, count: 2 }],
      ['break-glass review needs a person', { event: REVIEW_PAGE_EVENT }],
    ]);
  });
});
