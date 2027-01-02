// Fake answers for the introduction calls (T-846).
const VERSION = {
  id: '018f0000-0000-7000-8000-0000000000a1',
  kind: 'intro_30',
  profileKey: 'default',
  pieces: [{ text: 'I build payments systems.', own: false }],
  text: 'I build payments systems.',
  seconds: 2,
  edited: false,
  createdAt: '2027-01-01T00:00:00.000Z',
};
const REQUEST = {
  id: '018f0000-0000-7000-8000-0000000000a2',
  kind: 'intro_30',
  profileKey: 'default',
  status: 'queued',
  refusal: null,
  versionId: null,
  createdAt: '2027-01-01T00:00:00.000Z',
};

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/intro-answers$/u, { versions: [VERSION], requests: [REQUEST] }],
  [/^POST \/v1\/intro-answers\/requests$/u, REQUEST],
  [/^POST \/v1\/intro-answers\/[^/]+\/edit$/u, { ...VERSION, edited: true }],
  [/^DELETE \/v1\/intro-answers\/requests\/[^/]+$/u, { ok: true }],
  [/^DELETE \/v1\/intro-answers\/[^/]+$/u, { ok: true }],
];
