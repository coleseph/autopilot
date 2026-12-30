/** The test rig of the answers screens (T-923): a transport that answers per route, and a step-up. */
import type { ReactElement } from 'react';
import { Alert } from 'react-native';
import { createGrantStore, type Outcome, type Transport } from '@autopilot/app-client';
import { DataProvider, QueryClient } from '../../data';
import type { StepUp, StepUpAction } from '../../session/step-up/controller';
import { StepUpContext } from '../../session/step-up/prompt';
import { show } from '../../ui/test-support';

export type Answer = { status: number; body: unknown } | 'no_response' | 'pending';
export const ok = (body: unknown): Answer => ({ status: 200, body });
export const errorOf = (code: string): Answer => ({
  status: code === 'rate_limited' ? 429 : code === 'step_up_required' ? 403 : 500,
  body: { error: { code, message: 'not shown', traceId: 'f'.repeat(32) } },
});

export interface Rig {
  readonly calls: string[];
  readonly bodies: string[];
  readonly client: QueryClient;
  readonly logs: unknown[][];
  readonly mount: (ui: ReactElement) => Promise<void>;
}

const grants = createGrantStore<string>();

/** The prompt itself is T-913's; here a refused first call is simply run again with a grant. */
const stepUp: StepUp = {
  view: () => ({ status: 'idle' }),
  subscribe: () => () => undefined,
  enrollUrl: () => '',
  perform: async <T,>(action: StepUpAction<T>): Promise<Outcome<T>> => {
    const first = await action.run();
    if (first.ok || first.reason !== 'step_up_required') return first;
    return action.run(grants.issue('g'));
  },
  confirm: () => Promise.resolve(),
  dismiss: () => undefined,
  screenChanged: () => undefined,
};

function respond(a: Answer | undefined): Promise<Response> {
  if (a === 'pending') return new Promise<Response>(() => undefined);
  if (a === undefined || a === 'no_response')
    return Promise.reject(new TypeError('Network request failed'));
  return Promise.resolve({
    ok: a.status < 400,
    status: a.status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: () => Promise.resolve(a.body),
    text: () => Promise.resolve(JSON.stringify(a.body)),
  } as Response);
}

/** Answers per `METHOD /path`; an array is used in order, the last answer repeating. */
export function rig(routes: Record<string, Answer | readonly Answer[]>): Rig {
  const client = new QueryClient({ now: () => 0 });
  const calls: string[] = [];
  const bodies: string[] = [];
  const logs: unknown[][] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    jest.spyOn(console, level).mockImplementation((...a: unknown[]) => void logs.push(a));
  const used = new Map<string, number>();
  const pick = (key: string): Answer | undefined => {
    const a = routes[key];
    if (!Array.isArray(a)) return a as Answer | undefined;
    const i = used.get(key) ?? 0;
    used.set(key, i + 1);
    return a[Math.min(i, a.length - 1)] as Answer;
  };
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string, init?: RequestInit) => {
          const key = `${init?.method ?? 'GET'} ${new URL(url).pathname}`;
          calls.push(key);
          if (typeof init?.body === 'string') bodies.push(init.body);
          return respond(pick(key));
        }) as unknown as typeof fetch,
      }),
  };
  const mount = (ui: ReactElement) =>
    show(
      <DataProvider client={client} transport={transport}>
        <StepUpContext.Provider value={stepUp}>{ui}</StepUpContext.Provider>
      </DataProvider>,
    );
  return { calls, bodies, client, logs, mount };
}

export const confirmYes = () =>
  jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    buttons?.find((b) => b.style === 'destructive')?.onPress?.();
  });
