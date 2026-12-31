/**
 * The rig of the T-968 job-route tests: the real employer app over a real database as the deployed
 * employer login, with a new verified organisation (owner, recruiter, viewer) before every test.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { EmployerFormDraft } from '@autopilot/contracts/employer';
import { employerSignIn, withEmployerTx } from '@autopilot/db';
import {
  createTestDatabase,
  employerAuditsForTest,
  loginDatabase,
  seedEmployerOrgForTest,
  seedPlacesForTest,
  type TestDatabase,
} from '@autopilot/db/testing';
import { MemoryKv } from '@autopilot/kv';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { FakeProvider } from '../../auth/fake-provider';
import { buildEmployerApp } from '../app';
import { deriveEmployerSecrets } from '../session';
import type { EmployerDeps } from '../types';

const CSRF = 'csrf-jobs';
export const DAY = 86_400_000;
type Json = Record<string, unknown>;
export interface Answer {
  status: number;
  body: Json & { error?: { code: string; details?: { path: string; code: string }[] } };
}
export type Question = EmployerFormDraft['questions'][number];

export const library = (intent: string): Question => ({
  kind: 'library',
  id: intent.replaceAll('_', '-').slice(0, 40),
  intent,
  required: true,
});
export const custom = (id: string, label: string): Question => ({
  kind: 'custom',
  id,
  type: 'short_text',
  label,
  required: true,
});
export const form = (...questions: Question[]): EmployerFormDraft => ({
  libraryVersion: 1,
  questions,
  voluntaryBlock: false,
});
export const PAY = { min: 120_000, max: 150_000, currency: 'USD', period: 'year' };

export interface JobsRig {
  readonly tdb: TestDatabase;
  readonly org: string;
  readonly owner: string;
  readonly recruiter: string;
  readonly viewer: string;
  readonly place: { readonly austin: string; readonly fresno: string; readonly brooklyn: string };
  readonly call: (
    as: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
    path: string,
    payload?: unknown,
  ) => Promise<Answer>;
  readonly newJob: (patch?: Json, draft?: EmployerFormDraft) => Promise<string>;
  readonly publish: (id: string, flagReasons?: Json[], as?: string) => Promise<Answer>;
  readonly audits: (subject: string) => Promise<{ action: string; subject_id: string }[]>;
}
/** `path:code` of each refused field. */
export const codes = (r: Answer) => (r.body.error?.details ?? []).map((d) => `${d.path}:${d.code}`);

type People = Pick<JobsRig, 'org' | 'owner' | 'recruiter' | 'viewer'>;
const place = { austin: randomUUID(), fresno: randomUUID(), brooklyn: randomUUID() };

function depsFor(db: Awaited<ReturnType<typeof loginDatabase>>): EmployerDeps {
  return {
    principals: {
      resolve: (headers) =>
        Promise.resolve(
          typeof headers['x-test-employer'] === 'string'
            ? {
                employerUserId: headers['x-test-employer'],
                audience: 'employer' as const,
                csrfToken: CSRF,
                sessionRef: 's',
              }
            : null,
        ),
    },
    auth: {
      provider: new FakeProvider(),
      secrets: deriveEmployerSecrets('employer-auth-'.padEnd(32, 'x')),
      redirectUri: 'https://employers.autopilot.test/auth/callback',
      signIn: (input) => employerSignIn(db, input),
      now: () => Date.now(),
    },
    data: {
      withEmployerTx: (scope, fn) => withEmployerTx(db, scope, fn),
      ping: () => Promise.resolve(),
    },
    logger: { warn: () => undefined, error: () => undefined },
    webOrigin: 'http://localhost:3100',
    trustProxyHops: 0,
    hsts: false,
    clientAssertionKeys: [],
    randomBytes: (n) => randomBytes(n),
    kv: new MemoryKv(),
    now: () => Date.now(),
  };
}

/** The calls the tests make as one organisation's people. */
function rigOf(app: FastifyInstance, tdb: TestDatabase, people: People): JobsRig {
  const { org, owner } = people;
  const call = async (
    as: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
    path: string,
    payload?: unknown,
  ): Promise<Answer> => {
    const res = await app.inject({
      method,
      url: path.startsWith('/v1/') ? path : `/v1/employer/orgs/${org}/jobs${path}`,
      headers: { 'x-test-employer': as, 'x-csrf-token': CSRF },
      ...(payload === undefined ? {} : { payload: payload as Json }),
    });
    return { status: res.statusCode, body: res.json<Answer['body']>() };
  };
  const newJob = async (patch: Json = {}, draft?: EmployerFormDraft) => {
    const made = await call(owner, 'POST', '', { title: 'Backend engineer' });
    expect(made.status).toBe(200);
    const id = made.body['id'] as string;
    const saved = await call(owner, 'PATCH', `/${id}`, {
      placeIds: [place.austin],
      description: 'Build and run our payments service.',
      pay: PAY,
      ...patch,
    });
    expect(saved.status).toBe(200);
    if (draft !== undefined)
      expect((await call(owner, 'PUT', `/${id}/form`, draft)).status).toBe(200);
    return id;
  };
  const publish = (id: string, flagReasons: Json[] = [], as = owner) =>
    call(as, 'POST', `/${id}/publish`, { flagReasons });
  const audits = (subject: string) => employerAuditsForTest(tdb.pool, subject);
  return { tdb, ...people, place, call, newJob, publish, audits };
}

/** Registers the suite's hooks; the returned getter gives the current test's rig. */
export function useJobsRig(): () => JobsRig {
  let tdb: TestDatabase;
  let app: FastifyInstance;
  let rig: JobsRig;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    await seedPlacesForTest(tdb.pool, place);
    app = await buildEmployerApp(depsFor(await loginDatabase(tdb, 'employer')));
  });
  afterAll(async () => {
    await app.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    rig = rigOf(app, tdb, await seedEmployerOrgForTest(tdb.pool));
  });
  return () => rig;
}
