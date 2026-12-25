// A fake API for the section tests: answers the Insights and Jobs routes with minimal valid bodies
// and records each request as `METHOD /path`, so a test can check what a call sent.
const ID = '018f0000-0000-7000-8000-0000000000a1';
const WINDOW = { day: 3, week: 9 };

const answers: readonly [RegExp, unknown][] = [
  [
    /^GET \/v1\/insights$/u,
    { minSample: 5, totals: { submitted: 0, resolved: 0, positive: 0, pending: 0 }, items: [] },
  ],
  [/^POST \/v1\/insights\/[^/]+\/(accept|dismiss)$/u, { id: ID, status: 'applied' }],
  [/^GET \/v1\/profiles$/u, { items: [] }],
  [
    /^GET \/v1\/profiles\/[^/]+\/queue$/u,
    { items: [], remaining: WINDOW, held: [{ matchId: ID, reason: 'below_threshold' }] },
  ],
  [
    /^POST \/v1\/queue\/[^/]+\/accept$/u,
    { applicationId: ID, lane: 'one_tap', created: true, remaining: WINDOW },
  ],
  [/^POST \/v1\/queue\/[^/]+\/skip$/u, { matchId: ID, skipped: true }],
  [/^POST \/v1\/jobs\/[^/]+\/report$/u, { jobId: ID, reported: true, created: true }],
];

// Privacy (T-905).
const DELETION = {
  status: 'scheduled',
  requestedAt: '2026-12-19T00:00:00.000Z',
  scheduledFor: '2026-12-26T00:00:00.000Z',
};
const EXPORT = {
  exportId: ID,
  status: 'ready',
  requestedAt: '2026-12-19T00:00:00.000Z',
  expiresAt: '2026-12-22T00:00:00.000Z',
};
const privacyAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/privacy\/deletion$/u, DELETION],
  [/^GET \/v1\/privacy\/exports\/latest$/u, { export: EXPORT }],
  [/^POST \/v1\/privacy\/exports$/u, EXPORT],
  [
    /^POST \/v1\/privacy\/exports\/[^/]+\/download$/u,
    { url: 'https://bucket.s3.amazonaws.com/x', expiresAt: '2026-12-19T00:10:00.000Z' },
  ],
  [/^POST \/v1\/privacy\/deletion$/u, DELETION],
  [/^DELETE \/v1\/privacy\/deletion$/u, { ...DELETION, status: 'cancelled', scheduledFor: null }],
];

// Agents (T-905).
const agentsAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/agents\/actions$/u, { items: [], nextCursor: null }],
  [/^POST \/v1\/agents\/actions\/[^/]+\/approve$/u, { id: ID, status: 'approved' }],
  [/^POST \/v1\/agents\/actions\/[^/]+\/reject$/u, { id: ID, status: 'rejected' }],
  [
    /^POST \/v1\/agents\/actions\/[^/]+\/execute$/u,
    { id: ID, handoff: { channel: 'copy', text: 'hello' } },
  ],
];

const SESSION = {
  id: ID,
  mode: 'voice',
  status: 'transcribing',
  failure: null,
  questionKey: 'common:q1',
  questionText: 'Q',
  transcript: null,
  score: null,
  createdAt: '2026-12-19T00:00:00.000Z',
};
const VOICE = { available: true, consented: true, secondsLeft: 60, maxAnswerSeconds: 180 };

// Practice (T-905) and the file routes its voice answers use.
const practiceAnswers: readonly [RegExp, unknown][] = [
  [
    /^GET \/v1\/practice\/queue$/u,
    { items: [{ questionKey: 'common:q1', questionText: 'Q', reason: 'common', box: null }] },
  ],
  [/^POST \/v1\/practice\/sessions$/u, SESSION],
  [/^GET \/v1\/practice\/sessions\/[^/]+$/u, SESSION],
  [/^POST \/v1\/practice\/sessions\/[^/]+\/answer$/u, SESSION],
  [/^DELETE \/v1\/practice\/sessions\/[^/]+$/u, { ok: true }],
  [/^GET \/v1\/practice\/voice$/u, VOICE],
  [/^PUT \/v1\/practice\/voice\/consent$/u, VOICE],
  [
    /^POST \/v1\/files\/uploads$/u,
    {
      fileId: ID,
      uploadUrl: 'https://store.test/put',
      uploadHeaders: { 'x-amz-tagging': 'retention=24h' },
      expiresInSeconds: 300,
    },
  ],
  [/^POST \/v1\/files\/[^/]+\/complete$/u, { fileId: ID, status: 'pending' }],
  [/^GET \/v1\/files\/[^/]+$/u, { fileId: ID, status: 'clean', purpose: 'audio', sizeBytes: 3 }],
];

// Contacts (T-905).
const contactsAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/contacts$/u, { items: [], nextCursor: null }],
  [/^POST \/v1\/contacts$/u, { result: 'added' }],
  [/^POST \/v1\/contacts\/suppress$/u, { ok: true }],
];

export interface FakeApi {
  readonly seen: string[];
  readonly bodies: string[];
  readonly fetch: typeof fetch;
}

export function createFakeApi(): FakeApi {
  const seen: string[] = [];
  const bodies: string[] = [];
  const fakeFetch = (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input.href);
    const key = `${init?.method ?? 'GET'} ${url.pathname}`;
    seen.push(key);
    if (typeof init?.body === 'string') bodies.push(init.body);
    const hit = [
      ...answers,
      ...agentsAnswers,
      ...privacyAnswers,
      ...practiceAnswers,
      ...contactsAnswers,
    ].find(([re]) => re.test(key));
    return Promise.resolve(
      new Response(JSON.stringify(hit ? hit[1] : { error: { code: 'not_found' } }), {
        status: hit ? 200 : 404,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return { seen, bodies, fetch: fakeFetch as typeof fetch };
}
