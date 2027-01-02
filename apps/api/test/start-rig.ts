/** The start page's API over real Postgres and a memory key store, with a browser that keeps its cookie (T-863). */
import { createHmac, randomUUID } from 'node:crypto';
import {
  CLIENT_ASSERTION_HEADER,
  clientAssertionInput,
  START_NOTICE,
  type StartAnswer,
  type StartFacts,
} from '@autopilot/contracts';
import type { DataAccessHandle } from '@autopilot/db';
import { createTestDatabase, loginDataAccess, type TestDatabase } from '@autopilot/db/testing';
import { MemoryKv, type KvStore } from '@autopilot/kv';
import { installTestTracer } from '@autopilot/observability/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app';
import type { AppDeps } from '../src/deps';
import { buildStart } from '../src/start/build';
import { StartLimits } from '../src/start/meter';
import type { StartModel } from '../src/start/read';
import { databaseSearch } from '../src/start/search-db';
import type { StartSearch, StartSearchResult } from '../src/start/search';
import { createTestAuth } from './auth-helpers';
import { testConfig, testDeps } from './helpers';

const KEY = Buffer.alloc(32, 7);
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
export const COOKIE_NAME = '__Host-ap_start';
export const TITLE = '018f0000-0000-7000-8000-0000000000aa';

/** What the web task signs for one request (T-802). */
export function signedAddress(ip: string, method: string, path: string): Record<string, string> {
  const ts = Math.floor(Date.now() / 1000);
  const body = b64(JSON.stringify({ kid: 1, ip, ua: 'Browser', ts, m: method, p: path }));
  const mac = createHmac('sha256', KEY).update(clientAssertionInput(body)).digest();
  return { [CLIENT_ASSERTION_HEADER]: `v1.${body}.${b64(mac)}` };
}

/** Counts how often it is asked and what for. */
export class FakeSearch implements StartSearch {
  counted: StartFacts[] = [];
  shown: string[][] = [];
  sample: string[] = [randomUUID(), randomUUID()];
  fail = false;
  count(_permit: unknown, facts: StartFacts): Promise<StartSearchResult> {
    this.counted.push(facts);
    if (this.fail) return Promise.reject(new Error('the search is down'));
    return Promise.resolve({
      fits: 120,
      depends: 340,
      undecided: {},
      fitsStatingPay: 80,
      widenings: [],
      sample: this.sample,
    });
  }
  jobs(permit: { readonly ids: readonly string[] }) {
    this.shown.push([...permit.ids]);
    return Promise.resolve(
      permit.ids.map((id) => ({
        id,
        title: 'Accountant',
        company: 'Acme',
        place: 'Denver, CO',
        pay: null,
        postedAt: null,
      })),
    );
  }
}

/** A key store that can fail one operation. */
export function breakable(kv: KvStore): { kv: KvStore; broken: Map<keyof KvStore, RegExp> } {
  const broken = new Map<keyof KvStore, RegExp>();
  const proxy = new Proxy(kv, {
    get(target, name: string) {
      const real = (target as unknown as Record<string, unknown>)[name];
      if (typeof real !== 'function') return real;
      return (...args: unknown[]): unknown =>
        broken.get(name as keyof KvStore)?.test(args.map(String).join(' '))
          ? Promise.reject(new Error('the key store lost this one'))
          : (real as (...a: unknown[]) => unknown).apply(target, args);
    },
  });
  return { kv: proxy, broken };
}

export interface Reply {
  readonly status: number;
  readonly answer: StartAnswer;
  readonly raw: string;
  /** The Set-Cookie line for the visitor's cookie, if any. */
  readonly cookie: string | null;
}

export class Browser {
  /** The cookie jar: one value, or none. */
  token: string | null = null;
  constructor(
    private readonly app: FastifyInstance,
    /** Null: the request does not come through the web, so nothing signs its address. */
    private readonly ip: string | null = '198.51.100.20',
    private readonly headers: Record<string, string> = {},
  ) {}

  async send(
    method: 'GET' | 'PUT' | 'POST' | 'DELETE',
    path: string,
    body?: object,
  ): Promise<Reply> {
    const cookie = this.token === null ? {} : { cookie: `${COOKIE_NAME}=${this.token}` };
    const signed = this.ip === null ? {} : signedAddress(this.ip, method, path);
    const res = await this.app.inject({
      method,
      url: path,
      headers: { ...this.headers, ...cookie, ...signed },
      ...(body ? { payload: body } : {}),
    });
    const lines = [res.headers['set-cookie'] ?? []].flat();
    const line = lines.find((l) => l.startsWith(`${COOKIE_NAME}=`)) ?? null;
    if (line !== null) {
      const value = line.slice(COOKIE_NAME.length + 1).split(';')[0] ?? '';
      this.token = value === '' ? null : value;
    }
    return {
      status: res.statusCode,
      raw: res.body,
      answer: res.json<StartAnswer>(),
      cookie: line,
    };
  }
  get = () => this.send('GET', '/v1/start');
  put = (body: object = {}) =>
    this.send('PUT', '/v1/start/facts', { noticeVersion: START_NOTICE.version, ...body });
  set = (set: object) => this.put({ set });
  say = (text: string, extra: object = {}) =>
    this.send('POST', '/v1/start/messages', {
      noticeVersion: START_NOTICE.version,
      text,
      ...extra,
    });
  clear = () => this.send('DELETE', '/v1/start');
}

/** Enough to count: a title and a place. */
export const COUNTABLE = { titles: [TITLE], where: { modes: ['remote'], places: [] } };

/** The same data access, but every global read after the first one fails (the switch read passes). */
export function failLaterReads<T extends { withGlobalReadTx: (...args: never[]) => unknown }>(
  data: T,
): T {
  let reads = 0;
  const read = data.withGlobalReadTx;
  const later: T['withGlobalReadTx'] = (...args) =>
    (reads += 1) === 1 ? read.apply(data, args) : Promise.reject(new Error('down'));
  return { ...data, withGlobalReadTx: later };
}

export async function startRig(
  data: DataAccessHandle,
  opts: {
    limits?: Partial<StartLimits>;
    search?: StartSearch | null;
    /** The count over the real tables, as the count role (T-865). */
    realSearch?: boolean;
    model?: StartModel;
    deps?: Partial<AppDeps>;
  } = {},
) {
  const clock = { ms: Date.now() };
  const { kv, broken } = breakable(new MemoryKv(() => clock.ms));
  const search = new FakeSearch();
  const deps = testDeps({
    config: testConfig({ CLIENT_ASSERTION_KEYS: `1:${KEY.toString('base64')}` }),
  });
  const app = await buildApp({
    ...deps,
    auth: { ...createTestAuth().services, kv },
    start: buildStart({
      data,
      kv,
      limits: StartLimits.parse(opts.limits ?? {}),
      logger: opts.deps?.logger ?? deps.logger,
      ...(opts.realSearch
        ? { search: databaseSearch({ data, kv, logger: opts.deps?.logger ?? deps.logger }) }
        : opts.search === null
          ? {}
          : { search: opts.search ?? search }),
      ...(opts.model === undefined ? {} : { model: opts.model }),
    }),
    ...opts.deps,
  });
  return { app, kv, broken, search, clock };
}

/** Registers the suite's database: the `start_chat` switch on and no visitor before each test. */
export function useStartDatabase() {
  let tdb: TestDatabase;
  const w = {
    data: undefined as unknown as DataAccessHandle,
    tracer: undefined as unknown as ReturnType<typeof installTestTracer>,
    pool: () => tdb.pool,
    q: async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
      (await tdb.pool.query<T>(text, params)).rows,
    rows: async () => (await w.q<{ id: string }>('SELECT id FROM guest_starts')).map((r) => r.id),
    open: (on: boolean) =>
      w.q(
        `INSERT INTO feature_flags (key, description, default_value) VALUES ('start_chat', 'x', $1::jsonb)
         ON CONFLICT (key) DO UPDATE SET default_value = excluded.default_value`,
        [String(on)],
      ),
  };
  beforeAll(async () => {
    w.tracer = installTestTracer();
    tdb = await createTestDatabase();
    w.data = await loginDataAccess(tdb, 'app');
  });
  beforeEach(async () => {
    await w.q('TRUNCATE guest_starts');
    await w.open(true);
  });
  afterAll(async () => {
    await w.data.close();
    await tdb.drop();
  });
  return w;
}
