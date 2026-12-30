// The review screen's test rig (T-919): a fake transport keyed by `METHOD /path`, recording bodies.
import type { Transport } from '@autopilot/app-client';
import { DataProvider, QueryClient } from '../../data';
import { show } from '../../ui/test-support';
import { ReviewScreen } from '../ReviewScreen';

export const ID = '01a2aca6-545a-74db-862b-000000000001';
export const BASE = `/v1/applications/${ID}/review`;

const REVIEW = {
  applicationId: ID,
  state: 'awaiting_review',
  draftVersion: 3,
  posting: {
    title: 'Backend Engineer',
    company: 'Example Co',
    requirements: ['PostgreSQL', 'Kubernetes'],
  },
  resume: {
    sections: [
      {
        roleId: 'role-1',
        header: {
          title: 'Software Engineer',
          employer: 'Acme',
          startDate: '2021-03-01',
          endDate: null,
          isCurrent: true,
        },
        bullets: [
          {
            text: 'Moved the orders database to PostgreSQL with no downtime.',
            factIds: ['fact-1'],
          },
        ],
      },
    ],
    skills: ['PostgreSQL'],
  },
  coverLetter: null,
  context: {
    facts: [
      {
        id: 'fact-1',
        itemId: 'role-1',
        text: 'Migrated the orders database to PostgreSQL with no downtime.',
        metricValue: null,
        tools: ['PostgreSQL'],
      },
    ],
    roles: [
      {
        id: 'role-1',
        title: 'Software Engineer',
        employer: 'Acme',
        startDate: '2021-03-01',
        endDate: null,
        isCurrent: true,
      },
    ],
    userSkills: ['PostgreSQL'],
    postingTerms: ['PostgreSQL', 'Kubernetes'],
    bannedPhrases: [],
    voice: null,
  },
  answers: [
    {
      fieldLabel: 'Are you authorized to work in the US?',
      source: 'bank',
      value: 'Yes',
      sensitive: false,
      factIds: [],
    },
    { fieldLabel: 'Veteran status', source: 'bank', value: null, sensitive: true, factIds: [] },
  ],
};

export const review = (over: Record<string, unknown> = {}) => ({ ...REVIEW, ...over });

export type Answer = { status: number; body: unknown } | 'no_response';
type Routes = Record<string, Answer | Answer[]>;

export const ok = (body: unknown): Answer => ({ status: 200, body });
export const conflict = (code: string, path = 'x'): Answer => ({
  status: 409,
  body: {
    error: {
      code: 'conflict',
      message: 'not shown',
      traceId: 'f'.repeat(32),
      details: [{ path, code }],
    },
  },
});

export async function rig(routes: Routes) {
  const client = new QueryClient({ now: () => 0 });
  const calls: { key: string; body: Record<string, unknown> | null }[] = [];
  let counter = 0;
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => ((counter += 7) + i) % 251 || 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string, init?: { method?: string; body?: string }) => {
          const key = `${init?.method ?? 'GET'} ${new URL(url).pathname}`;
          calls.push({
            key,
            body:
              init?.body === undefined ? null : (JSON.parse(init.body) as Record<string, unknown>),
          });
          const entry = routes[key];
          const a = Array.isArray(entry) ? (entry.length > 1 ? entry.shift() : entry[0]) : entry;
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
  await show(
    <DataProvider client={client} transport={transport}>
      <ReviewScreen applicationId={ID} onBack={() => undefined} />
    </DataProvider>,
  );
  return { calls, client };
}

export const APPROVED = ok({ state: 'approved', approvedAt: '2026-12-19T10:00:00.000Z' });
