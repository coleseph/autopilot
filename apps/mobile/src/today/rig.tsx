/** The test rig for the Today screen: a fake API keyed by `METHOD /path`, the data layer and the providers. */
import { render } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { Transport } from '@autopilot/app-client';
import { QueryClient } from '../data/client';
import { DataProvider } from '../data/provider';
import { ThemeProvider } from '../ui/theme';

export type Answer = unknown;

export interface Api {
  readonly client: QueryClient;
  /** Every request seen, as `METHOD /path` with the JSON body where there is one. */
  readonly seen: { readonly key: string; readonly body: unknown }[];
  readonly answer: (key: string, value: Answer, status?: number) => void;
  readonly hang: (key: string) => void;
  readonly drop: (key: string) => void;
}

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

export function makeApi(now: () => number = () => 0): { api: Api; transport: Transport } {
  const client = new QueryClient({ now });
  const answers = new Map<string, { value: Answer; status: number }>();
  const hung = new Set<string>();
  const dropped = new Set<string>();
  const seen: Api['seen'][number][] = [];
  let counter = 0;
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => ((counter += 7) + i) % 251 || 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string, init: RequestInit) => {
          const key = `${init.method ?? 'GET'} ${new URL(url).pathname}`;
          seen.push({
            key,
            body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
          });
          if (hung.has(key)) return new Promise<Response>(() => {});
          if (dropped.has(key)) return Promise.reject(new TypeError('Network request failed'));
          const hit = answers.get(key);
          const status = hit?.status ?? 404;
          const body =
            hit === undefined
              ? { error: { code: 'not_found' } }
              : typeof hit.value === 'function'
                ? (hit.value as (i: RequestInit) => unknown)(init)
                : hit.value;
          return Promise.resolve({
            ok: status < 400,
            status,
            headers: { get: () => 'application/json' },
            json: () => Promise.resolve(body),
            text: () => Promise.resolve(JSON.stringify(body)),
          } as unknown as Response);
        }) as unknown as typeof fetch,
      }),
  };
  return {
    transport,
    api: {
      client,
      seen,
      answer: (key, value, status = 200) => {
        answers.set(key, { value, status });
      },
      hang: (key) => hung.add(key),
      drop: (key) => dropped.add(key),
    },
  };
}

export async function renderWithData(ui: ReactElement, api: Api, transport: Transport) {
  await render(
    <SafeAreaProvider initialMetrics={metrics}>
      <ThemeProvider preference="light">
        <DataProvider client={api.client} transport={transport}>
          {ui}
        </DataProvider>
      </ThemeProvider>
    </SafeAreaProvider>,
  );
}

const ID = (n: number): string => `0190f000-0000-7000-8000-${String(n).padStart(12, '0')}`;
export const id = ID;

export const fieldItem = (n: number, over: Record<string, unknown> = {}) => ({
  id: ID(n),
  applicationId: ID(n + 100),
  kind: 'field',
  reason: 'unknown_question',
  questionText: 'Why us?',
  options: [],
  intentKey: null,
  suggestion: null,
  job: { title: 'Backend Engineer', company: 'Example Payments' },
  canSave: true,
  sensitive: false,
  createdAt: '2026-12-19T00:00:00.000Z',
  ...over,
});

export const application = (n: number, state: string, updatedAt: string) => ({
  id: ID(n),
  title: `Role ${String(n)}`,
  company: 'Acme',
  profile: 'Backend',
  state,
  lane: 'one_tap',
  updatedAt,
  strength: 80,
  ready: false,
});

export const page = (items: unknown[]) => ({ items, nextCursor: null, total: items.length });
export const insights = {
  minSample: 5,
  totals: { submitted: 12, resolved: 6, positive: 2, pending: 6 },
  items: [],
};

export const topInsight = {
  id: ID(900),
  ruleKey: 'cover_letter',
  status: 'new',
  narrative: 'Applications with a cover letter heard back more often.',
  action: { kind: 'attach_cover_letter' },
  better: { label: 'With a cover letter', n: 12, k: 5, mean: 0.42, lo: 0.2, hi: 0.66 },
  worse: { label: 'Without', n: 14, k: 2, mean: 0.14, lo: 0.04, hi: 0.31 },
  confidence: 0.91,
  createdAt: '2026-12-18T00:00:00.000Z',
};
