// The applications screens' test rig (T-918): a fake transport keyed by path, and a list item and a detail.
import type { ReactElement } from 'react';
import type { Transport } from '@autopilot/app-client';
import type { ApplicationState } from '@autopilot/contracts';
import { DataProvider, QueryClient } from '../../data';
import { show } from '../../ui/test-support';

export const id = (n: number) => `01a2aca6-545a-74db-862b-${n.toString(16).padStart(12, '0')}`;

export const item = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  title: `Role ${String(n)}`,
  company: `Company ${String.fromCharCode(90 - n)}`,
  profile: n % 2 === 0 ? 'Backend' : 'Data',
  state: 'submitted',
  lane: 'one_tap',
  updatedAt: `2026-12-${String(10 + n).padStart(2, '0')}T10:00:00.000Z`,
  strength: (n * 37) % 100,
  ready: false,
  ...over,
});

export type Answer = { status: number; body: unknown } | 'no_response';

export const errorOf = (code: string) => ({
  error: { code, message: 'not shown', traceId: 'f'.repeat(32) },
});

export function rig(routes: Record<string, Answer>) {
  const client = new QueryClient({ now: () => 0 });
  const calls: string[] = [];
  let counter = 0;
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => ((counter += 7) + i) % 251 || 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string) => {
          const path = new URL(url).pathname;
          calls.push(path);
          const a = routes[path];
          if (a === undefined || a === 'no_response')
            return Promise.reject(new TypeError('Network request failed'));
          return Promise.resolve({
            ok: a.status < 400,
            status: a.status,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: () => Promise.resolve(a.body),
            text: () => Promise.resolve(JSON.stringify(a.body)),
          } as Response);
        }) as unknown as typeof fetch,
      }),
  };
  const mount = (ui: ReactElement) =>
    show(
      <DataProvider client={client} transport={transport}>
        {ui}
      </DataProvider>,
    );
  return { client, calls, mount };
}

export const detail = (state: ApplicationState, over: Record<string, unknown> = {}) => ({
  ...item(1, { state }),
  strengthParts: [{ key: 'compFit', score: 70 }],
  timeline: [
    { at: '2026-12-11T10:00:00.000Z', fromState: null, toState: 'queued', actor: 'system' },
    { at: '2026-12-12T10:00:00.000Z', fromState: 'queued', toState: state, actor: 'user' },
  ],
  emails: [{ id: id(9), category: 'interview_request', receivedAt: '2026-12-13T08:00:00.000Z' }],
  postingUnderReview: false,
  ...over,
});
