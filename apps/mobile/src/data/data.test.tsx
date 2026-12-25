import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import type { Call, Transport } from '@autopilot/app-client';
import { ApiError } from '@autopilot/contracts';
import { QueryClient } from './client';
import { keyOf } from './keys';
import { DataProvider } from './provider';
import { useQuery } from './use-query';
import { useWrite } from './use-write';

type Responder = (init: RequestInit) => Promise<Response> | Response;

interface Rig {
  readonly client: QueryClient;
  readonly transport: Transport;
  readonly calls: RequestInit[];
  readonly respond: (next: Responder) => void;
  readonly wrapper: (props: { children: ReactNode }) => ReactNode;
}

function json(status: number, body: unknown): Response {
  return { ok: status < 400, status, json: () => Promise.resolve(body) } as Response;
}

function rig(now: () => number = () => 0): Rig {
  const client = new QueryClient({ now });
  const calls: RequestInit[] = [];
  let responder: Responder = () => json(200, { n: 1 });
  let counter = 0;
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => ((counter += 7) + i) % 251 || 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((_url: string, init: RequestInit) => {
          calls.push(init);
          return Promise.resolve(responder(init));
        }) as unknown as typeof fetch,
      }),
  };
  return {
    client,
    transport,
    calls,
    respond: (next) => {
      responder = next;
    },
    wrapper: ({ children }) => (
      <DataProvider client={client} transport={transport}>
        {children}
      </DataProvider>
    ),
  };
}

const get = (call: Call) =>
  call(async (opts) => {
    const res = await (opts.fetch ?? fetch)('http://api.test/v1/a', {
      method: 'GET',
      headers: (await opts.getAuth?.()) ?? {},
    });
    const body: unknown = await res.json();
    if (!res.ok) {
      throw new ApiError(res.status, {
        error: {
          code: res.status >= 500 ? 'unavailable' : 'invalid_request',
          message: 'm',
          traceId: 't',
        },
      });
    }
    return body as { n: number };
  });

const post = (call: Call) =>
  call(async (opts) => {
    const res = await (opts.fetch ?? fetch)('http://api.test/v1/b', {
      method: 'POST',
      headers: (await opts.getAuth?.()) ?? {},
    });
    const body: unknown = await res.json();
    if (!res.ok) {
      throw new ApiError(res.status, {
        error: { code: 'invalid_request', message: 'm', traceId: 't' },
      });
    }
    return body as { done: boolean };
  });

const KEY = keyOf('jobs.feed', { profile: 'p1' });
const netDown: Responder = () => Promise.reject(new TypeError('Network request failed'));

describe('cache keys (T-912 section 5, point 4)', () => {
  it('give the same key for the same params in any order, and differ across contracts', () => {
    expect(keyOf('jobs.feed', { a: 1, b: 2 })).toBe(keyOf('jobs.feed', { b: 2, a: 1 }));
    expect(keyOf('jobs.feed', { a: 1 })).not.toBe(keyOf('jobs.report', { a: 1 }));
    expect(keyOf('jobs.feed')).toBe(keyOf('jobs.feed', undefined));
  });

  it('cannot collide: params that look like another contract stay inside their own key', () => {
    const tricky = keyOf('jobs.feed', 'x:{}');
    const other = keyOf('jobs.feed', {});
    expect(tricky).not.toBe(other);
    expect(keyOf('jobs.feed', { a: 'b' })).not.toBe(keyOf('jobs.feed', { 'a"': 'b' }));
    expect(keyOf('a.b', null).startsWith('a.b:')).toBe(true);
  });

  it('refuses a contract id with a colon or no feature', () => {
    expect(() => keyOf('jobs:feed')).toThrow();
    expect(() => keyOf('feed')).toThrow();
  });
});

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

function pending(r: Rig): {
  release: (res: Response) => void;
  signal: () => AbortSignal | undefined;
} {
  let release: (res: Response) => void = () => undefined;
  let seen: AbortSignal | undefined;
  r.respond((init) => {
    seen = init.signal ?? undefined;
    return new Promise<Response>((resolve) => {
      release = resolve;
    });
  });
  return {
    release: (res) => {
      release(res);
    },
    signal: () => seen,
  };
}

describe('query cache (T-912 D5)', () => {
  it('is in memory only: importing the data layer touches no storage module', () => {
    jest.resetModules();
    jest.doMock('expo-file-system', () => {
      throw new Error('the data layer must not import expo-file-system');
    });
    jest.doMock('expo-secure-store', () => {
      throw new Error('the data layer must not import expo-secure-store');
    });
    expect(() => {
      jest.requireActual('./index');
    }).not.toThrow();
    jest.dontMock('expo-file-system');
    jest.dontMock('expo-secure-store');
  });

  it('marks an entry stale after 30 seconds', () => {
    let t = 0;
    const client = new QueryClient({ now: () => t });
    client.set('k', 1);
    const entry = client.get('k');
    expect(entry && client.isStale(entry)).toBe(false);
    t = 30_000;
    expect(entry && client.isStale(entry)).toBe(true);
  });

  it('clears when the signed-in user changes, and not when the same user is bound again', () => {
    const client = new QueryClient();
    client.bindUser('u1');
    client.set('k', 1);
    client.bindUser('u1');
    expect(client.get('k')).toBeDefined();
    client.bindUser('u2');
    expect(client.get('k')).toBeUndefined();
    client.set('k', 2);
    client.bindUser(null);
    expect(client.get('k')).toBeUndefined();
  });
});

describe('useQuery loading', () => {
  it('loads once, shows the data, and serves a fresh cache without another call', async () => {
    const r = rig();
    const first = await renderHook(() => useQuery(KEY, get), { wrapper: r.wrapper });
    await waitFor(() => {
      expect(first.result.current.state.status).toBe('ready');
    });
    expect(r.calls).toHaveLength(1);
    await first.unmount();
    const second = await renderHook(() => useQuery(KEY, get), { wrapper: r.wrapper });
    expect(second.result.current.state.status).toBe('ready');
    expect(r.calls).toHaveLength(1);
  });

  it('a failed read with no response is offline and carries the trace id it sent', async () => {
    const r = rig();
    r.respond(netDown);
    const q = await renderHook(() => useQuery(KEY, get), { wrapper: r.wrapper });
    await waitFor(() => {
      expect(q.result.current.state.status).toBe('error');
    });
    expect(r.client.isOffline()).toBe(true);
    const state = q.result.current.state;
    const traceId = state.status === 'error' ? state.traceId : '';
    expect(traceId).toMatch(/^[0-9a-f]{32}$/u);
    expect((r.calls[0]?.headers as Record<string, string>).traceparent).toContain(traceId);
  });
});

describe('useQuery offline (T-912 AC 2)', () => {
  it('T-912 AC 2: going offline keeps the cached data and marks it old', async () => {
    const r = rig();
    const q = await renderHook(() => useQuery(KEY, get), { wrapper: r.wrapper });
    await waitFor(() => {
      expect(q.result.current.state.status).toBe('ready');
    });
    r.respond(netDown);
    await act(() => {
      q.result.current.refresh();
    });
    await waitFor(() => {
      expect(r.client.isOffline()).toBe(true);
    });
    const state = q.result.current.state;
    expect(state.status === 'ready' && state.old).toBe(true);
    expect(state.status === 'ready' && state.data).toEqual({ n: 1 });
  });

  it('T-912 AC 2: while offline a write is not sent and says why', async () => {
    const r = rig();
    r.client.markNoResponse();
    const w = await renderHook(() => useWrite(post), { wrapper: r.wrapper });
    await act(async () => {
      await w.result.current.run('x');
    });
    expect(w.result.current.state.status).toBe('blocked');
    expect(r.calls).toHaveLength(0);
  });

  it('a 503 is an error, never offline, and writes stay allowed (section 5, point 2)', async () => {
    const r = rig();
    r.respond(() => json(503, { error: {} }));
    const q = await renderHook(() => useQuery(KEY, get), { wrapper: r.wrapper });
    await waitFor(() => {
      expect(q.result.current.state.status).toBe('error');
    });
    expect(r.client.isOffline()).toBe(false);
    r.respond(() => json(200, { done: true }));
    const w = await renderHook(() => useWrite(post), { wrapper: r.wrapper });
    await act(async () => {
      await w.result.current.run('x');
    });
    expect(w.result.current.state.status).toBe('done');
  });
});

describe('useQuery cancel and deadline (T-912 D6)', () => {
  it('cancels a read when its screen leaves, and the late answer never reaches the cache', async () => {
    const r = rig();
    const held = pending(r);
    const q = await renderHook(() => useQuery(KEY, get), { wrapper: r.wrapper });
    await waitFor(() => {
      expect(r.calls).toHaveLength(1);
    });
    await q.unmount();
    expect(held.signal()?.aborted).toBe(true);
    held.release(json(200, { n: 9 }));
    await flush();
    expect(r.client.get(KEY)).toBeUndefined();
  });

  it('a read with no answer within the deadline counts as no response', async () => {
    jest.useFakeTimers();
    try {
      const r = rig();
      r.respond(
        (init) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
          }),
      );
      const q = await renderHook(() => useQuery(KEY, get), { wrapper: r.wrapper });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(20_001);
      });
      expect(q.result.current.state.status).toBe('error');
      expect(r.client.isOffline()).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('useWrite once per tap (T-912 AC 3)', () => {
  it('T-912 AC 3: a failed write is sent once and never repeated without a tap', async () => {
    const r = rig();
    r.respond(() => json(422, { error: {} }));
    const w = await renderHook(() => useWrite(post), { wrapper: r.wrapper });
    await act(async () => {
      await w.result.current.run('x');
    });
    await w.rerender({});
    await flush();
    expect(r.calls).toHaveLength(1);
    expect(w.result.current.state.status).toBe('failed');
    await act(async () => {
      await w.result.current.run('x');
    });
    expect(r.calls).toHaveLength(2);
  });

  it('T-912 AC 3: a second tap while a write is pending adds no call', async () => {
    const r = rig();
    const held = pending(r);
    const w = await renderHook(() => useWrite(post), { wrapper: r.wrapper });
    let first: Promise<unknown> = Promise.resolve();
    await act(async () => {
      first = w.result.current.run('x');
      await w.result.current.run('x');
    });
    expect(r.calls).toHaveLength(1);
    await act(async () => {
      held.release(json(200, { done: true }));
      await first;
    });
    expect(w.result.current.state.status).toBe('done');
  });
});

describe('useWrite unknown outcome (section 5, points 1 and 3)', () => {
  it('is never aborted: unmounting mid-write lets it finish once, with no signal', async () => {
    const r = rig();
    const held = pending(r);
    const w = await renderHook(() => useWrite(post), { wrapper: r.wrapper });
    let outcome: Promise<unknown> = Promise.resolve();
    await act(() => {
      outcome = w.result.current.run('x');
    });
    await w.unmount();
    expect(r.calls[0]?.signal).toBeUndefined();
    held.release(json(200, { done: true }));
    await expect(outcome).resolves.toMatchObject({ ok: true });
    expect(r.calls).toHaveLength(1);
  });

  it('after a no-response failure it says the change may have gone through and keeps the key', async () => {
    const r = rig();
    const keys: string[] = [];
    const send = (call: Call, _args: string, ctx: { idempotencyKey: string }) => {
      keys.push(ctx.idempotencyKey);
      return post(call);
    };
    r.respond(netDown);
    const w = await renderHook(() => useWrite(send), { wrapper: r.wrapper });
    await act(async () => {
      await w.result.current.run('x');
    });
    const failed = w.result.current.state;
    expect(failed.status === 'failed' && failed.unknownOutcome).toBe(true);
    r.client.markResponded();
    r.respond(() => json(422, { error: {} }));
    await act(async () => {
      await w.result.current.run('x');
    });
    expect(keys[1]).toBe(keys[0]);
    const answered = w.result.current.state;
    expect(answered.status === 'failed' && answered.unknownOutcome).toBe(false);
    await act(async () => {
      await w.result.current.run('x');
    });
    expect(keys[2]).not.toBe(keys[1]);
  });
});
