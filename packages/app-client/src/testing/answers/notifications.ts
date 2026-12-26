// Fake answers for the notification routes (T-905).
const PREFS = {
  kinds: [{ kind: 'needs_you', email: true, push: true, locked: false }],
  digestHour: 8,
  quiet: { enabled: false, start: '22:00', end: '07:00' },
  timezone: 'America/New_York',
  timezoneSet: true,
};

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/notifications\/prefs$/u, PREFS],
  [/^PUT \/v1\/notifications\/prefs$/u, PREFS],
  [/^GET \/v1\/notifications\/vapid-public-key$/u, { publicKey: 'vapid-public' }],
  [/^POST \/v1\/notifications\/push$/u, { id: '018f0000-0000-7000-8000-0000000000a1' }],
  [/^POST \/v1\/notifications\/push\/remove$/u, { removed: true }],
  [/^PUT \/v1\/notifications\/push\/native$/u, { ok: true }],
  [/^DELETE \/v1\/notifications\/push\/native$/u, { ok: true }],
];
