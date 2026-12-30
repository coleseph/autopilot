// Fake answers for the billing routes (T-905). The URLs are placeholders.
const BILLING = {
  plan: 'pro',
  catalogVersion: 1,
  purchaseLinks: { ios: true, android: true },
  entitlements: { dailyCap: 10, weeklyCap: 40, voiceMinutesMonth: 60, agentDraftsWeek: 20 },
  subscription: {
    status: 'active',
    periodEnd: '2027-01-19T00:00:00.000Z',
    cancelAtPeriodEnd: false,
  },
};

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/billing$/u, BILLING],
  [/^POST \/v1\/billing\/(checkout|portal)$/u, { url: 'https://billing.example.test/session' }],
];
