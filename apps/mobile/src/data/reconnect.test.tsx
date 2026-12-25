import { act, renderHook } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import type { Call, Transport } from '@autopilot/app-client';
import { QueryClient } from './client';
import { DataProvider } from './provider';
import { useReconnect } from './use-reconnect';
import { useWrite } from './use-write';

type Responder = () => Promise<Response> | Response;

function setup() {
  const client = new QueryClient();
  const sent: string[] = [];
  let responder: Responder = () => Promise.reject(new TypeError('Network request failed'));
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string) => {
          sent.push(url);
          return Promise.resolve(responder());
        }) as unknown as typeof fetch,
      }),
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <DataProvider client={client} transport={transport}>
      {children}
    </DataProvider>
  );
  return {
    client,
    sent,
    wrapper,
    respond: (next: Responder) => {
      responder = next;
    },
  };
}

const ok = (): Response => ({ ok: true, status: 200, json: () => Promise.resolve({}) }) as Response;

const call = (path: string) => (c: Call) =>
  c(async (opts) => {
    await (opts.fetch ?? fetch)(`http://api.test${path}`, {});
    return true;
  });

describe('the way out of offline (part 2 review, condition on part 3)', () => {
  it('a retry tap after an unknown outcome is blocked, then sends once with the same key', async () => {
    const t = setup();
    const keys: string[] = [];
    const save = (c: Call, _args: undefined, ctx: { idempotencyKey: string }) => {
      keys.push(ctx.idempotencyKey);
      return call('/v1/save')(c);
    };
    const w = await renderHook(
      () => ({ write: useWrite(save), back: useReconnect(call('/v1/me')) }),
      {
        wrapper: t.wrapper,
      },
    );
    await act(async () => {
      await w.result.current.write.run(undefined);
    });
    const first = w.result.current.write.state;
    expect(first.status === 'failed' && first.unknownOutcome).toBe(true);
    expect(t.client.isOffline()).toBe(true);

    await act(async () => {
      await w.result.current.write.run(undefined);
    });
    expect(w.result.current.write.state.status).toBe('blocked');
    expect(t.sent.filter((u) => u.endsWith('/v1/save'))).toHaveLength(1);

    t.respond(ok);
    await act(async () => {
      await w.result.current.back.retry();
    });
    expect(t.client.isOffline()).toBe(false);
    await act(async () => {
      await w.result.current.write.run(undefined);
    });
    expect(t.sent.filter((u) => u.endsWith('/v1/save'))).toHaveLength(2);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(w.result.current.write.state.status).toBe('done');
  });

  it('stays offline when the probe also gets no answer, and runs one probe at a time', async () => {
    const t = setup();
    t.client.markNoResponse();
    const r = await renderHook(() => useReconnect(call('/v1/me')), { wrapper: t.wrapper });
    await act(async () => {
      const both = [r.result.current.retry(), r.result.current.retry()];
      await Promise.all(both);
    });
    expect(t.client.isOffline()).toBe(true);
    expect(t.sent).toHaveLength(1);
  });
});
